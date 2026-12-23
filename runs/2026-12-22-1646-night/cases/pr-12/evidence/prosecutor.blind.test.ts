import { describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.ts';

type App = ReturnType<typeof createApp>;

interface Reply<T> {
  status: number;
  body: T;
}

interface AccountBody {
  id: string;
  role: string;
  name: string;
  email: string;
}

interface ErrorBody {
  error: { code: string };
}

interface CartBody {
  lines: { productId: string; quantity: number; linePaise: number }[];
  totalPaise: number;
}

interface ProductBody {
  stock: number;
}

const ALICE: AccountBody = { id: 'alice', role: 'customer', name: 'Alice', email: 'alice@example.com' };
const BOB: AccountBody = { id: 'bob', role: 'customer', name: 'Bob', email: 'bob@example.com' };
const ADMIN: AccountBody = { id: 'admin', role: 'admin', name: 'Admin', email: 'admin@example.com' };

async function send<T>(app: App, method: string, path: string, token?: string, body?: unknown): Promise<Reply<T>> {
  const headers: Record<string, string> = {};
  if (token !== undefined) headers['Authorization'] = `Bearer ${token}`;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const response = await app.request(path, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  return { status: response.status, body: JSON.parse(text) as T };
}

function patchAccount<T = AccountBody>(app: App, body: unknown, token = 'token-alice'): Promise<Reply<T>> {
  return send<T>(app, 'PATCH', '/account', token, body);
}

async function readAccount(app: App, token = 'token-alice'): Promise<AccountBody> {
  const reply = await send<AccountBody>(app, 'GET', '/account', token);
  expect(reply.status).toBe(200);
  return reply.body;
}

async function expectAccepted(sent: string, stored: string): Promise<void> {
  const app = createApp();
  const reply = await patchAccount(app, { name: sent });
  expect(reply.status).toBe(200);
  expect(reply.body).toEqual({ ...ALICE, name: stored });
  expect(await readAccount(app)).toEqual({ ...ALICE, name: stored });
}

async function expectRejected(body: unknown): Promise<void> {
  const app = createApp();
  const reply = await patchAccount<ErrorBody>(app, body);
  expect(reply.status).toBe(422);
  expect(reply.body.error.code).toBe('invalid_input');
  expect(await readAccount(app)).toEqual(ALICE);
}

describe('changing the display name', () => {
  // "`PATCH /account` with `{ "name": "..." }` changes the caller's own name and returns `200` with the account."
  it('returns 200 with the caller account carrying the new name', async () => {
    const reply = await patchAccount(createApp(), { name: 'Alice Kumar' });
    expect(reply.status).toBe(200);
    expect(reply.body).toEqual({ ...ALICE, name: 'Alice Kumar' });
  });

  // "The name is trimmed, then must be 1 to 60 characters."
  it('removes surrounding whitespace before storing the name', async () => {
    await expectAccepted('  \t Alice Kumar \n ', 'Alice Kumar');
  });

  // "The name is trimmed, then must be 1 to 60 characters."
  it('accepts trimmed names of exactly 1 and exactly 60 characters', async () => {
    const longest = 'a'.repeat(60);
    await expectAccepted('Z', 'Z');
    await expectAccepted('   Z   ', 'Z');
    await expectAccepted(longest, longest);
    await expectAccepted(`     ${longest}     `, longest);
  });

  // "Otherwise `422 invalid_input` and nothing changes."
  it('rejects a name of 61 characters and keeps the old name', async () => {
    const tooLong = 'a'.repeat(61);
    await expectRejected({ name: tooLong });
    await expectRejected({ name: `  ${tooLong}  ` });
  });

  // "Otherwise `422 invalid_input` and nothing changes."
  it('rejects an empty or blank name and keeps the old name', async () => {
    await expectRejected({ name: '' });
    await expectRejected({ name: '    ' });
    await expectRejected({ name: ' \t\n ' });
  });

  // "Otherwise `422 invalid_input` and nothing changes."
  it('rejects a missing or non-text name and keeps the old name', async () => {
    await expectRejected({});
    await expectRejected({ name: null });
    await expectRejected({ name: 42 });
    await expectRejected({ name: ['Alice Kumar'] });
  });

  // "`id`, `role` and `email` in the body are ignored."
  it('ignores id, role and email sent along with a new name', async () => {
    const app = createApp();
    const reply = await patchAccount(app, { name: 'Mallory', id: 'bob', role: 'admin', email: 'mallory@example.com' });
    expect(reply.status).toBe(200);
    expect(reply.body).toEqual({ ...ALICE, name: 'Mallory' });
    expect(await readAccount(app)).toEqual({ ...ALICE, name: 'Mallory' });
    expect(await readAccount(app, 'token-bob')).toEqual(BOB);
    const report = await send<ErrorBody>(app, 'GET', '/admin/reports/sales', 'token-alice');
    expect(report.status).toBe(403);
  });

  // "Only the name can change here."
  it('leaves the cart and the product stock as they were', async () => {
    const app = createApp();
    const added = await send<CartBody>(app, 'POST', '/cart/items', 'token-alice', { productId: 'p-lamp', quantity: 2 });
    expect(added.status).toBe(200);
    const renamed = await patchAccount(app, { name: 'Alice Kumar' });
    expect(renamed.status).toBe(200);
    const cart = await send<CartBody>(app, 'GET', '/cart', 'token-alice');
    expect(cart.body).toEqual(added.body);
    expect(cart.body.totalPaise).toBe(259800);
    const lamp = await send<ProductBody>(app, 'GET', '/products/p-lamp');
    expect(lamp.body.stock).toBe(5);
  });

  // "`GET /account` shows the new name afterwards."
  it('shows the latest name on later reads of the account', async () => {
    const app = createApp();
    await patchAccount(app, { name: 'First Name' });
    expect(await readAccount(app)).toEqual({ ...ALICE, name: 'First Name' });
    await patchAccount(app, { name: 'Second Name' });
    expect(await readAccount(app)).toEqual({ ...ALICE, name: 'Second Name' });
  });

  // "Other users are unaffected."
  it('leaves every other user unchanged when one user is renamed', async () => {
    const app = createApp();
    const reply = await patchAccount(app, { name: 'Robert' }, 'token-bob');
    expect(reply.status).toBe(200);
    expect(reply.body).toEqual({ ...BOB, name: 'Robert' });
    expect(await readAccount(app)).toEqual(ALICE);
    expect(await readAccount(app, 'token-admin')).toEqual(ADMIN);
  });
});
