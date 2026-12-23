import { describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.ts';

type App = ReturnType<typeof createApp>;

interface Reply<T> {
  status: number;
  text: string;
  body: T;
}

interface AddressBody {
  id: string;
}

interface ListBody {
  addresses: AddressBody[];
}

interface ErrorBody {
  error: { code: string };
}

const BOOK = '/account/addresses';
const HOME = { label: 'Home', line1: '12 MG Road', city: 'Pune', pincode: '411001' };

async function send<T>(app: App, method: string, path: string, token: string, body?: unknown): Promise<Reply<T>> {
  const headers: Record<string, string> = { Authorization: `Bearer ${token}` };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const response = await app.request(path, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  const parsed: unknown = text === '' ? undefined : JSON.parse(text);
  return { status: response.status, text, body: parsed as T };
}

function save(app: App, token: string, changes: Partial<typeof HOME> = {}): Promise<Reply<AddressBody>> {
  return send<AddressBody>(app, 'POST', BOOK, token, { ...HOME, ...changes });
}

async function saveMany(app: App, token: string, count: number): Promise<void> {
  for (let index = 0; index < count; index += 1) {
    const reply = await save(app, token);
    expect(reply.status).toBe(201);
  }
}

async function listedIds(app: App, token: string): Promise<string[]> {
  const reply = await send<ListBody>(app, 'GET', BOOK, token);
  expect(reply.status).toBe(200);
  return reply.body.addresses.map((address) => address.id);
}

function remove(app: App, token: string, id: string): Promise<Reply<ErrorBody>> {
  return send<ErrorBody>(app, 'DELETE', `${BOOK}/${id}`, token);
}

async function expectRefused(app: App, token: string, changes: Partial<typeof HOME>): Promise<void> {
  const reply = await send<ErrorBody>(app, 'POST', BOOK, token, { ...HOME, ...changes });
  expect(reply.status).toBe(422);
  expect(reply.body.error.code).toBe('invalid_input');
}

async function expectSixthRefused(app: App, token: string): Promise<void> {
  const sixth = await send<ErrorBody>(app, 'POST', BOOK, token, HOME);
  expect(sixth.status).toBe(409);
  expect(sixth.body.error.code).toBe('address_limit');
}

describe('address book cross-examination', () => {
  // `POST /account/addresses` with `{ "label", "line1", "city", "pincode" }` returns `201` with the saved address, including an `id` (`a-1`, `a-2`, ... across all users).
  it('saves the same address twice as two entries with their own ids', async () => {
    const app = createApp();
    const first = await save(app, 'token-alice');
    const second = await save(app, 'token-alice');
    expect([first.status, second.status]).toEqual([201, 201]);
    expect([first.body.id, second.body.id]).toEqual(['a-1', 'a-2']);
    expect(await listedIds(app, 'token-alice')).toEqual(['a-1', 'a-2']);
  });

  // `POST /account/addresses` with `{ "label", "line1", "city", "pincode" }` returns `201` with the saved address, including an `id` (`a-1`, `a-2`, ... across all users).
  it('starts a second app with an empty book and its own id count', async () => {
    const used = createApp();
    await saveMany(used, 'token-alice', 2);
    const fresh = createApp();
    expect(await listedIds(fresh, 'token-alice')).toEqual([]);
    const reply = await save(fresh, 'token-alice');
    expect(reply.status).toBe(201);
    expect(reply.body.id).toBe('a-1');
  });

  // `label` is 1 to 20 characters, `line1` 1 to 100, `city` 1 to 50, all after trimming.
  it('counts spaces inside a text field toward its length limit', async () => {
    const app = createApp();
    const spaced = (length: number): string => 'a' + ' '.repeat(length - 2) + 'b';
    const longest = await save(app, 'token-alice', { label: spaced(20), line1: spaced(100), city: spaced(50) });
    expect(longest.status).toBe(201);
    await expectRefused(app, 'token-alice', { label: spaced(21) });
    await expectRefused(app, 'token-alice', { line1: spaced(101) });
    await expectRefused(app, 'token-alice', { city: spaced(51) });
    expect(await listedIds(app, 'token-alice')).toEqual(['a-1']);
  });

  // `label` is 1 to 20 characters, `line1` 1 to 100, `city` 1 to 50, all after trimming.
  it('trims tabs and line breaks before measuring a text field', async () => {
    const app = createApp();
    const padded = (length: number): string => '\t\n' + 'x'.repeat(length) + '\r\n\t';
    const longest = await save(app, 'token-bob', { label: padded(20), line1: padded(100), city: padded(50) });
    expect(longest.status).toBe(201);
    await expectRefused(app, 'token-bob', { label: padded(0) });
    await expectRefused(app, 'token-bob', { line1: padded(0) });
    await expectRefused(app, 'token-bob', { city: padded(0) });
    expect(await listedIds(app, 'token-bob')).toEqual(['a-1']);
  });

  // A user can have at most 5 addresses.
  it('holds the admin to five addresses like any other user', async () => {
    const app = createApp();
    await saveMany(app, 'token-admin', 5);
    await expectSixthRefused(app, 'token-admin');
    expect(await listedIds(app, 'token-admin')).toEqual(['a-1', 'a-2', 'a-3', 'a-4', 'a-5']);
  });

  // A user can have at most 5 addresses.
  it('keeps a full address book full after deletes that were refused', async () => {
    const app = createApp();
    await saveMany(app, 'token-alice', 5);
    expect((await remove(app, 'token-bob', 'a-1')).status).toBe(404);
    expect((await remove(app, 'token-alice', 'a-99')).status).toBe(404);
    await expectSixthRefused(app, 'token-alice');
    expect(await listedIds(app, 'token-alice')).toEqual(['a-1', 'a-2', 'a-3', 'a-4', 'a-5']);
  });

  // `GET /account/addresses` returns `200 { "addresses": [...] }`, only the caller's, oldest first.
  it('lists an address saved after a deletion last, not in the freed place', async () => {
    const app = createApp();
    await saveMany(app, 'token-alice', 3);
    expect((await remove(app, 'token-alice', 'a-2')).status).toBe(204);
    await saveMany(app, 'token-alice', 1);
    expect(await listedIds(app, 'token-alice')).toEqual(['a-1', 'a-3', 'a-4']);
  });

  // `DELETE /account/addresses/:id` returns `204` with no body.
  it('deletes a-1 without also deleting a-10 from the same book', async () => {
    const app = createApp();
    await saveMany(app, 'token-alice', 1);
    await saveMany(app, 'token-bob', 5);
    await saveMany(app, 'token-admin', 3);
    await saveMany(app, 'token-alice', 1);
    const deleted = await remove(app, 'token-alice', 'a-1');
    expect(deleted.status).toBe(204);
    expect(deleted.text).toBe('');
    expect(await listedIds(app, 'token-alice')).toEqual(['a-10']);
  });

  // `DELETE /account/addresses/:id` returns `204` with no body.
  it('leaves the cart, the stock and the account alone when an address is deleted', async () => {
    const app = createApp();
    const added = await send(app, 'POST', '/cart/items', 'token-alice', { productId: 'p-tea', quantity: 2 });
    expect(added.status).toBe(200);
    await saveMany(app, 'token-alice', 1);
    expect((await remove(app, 'token-alice', 'a-1')).status).toBe(204);
    const cart = await send<{ totalPaise: number }>(app, 'GET', '/cart', 'token-alice');
    expect(cart.body.totalPaise).toBe(50000);
    const tea = await send<{ stock: number }>(app, 'GET', '/products/p-tea', 'token-alice');
    expect(tea.body.stock).toBe(40);
    const account = await send(app, 'GET', '/account', 'token-alice');
    expect(account.body).toEqual({ id: 'alice', role: 'customer', name: 'Alice', email: 'alice@example.com' });
  });
});
