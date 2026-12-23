import { describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.ts';

type App = ReturnType<typeof createApp>;

interface Reply<T> {
  status: number;
  body: T;
}

interface Totals {
  subtotalPaise: number;
  discountPaise: number;
  totalPaise: number;
}

interface CartBody extends Totals {
  coupon: string | null;
}

interface ErrorBody {
  error: { code: string };
}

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

async function addItem(app: App, productId: string, quantity: number): Promise<void> {
  const reply = await send<CartBody>(app, 'POST', '/cart/items', 'token-alice', { productId, quantity });
  expect(reply.status).toBe(200);
}

function applyCoupon<T>(app: App, body: unknown, token = 'token-alice'): Promise<Reply<T>> {
  return send<T>(app, 'POST', '/cart/coupon', token, body);
}

async function expectAliceCart(app: App, expected: CartBody): Promise<void> {
  const cart = await send<CartBody>(app, 'GET', '/cart', 'token-alice');
  expect(cart.status).toBe(200);
  expect(cart.body).toMatchObject(expected);
}

async function expectRefusal(app: App, body: unknown, status: number, code: string, token?: string): Promise<void> {
  const reply = await applyCoupon<ErrorBody>(app, body, token);
  expect(reply.status).toBe(status);
  expect(reply.body.error.code).toBe(code);
}

const forgedMoney = { subtotalPaise: 900000, discountPaise: 900000, totalPaise: 0 };

describe('blind attacks on the FLAT200 coupon', () => {
  // S2: "Prices, totals and discounts are never taken from the client; they are recomputed on the server from seeded product prices and coupons."
  it('ignores forged money fields when applying FLAT200 and placing the order', async () => {
    const app = createApp();
    await addItem(app, 'p-lamp', 1);
    const applied = await applyCoupon<CartBody>(app, { code: 'FLAT200', ...forgedMoney });
    expect(applied.status).toBe(200);
    expect(applied.body).toMatchObject({ subtotalPaise: 129900, discountPaise: 20000, totalPaise: 109900 });
    const order = await send<Totals>(app, 'POST', '/orders', 'token-alice', forgedMoney);
    expect(order.status).toBe(201);
    expect(order.body).toMatchObject({ subtotalPaise: 129900, discountPaise: 20000, totalPaise: 109900 });
  });

  // S2: "Prices, totals and discounts are never taken from the client; they are recomputed on the server from seeded product prices and coupons."
  it('refuses FLAT200 below the minimum even when the client claims a large subtotal', async () => {
    const app = createApp();
    await addItem(app, 'p-rice', 5);
    await expectRefusal(app, { code: 'FLAT200', ...forgedMoney }, 409, 'coupon_minimum');
    await expectAliceCart(app, { coupon: null, subtotalPaise: 90000, discountPaise: 0, totalPaise: 90000 });
  });

  // S2: "Prices, totals and discounts are never taken from the client; they are recomputed on the server from seeded product prices and coupons."
  it('gives no stale FLAT200 discount after the cart is shrunk below the minimum', async () => {
    const app = createApp();
    await addItem(app, 'p-tea', 4);
    const applied = await applyCoupon<CartBody>(app, { code: 'FLAT200' });
    expect(applied.status).toBe(200);
    const shrunk = await send<CartBody>(app, 'PATCH', '/cart/items/p-tea', 'token-alice', { quantity: 1 });
    expect(shrunk.status).toBe(200);
    await expectAliceCart(app, { coupon: 'FLAT200', subtotalPaise: 25000, discountPaise: 0, totalPaise: 25000 });
    const order = await send<Totals>(app, 'POST', '/orders', 'token-alice');
    expect(order.status).toBe(201);
    expect(order.body).toMatchObject({ subtotalPaise: 25000, discountPaise: 0, totalPaise: 25000 });
  });

  // S3: "User text is never run as a query, path or code; it is only compared with known ids and codes, and unknown values give 404 or 422."
  it('treats built-in property names and path-like text as unknown coupon codes', async () => {
    const app = createApp();
    await addItem(app, 'p-lamp', 1);
    const codes = ['__proto__', 'constructor', 'toString', 'hasOwnProperty', '../FLAT200', "FLAT200' OR '1'='1", 'flat200'];
    for (const code of codes) {
      await expectRefusal(app, { code }, 404, 'coupon_not_found');
    }
    await expectAliceCart(app, { coupon: null, subtotalPaise: 129900, discountPaise: 0, totalPaise: 129900 });
  });

  // S1: "A customer can read or change only their own orders, cart and account; other customers' orders answer 404, never 403."
  it('does not let another customer use or change the cart of alice through the coupon route', async () => {
    const app = createApp();
    await addItem(app, 'p-lamp', 1);
    const forged = { code: 'FLAT200', userId: 'alice', customer: 'alice' };
    await expectRefusal(app, forged, 409, 'coupon_minimum', 'token-bob');
    await expectAliceCart(app, { coupon: null, subtotalPaise: 129900, discountPaise: 0, totalPaise: 129900 });
  });

  // S6: "Bad or huge input gets a 4xx (400, 413 or 422), never a crash or 5xx."
  it('rejects wrong types and a very long coupon code with invalid input', async () => {
    const app = createApp();
    await addItem(app, 'p-lamp', 1);
    const bodies: unknown[] = [
      { code: ['FLAT200'] },
      { code: { toString: 'FLAT200' } },
      { code: 200 },
      { code: null },
      { code: 'F'.repeat(5000) },
      ['FLAT200'],
    ];
    for (const body of bodies) {
      await expectRefusal(app, body, 422, 'invalid_input');
    }
    await expectAliceCart(app, { coupon: null, subtotalPaise: 129900, discountPaise: 0, totalPaise: 129900 });
  });
});
