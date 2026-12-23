import { describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.ts';

type App = ReturnType<typeof createApp>;

interface Reply<T> {
  status: number;
  body: T;
}

interface Account {
  id: string;
  role: string;
  name: string;
  email: string;
}

interface ErrorBody {
  error: { code: string };
}

interface CartBody {
  lines: { productId: string; quantity: number }[];
  subtotalPaise: number;
  discountPaise: number;
  totalPaise: number;
  coupon: string | null;
}

const ALICE: Account = { id: 'alice', role: 'customer', name: 'Alice', email: 'alice@example.com' };
const BOB: Account = { id: 'bob', role: 'customer', name: 'Bob', email: 'bob@example.com' };
const ADMIN: Account = { id: 'admin', role: 'admin', name: 'Admin', email: 'admin@example.com' };

async function send<T>(app: App, method: string, path: string, token: string, body?: unknown): Promise<Reply<T>> {
  const headers: Record<string, string> = { Authorization: `Bearer ${token}` };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const response = await app.request(path, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  return { status: response.status, body: JSON.parse(text) as T };
}

function rename<T = Account>(app: App, token: string, body: unknown): Promise<Reply<T>> {
  return send<T>(app, 'PATCH', '/account', token, body);
}

async function expectAccount(app: App, token: string, expected: Account): Promise<void> {
  const reply = await send<Account>(app, 'GET', '/account', token);
  expect(reply.status).toBe(200);
  expect(reply.body).toEqual(expected);
}

async function expectRefused(app: App, token: string, body: unknown): Promise<void> {
  const reply = await rename<ErrorBody>(app, token, body);
  expect(reply.status).toBe(422);
  expect(reply.body.error.code).toBe('invalid_input');
}

describe('changing the display name: cross-examination', () => {
  // "`PATCH /account` with `{ "name": "..." }` changes the caller's own name and returns `200` with the account."
  it('returns the account with 200 when the caller submits the name they already have', async () => {
    const app = createApp();
    const reply = await rename(app, 'token-bob', { name: 'Bob' });
    expect(reply.status).toBe(200);
    expect(reply.body).toEqual(BOB);
  });

  // "The name is trimmed, then must be 1 to 60 characters."
  it('trims non-breaking and ideographic spaces before applying the 60 character limit', async () => {
    const app = createApp();
    const name = 'a'.repeat(60);
    const reply = await rename(app, 'token-alice', { name: `\u00a0\u3000${name}\u3000\u00a0` });
    expect(reply.status).toBe(200);
    expect(reply.body).toEqual({ ...ALICE, name });
    await expectAccount(app, 'token-alice', { ...ALICE, name });
  });

  // "Otherwise `422 invalid_input` and nothing changes."
  it('refuses a name made only of non-breaking and ideographic spaces', async () => {
    const app = createApp();
    await expectRefused(app, 'token-alice', { name: '\u00a0\u3000\u00a0' });
    await expectAccount(app, 'token-alice', ALICE);
  });

  // "Otherwise `422 invalid_input` and nothing changes."
  it('applies none of the other fields when the name in the same body is refused', async () => {
    const app = createApp();
    await expectRefused(app, 'token-alice', { name: '   ', id: 'bob', role: 'admin', email: 'new@example.com' });
    await expectAccount(app, 'token-alice', ALICE);
    await expectAccount(app, 'token-bob', BOB);
  });

  // "Otherwise `422 invalid_input` and nothing changes."
  it('keeps the cart, its coupon and product stock when a rename is refused', async () => {
    const app = createApp();
    await send(app, 'POST', '/cart/items', 'token-alice', { productId: 'p-lamp', quantity: 1 });
    await send(app, 'POST', '/cart/coupon', 'token-alice', { code: 'FLAT200' });
    await expectRefused(app, 'token-alice', { name: 'n'.repeat(61) });
    const cart = await send<CartBody>(app, 'GET', '/cart', 'token-alice');
    expect(cart.body.lines).toHaveLength(1);
    expect(cart.body.lines[0]).toMatchObject({ productId: 'p-lamp', quantity: 1 });
    expect(cart.body).toMatchObject({ subtotalPaise: 129900, discountPaise: 20000, totalPaise: 109900, coupon: 'FLAT200' });
    const lamp = await send<{ stock: number }>(app, 'GET', '/products/p-lamp', 'token-alice');
    expect(lamp.body.stock).toBe(5);
  });

  // "`id`, `role` and `email` in the body are ignored."
  it('renames successfully even when the ignored id, role and email have the wrong types', async () => {
    const app = createApp();
    const reply = await rename(app, 'token-alice', { name: 'Ally', id: 42, role: null, email: ['not-an-email'] });
    expect(reply.status).toBe(200);
    expect(reply.body).toEqual({ ...ALICE, name: 'Ally' });
    await expectAccount(app, 'token-alice', { ...ALICE, name: 'Ally' });
  });

  // "Only the name can change here."
  it('leaves an admin with admin access after they send a customer role with a new name', async () => {
    const app = createApp();
    const reply = await rename(app, 'token-admin', { name: 'Root', role: 'customer' });
    expect(reply.status).toBe(200);
    expect(reply.body).toEqual({ ...ADMIN, name: 'Root' });
    const report = await send<{ orders: number; revenuePaise: number }>(app, 'GET', '/admin/reports/sales', 'token-admin');
    expect(report.status).toBe(200);
    expect(report.body).toEqual({ orders: 0, revenuePaise: 0 });
  });

  // "Only the name can change here."
  it('does not add unknown body fields to the account', async () => {
    const app = createApp();
    const reply = await rename(app, 'token-bob', { name: 'Robert', nickname: 'Bobby', password: 'secret' });
    expect(reply.status).toBe(200);
    expect(reply.body).toEqual({ ...BOB, name: 'Robert' });
    await expectAccount(app, 'token-bob', { ...BOB, name: 'Robert' });
  });

  // "Other users are unaffected."
  it('leaves both customers unchanged when the admin renames themselves', async () => {
    const app = createApp();
    const reply = await rename(app, 'token-admin', { name: 'Store Manager' });
    expect(reply.status).toBe(200);
    await expectAccount(app, 'token-alice', ALICE);
    await expectAccount(app, 'token-bob', BOB);
  });
});
