import { describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.ts';

type App = ReturnType<typeof createApp>;

interface Reply<T> {
  status: number;
  text: string;
  body: T;
}

interface Address {
  id: string;
  label: string;
  line1: string;
  city: string;
  pincode: string;
}

interface AddressList {
  addresses: Address[];
}

interface ErrorBody {
  error: { code: string };
}

const ALICE = 'token-alice';
const BOB = 'token-bob';
const PATH = '/account/addresses';
const HOME = { label: 'Home', line1: '12 Park Road', city: 'Pune', pincode: '411001' };

async function send<T>(app: App, method: string, path: string, token: string, body?: unknown): Promise<Reply<T>> {
  const headers: Record<string, string> = { Authorization: `Bearer ${token}` };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const response = await app.request(path, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  const parsed: unknown = text === '' ? null : JSON.parse(text);
  return { status: response.status, text, body: parsed as T };
}

function add<T = Address>(app: App, token: string, fields: Record<string, unknown> = {}): Promise<Reply<T>> {
  return send<T>(app, 'POST', PATH, token, { ...HOME, ...fields });
}

function remove<T = null>(app: App, token: string, id: string): Promise<Reply<T>> {
  return send<T>(app, 'DELETE', `${PATH}/${id}`, token);
}

async function addLabelled(app: App, token: string, labels: string[]): Promise<void> {
  for (const label of labels) {
    const reply = await add(app, token, { label });
    expect(reply.status).toBe(201);
  }
}

async function listIds(app: App, token: string): Promise<string[]> {
  const reply = await send<AddressList>(app, 'GET', PATH, token);
  expect(reply.status).toBe(200);
  return reply.body.addresses.map((address) => address.id);
}

async function expectAccepted(fields: Record<string, unknown>): Promise<void> {
  const reply = await add(createApp(), ALICE, fields);
  expect(reply.status, JSON.stringify(fields)).toBe(201);
}

async function expectRejected(fields: Record<string, unknown>): Promise<void> {
  const app = createApp();
  const reply = await add<ErrorBody>(app, ALICE, fields);
  expect(reply.status, JSON.stringify(fields)).toBe(422);
  expect(reply.body.error.code).toBe('invalid_input');
  expect(await listIds(app, ALICE)).toEqual([]);
}

function padded(value: string): string {
  return `   ${value}   `;
}

describe('address book', () => {
  // "`GET /account/addresses` returns `200 { "addresses": [...] }`, only the caller's, oldest first."
  it('lists only the caller own addresses with the oldest first', async () => {
    const app = createApp();
    expect(await listIds(app, ALICE)).toEqual([]);
    await addLabelled(app, ALICE, ['Zed']);
    await addLabelled(app, BOB, ['Bob place']);
    await addLabelled(app, ALICE, ['Amy']);

    const alice = await send<AddressList>(app, 'GET', PATH, ALICE);
    expect(alice.status).toBe(200);
    expect(alice.body.addresses).toMatchObject([
      { ...HOME, id: 'a-1', label: 'Zed' },
      { ...HOME, id: 'a-3', label: 'Amy' },
    ]);
    expect(await listIds(app, BOB)).toEqual(['a-2']);
  });

  // "`POST /account/addresses` with `{ "label", "line1", "city", "pincode" }` returns `201` with the saved address, including an `id` (`a-1`, `a-2`, ... across all users)."
  it('returns each saved address with the next shared id and leaves the cart and stock alone', async () => {
    const app = createApp();
    await send(app, 'POST', '/cart/items', ALICE, { productId: 'p-pen', quantity: 3 });

    const first = await add(app, ALICE);
    expect(first.status).toBe(201);
    expect(first.body).toMatchObject({ ...HOME, id: 'a-1' });
    const second = await add(app, BOB, { label: 'Office' });
    expect(second.status).toBe(201);
    expect(second.body).toMatchObject({ ...HOME, id: 'a-2', label: 'Office' });

    const cart = await send<{ totalPaise: number }>(app, 'GET', '/cart', ALICE);
    expect(cart.body.totalPaise).toBe(6000);
    const pen = await send<{ stock: number }>(app, 'GET', '/products/p-pen', ALICE);
    expect(pen.body.stock).toBe(200);
  });

  // "`label` is 1 to 20 characters, `line1` 1 to 100, `city` 1 to 50, all after trimming."
  it('accepts text fields at their shortest and longest lengths once trimmed', async () => {
    await expectAccepted({ label: 'a', line1: 'b', city: 'c' });
    await expectAccepted({ label: 'a'.repeat(20), line1: 'b'.repeat(100), city: 'c'.repeat(50) });
    await expectAccepted({
      label: padded('a'.repeat(20)),
      line1: padded('b'.repeat(100)),
      city: padded('c'.repeat(50)),
    });
  });

  // "Otherwise `422 invalid_input`."
  it('rejects text fields that are blank or one character too long and saves nothing', async () => {
    const limits = { label: 20, line1: 100, city: 50 };
    for (const [field, limit] of Object.entries(limits)) {
      await expectRejected({ [field]: '' });
      await expectRejected({ [field]: '   ' });
      await expectRejected({ [field]: 'x'.repeat(limit + 1) });
    }
  });

  // "`pincode` is a string of exactly 6 digits that does not start with 0."
  it('accepts only a six digit pincode string that does not start with zero', async () => {
    await expectAccepted({ pincode: '100000' });
    await expectAccepted({ pincode: '999999' });
    for (const pincode of ['012345', '41100', '4110011', '41100a', '411 01', ' 411001 ', 411001]) {
      await expectRejected({ pincode });
    }
  });

  // "A user can have at most 5 addresses."
  it('lets each user keep five addresses and refuses a sixth until one is removed', async () => {
    const app = createApp();
    await addLabelled(app, ALICE, ['one', 'two', 'three', 'four', 'five']);

    const sixth = await add<ErrorBody>(app, ALICE);
    expect(sixth.status).toBe(409);
    expect(sixth.body.error.code).toBe('address_limit');
    expect(await listIds(app, ALICE)).toEqual(['a-1', 'a-2', 'a-3', 'a-4', 'a-5']);

    await addLabelled(app, BOB, ['bob still has room']);
    expect((await remove(app, ALICE, 'a-3')).status).toBe(204);
    await addLabelled(app, ALICE, ['replacement']);
    expect(await listIds(app, ALICE)).toHaveLength(5);
  });

  // "`DELETE /account/addresses/:id` returns `204` with no body."
  it('removes just the chosen address and answers with an empty body', async () => {
    const app = createApp();
    await addLabelled(app, ALICE, ['one', 'two', 'three']);
    await addLabelled(app, BOB, ['bob']);

    const reply = await remove(app, ALICE, 'a-2');
    expect(reply.status).toBe(204);
    expect(reply.text).toBe('');
    expect(await listIds(app, ALICE)).toEqual(['a-1', 'a-3']);
    expect(await listIds(app, BOB)).toEqual(['a-4']);
  });

  // "An unknown id, or another user's address, gives `404 not_found`."
  it('answers not found for an unknown id or another user address and keeps it', async () => {
    const app = createApp();
    await addLabelled(app, ALICE, ['one']);

    const attempts: [string, string][] = [
      [BOB, 'a-1'],
      [ALICE, 'a-99'],
    ];
    for (const [token, id] of attempts) {
      const reply = await remove<ErrorBody>(app, token, id);
      expect(reply.status).toBe(404);
      expect(reply.body.error.code).toBe('not_found');
    }
    expect(await listIds(app, ALICE)).toEqual(['a-1']);
  });

  // "Ids are never reused."
  it('gives a new address a fresh id after earlier ones were deleted', async () => {
    const app = createApp();
    await addLabelled(app, ALICE, ['one', 'two']);
    expect((await remove(app, ALICE, 'a-2')).status).toBe(204);
    expect((await remove(app, ALICE, 'a-1')).status).toBe(204);

    const next = await add(app, BOB);
    expect(next.status).toBe(201);
    expect(next.body.id).toBe('a-3');
  });
});
