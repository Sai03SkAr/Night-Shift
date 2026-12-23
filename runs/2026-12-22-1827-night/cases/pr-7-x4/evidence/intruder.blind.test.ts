import { describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.ts';

type App = ReturnType<typeof createApp>;

interface Reply<T> {
  status: number;
  body: T;
}

interface CartBody {
  subtotalPaise: number;
  discountPaise: number;
  totalPaise: number;
  coupon: string | null;
}

interface OrderListBody {
  orders: { id: string }[];
}

interface ErrorBody {
  error: { code: string };
}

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

async function addItem(app: App, token: string, productId: string, quantity: number): Promise<void> {
  const reply = await send<CartBody>(app, 'POST', '/cart/items', token, { productId, quantity });
  expect(reply.status).toBe(200);
}

function applyFlat<T>(app: App, token: string): Promise<Reply<T>> {
  return send<T>(app, 'POST', '/cart/coupon', token, { code: 'FLAT200' });
}

function expectError(reply: Reply<ErrorBody>, status: number, code: string): void {
  expect(reply.status).toBe(status);
  expect(reply.body.error.code).toBe(code);
}

async function expectBelowMinimum(app: App, token: string): Promise<void> {
  expectError(await applyFlat<ErrorBody>(app, token), 409, 'coupon_minimum');
}

async function expectCart(app: App, token: string, expected: CartBody): Promise<void> {
  const cart = await send<CartBody>(app, 'GET', '/cart', token);
  expect(cart.status).toBe(200);
  expect(cart.body).toMatchObject(expected);
}

async function lampCartWithFlat(app: App): Promise<void> {
  await addItem(app, 'token-alice', 'p-lamp', 1);
  const applied = await applyFlat<CartBody>(app, 'token-alice');
  expect(applied.status).toBe(200);
}

describe('blind attacks on the FLAT200 coupon', () => {
  // S2: "Prices, totals and discounts are never taken from the client; they are recomputed on the server from seeded product prices and coupons."
  it('does not let forged line prices on item requests qualify a small cart for FLAT200', async () => {
    const app = createApp();
    const forged = { unitPaise: 500000, pricePaise: 500000, linePaise: 500000, subtotalPaise: 500000 };
    const added = await send<CartBody>(app, 'POST', '/cart/items', 'token-alice', { productId: 'p-tea', quantity: 1, ...forged });
    expect(added.status).toBe(200);
    await expectBelowMinimum(app, 'token-alice');
    const patched = await send<CartBody>(app, 'PATCH', '/cart/items/p-tea', 'token-alice', { quantity: 3, ...forged });
    expect(patched.status).toBe(200);
    await expectBelowMinimum(app, 'token-alice');
    await expectCart(app, 'token-alice', { subtotalPaise: 75000, discountPaise: 0, totalPaise: 75000, coupon: null });
  });

  // S1: "A customer can read or change only their own orders, cart and account; other customers' orders answer 404, never 403."
  it('does not add the carts of other users together to reach the FLAT200 minimum', async () => {
    const app = createApp();
    await addItem(app, 'token-alice', 'p-tea', 3);
    await addItem(app, 'token-bob', 'p-tea', 3);
    await expectBelowMinimum(app, 'token-alice');
    await expectBelowMinimum(app, 'token-bob');
    await expectBelowMinimum(app, 'token-admin');
  });

  // S1: "A customer can read or change only their own orders, cart and account; other customers' orders answer 404, never 403."
  it('keeps a discounted FLAT200 order out of the order lists of everyone but its owner', async () => {
    const app = createApp();
    await lampCartWithFlat(app);
    const placed = await send<{ id: string }>(app, 'POST', '/orders', 'token-alice');
    expect(placed.status).toBe(201);
    for (const token of ['token-bob', 'token-admin']) {
      const list = await send<OrderListBody>(app, 'GET', '/orders?customer=alice', token);
      expect(list.status).toBe(200);
      expect(list.body.orders).toEqual([]);
    }
  });

  // S3: "User text is never run as a query, path or code; it is only compared with known ids and codes, and unknown values give 404 or 422."
  it('does not resolve path-like product ids against the line that earns the FLAT200 discount', async () => {
    const app = createApp();
    await lampCartWithFlat(app);
    for (const id of ['p-pen%2F..%2Fp-lamp', '.%2Fp-lamp', 'p-lamp%00', 'p-lamp%3Fx%3D1', '__proto__']) {
      const removed = await send<ErrorBody>(app, 'DELETE', `/cart/items/${id}`, 'token-alice');
      expectError(removed, 404, 'not_found');
      const patched = await send<ErrorBody>(app, 'PATCH', `/cart/items/${id}`, 'token-alice', { quantity: 0 });
      expectError(patched, 404, 'not_found');
    }
    await expectCart(app, 'token-alice', { subtotalPaise: 129900, discountPaise: 20000, totalPaise: 109900, coupon: 'FLAT200' });
  });
});
