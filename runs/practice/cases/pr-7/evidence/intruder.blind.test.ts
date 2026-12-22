import { describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.ts';

type App = ReturnType<typeof createApp>;

interface CartBody {
  subtotalPaise: number;
  discountPaise: number;
  totalPaise: number;
  coupon: string | null;
}

interface ErrorBody {
  error: { code: string };
}

interface Reply<T> {
  status: number;
  body: T;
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

async function addItem(app: App, token: string, productId: string, quantity: number): Promise<void> {
  const reply = await send<CartBody>(app, 'POST', '/cart/items', token, { productId, quantity });
  expect(reply.status).toBe(200);
}

function applyCoupon<T>(app: App, token: string, body: unknown): Promise<Reply<T>> {
  return send<T>(app, 'POST', '/cart/coupon', token, body);
}

async function expectRefusal(app: App, body: unknown, status: number, code: string): Promise<void> {
  const reply = await applyCoupon<ErrorBody>(app, 'token-alice', body);
  expect(reply.status).toBe(status);
  expect(reply.body.error.code).toBe(code);
}

async function expectUndiscountedCart(app: App, token: string, subtotalPaise: number): Promise<void> {
  const cart = await send<CartBody>(app, 'GET', '/cart', token);
  expect(cart.status).toBe(200);
  expect(cart.body).toMatchObject({ subtotalPaise, discountPaise: 0, totalPaise: subtotalPaise, coupon: null });
}

describe('attacks on the FLAT200 coupon routes', () => {
  // S2: "Prices, totals and discounts are never taken from the client; they are recomputed on the server from seeded product prices and coupons."
  it('refuses FLAT200 on a small cart even when the client claims a large subtotal', async () => {
    const app = createApp();
    await addItem(app, 'token-alice', 'p-tea', 3);
    const forged = { code: 'FLAT200', subtotalPaise: 500000, discountPaise: 20000, totalPaise: 1 };
    await expectRefusal(app, forged, 409, 'coupon_minimum');
    await expectUndiscountedCart(app, 'token-alice', 75000);
  });

  // S2: "Prices, totals and discounts are never taken from the client; they are recomputed on the server from seeded product prices and coupons."
  it('drops the FLAT200 discount from an order whose cart shrank below the minimum', async () => {
    const app = createApp();
    await addItem(app, 'token-alice', 'p-tea', 4);
    const applied = await applyCoupon<CartBody>(app, 'token-alice', { code: 'FLAT200', discountPaise: 99999 });
    expect(applied.status).toBe(200);
    expect(applied.body).toMatchObject({ discountPaise: 20000, totalPaise: 80000 });
    const shrunk = await send<CartBody>(app, 'PATCH', '/cart/items/p-tea', 'token-alice', { quantity: 1 });
    expect(shrunk.status).toBe(200);
    const order = await send<CartBody>(app, 'POST', '/orders', 'token-alice', { discountPaise: 20000, totalPaise: 5000 });
    expect(order.status).toBe(201);
    expect(order.body).toMatchObject({ subtotalPaise: 25000, discountPaise: 0, totalPaise: 25000 });
  });

  // S1: "A customer can read or change only their own orders, cart and account; other customers' orders answer 404, never 403."
  it('keeps a coupon request naming another customer away from that customer cart', async () => {
    const app = createApp();
    await addItem(app, 'token-alice', 'p-tea', 4);
    const forged = { code: 'FLAT200', userId: 'alice', customer: 'alice' };
    const reply = await applyCoupon<ErrorBody>(app, 'token-bob', forged);
    expect(reply.status).toBe(409);
    expect(reply.body.error.code).toBe('coupon_minimum');
    await expectUndiscountedCart(app, 'token-alice', 100000);
  });

  // S3: "User text is never run as a query, path or code; it is only compared with known ids and codes, and unknown values give 404 or 422."
  it('treats built-in object names and path-like text as unknown coupon codes', async () => {
    const app = createApp();
    await addItem(app, 'token-alice', 'p-tea', 4);
    const codes = ['__proto__', 'constructor', 'toString', 'hasOwnProperty', '../FLAT200', 'flat200', 'FLAT200 '];
    for (const code of codes) {
      await expectRefusal(app, { code }, 404, 'coupon_not_found');
    }
    await expectUndiscountedCart(app, 'token-alice', 100000);
  });

  // S6: "Bad or huge input gets a 4xx (400, 413 or 422), never a crash or 5xx."
  it('rejects wrongly typed and very long coupon codes as invalid input', async () => {
    const app = createApp();
    await addItem(app, 'token-alice', 'p-tea', 4);
    const codes: unknown[] = [undefined, null, 200, true, ['FLAT200'], { toString: 'FLAT200' }, '', 'F'.repeat(5000)];
    for (const code of codes) {
      await expectRefusal(app, { code }, 422, 'invalid_input');
    }
    await expectRefusal(app, ['FLAT200'], 422, 'invalid_input');
    await expectUndiscountedCart(app, 'token-alice', 100000);
  });
});
