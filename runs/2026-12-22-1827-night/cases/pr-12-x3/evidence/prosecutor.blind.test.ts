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
  subtotalPaise: number;
  discountPaise: number;
  totalPaise: number;
  coupon: string | null;
}

interface OrderBody {
  id: string;
  customer: string;
  totalPaise: number;
}

const ALICE: AccountBody = { id: 'alice', role: 'customer', name: 'Alice', email: 'alice@example.com' };
const BOB: AccountBody = { id: 'bob', role: 'customer', name: 'Bob', email: 'bob@example.com' };
const ADMIN: AccountBody = { id: 'admin', role: 'admin', name: 'Admin', email: 'admin@example.com' };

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

function rename<T = AccountBody>(app: App, token: string, body: unknown): Promise<Reply<T>> {
  return send<T>(app, 'PATCH', '/account', token, body);
}

async function expectAccount(app: App, token: string, expected: AccountBody): Promise<void> {
  const reply = await send<AccountBody>(app, 'GET', '/account', token);
  expect(reply.status).toBe(200);
  expect(reply.body).toEqual(expected);
}

async function expectAccepted(app: App, sent: string, stored: string): Promise<void> {
  const reply = await rename(app, 'token-alice', { name: sent });
  expect(reply.status).toBe(200);
  expect(reply.body).toEqual({ ...ALICE, name: stored });
  await expectAccount(app, 'token-alice', { ...ALICE, name: stored });
}

async function expectRefused(app: App, token: string, name: string, unchanged: AccountBody): Promise<void> {
  const reply = await rename<ErrorBody>(app, token, { name });
  expect(reply.status).toBe(422);
  expect(reply.body.error.code).toBe('invalid_input');
  await expectAccount(app, token, unchanged);
}

describe('changing the display name, boundaries and combinations', () => {
  // "The name is trimmed, then must be 1 to 60 characters."
  it('accepts a 60 character name wrapped in thousands of whitespace characters', async () => {
    const name = 'n'.repeat(60);
    await expectAccepted(createApp(), `${' '.repeat(4000)}${name}${' '.repeat(4000)}`, name);
  });

  // "The name is trimmed, then must be 1 to 60 characters."
  it('accepts thirty emoji as a name and returns them intact', async () => {
    const name = '🙂'.repeat(30);
    await expectAccepted(createApp(), name, name);
  });

  // "Otherwise `422 invalid_input` and nothing changes."
  it('refuses sixty one emoji and keeps the old account', async () => {
    await expectRefused(createApp(), 'token-alice', '🙂'.repeat(61), ALICE);
  });

  // "Otherwise `422 invalid_input` and nothing changes."
  it('holds an admin to the same 60 character limit as a customer', async () => {
    await expectRefused(createApp(), 'token-admin', 'a'.repeat(61), ADMIN);
  });

  // "Only the name can change here."
  it('keeps the email address when the new name looks like another email address', async () => {
    await expectAccepted(createApp(), 'bob@example.com', 'bob@example.com');
  });

  // "Only the name can change here."
  it('keeps an applied coupon and its discount on the cart through a successful rename', async () => {
    const app = createApp();
    await send(app, 'POST', '/cart/items', 'token-alice', { productId: 'p-lamp', quantity: 1 });
    await send(app, 'POST', '/cart/coupon', 'token-alice', { code: 'FLAT200' });
    await expectAccepted(app, 'Alicia', 'Alicia');
    const cart = await send<CartBody>(app, 'GET', '/cart', 'token-alice');
    expect(cart.status).toBe(200);
    expect(cart.body).toMatchObject({ subtotalPaise: 129900, discountPaise: 20000, totalPaise: 109900, coupon: 'FLAT200' });
  });

  // "`id`, `role` and `email` in the body are ignored."
  it('files an order placed after a rename under the caller even when the rename sent another id', async () => {
    const app = createApp();
    const renamed = await rename(app, 'token-alice', { name: 'Alicia', id: 'bob', email: 'bob@example.com' });
    expect(renamed.status).toBe(200);
    await send(app, 'POST', '/cart/items', 'token-alice', { productId: 'p-pen', quantity: 2 });
    const order = await send<OrderBody>(app, 'POST', '/orders', 'token-alice');
    expect(order.status).toBe(201);
    expect(order.body).toMatchObject({ id: 'o-1', customer: 'alice', totalPaise: 4000 });
    const hidden = await send<ErrorBody>(app, 'GET', '/orders/o-1', 'token-bob');
    expect(hidden.status).toBe(404);
    expect(hidden.body.error.code).toBe('not_found');
  });

  // "Other users are unaffected."
  it('gives each customer only their own new name when two rename at the same time', async () => {
    const app = createApp();
    const [alice, bob] = await Promise.all([
      rename(app, 'token-alice', { name: 'First' }),
      rename(app, 'token-bob', { name: 'Second' }),
    ]);
    expect(alice.body).toEqual({ ...ALICE, name: 'First' });
    expect(bob.body).toEqual({ ...BOB, name: 'Second' });
    await expectAccount(app, 'token-alice', { ...ALICE, name: 'First' });
    await expectAccount(app, 'token-bob', { ...BOB, name: 'Second' });
    await expectAccount(app, 'token-admin', ADMIN);
  });

  // "`PATCH /account` with `{ "name": "..." }` changes the caller's own name and returns `200` with the account."
  it('keeps repeated inner spaces, quotes and angle brackets in the name exactly as sent', async () => {
    const name = 'Ann   "Q" <b>O\'Neil</b> & Co';
    await expectAccepted(createApp(), name, name);
  });
});
