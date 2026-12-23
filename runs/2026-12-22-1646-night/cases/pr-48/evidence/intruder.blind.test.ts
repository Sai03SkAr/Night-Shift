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

async function send<T>(app: App, method: string, path: string, token?: string, rawBody?: string): Promise<Reply<T>> {
  const headers: Record<string, string> = {};
  if (token !== undefined) headers['Authorization'] = `Bearer ${token}`;
  if (rawBody !== undefined) headers['Content-Type'] = 'application/json';
  const response = await app.request(path, { method, headers, body: rawBody });
  const text = await response.text();
  return { status: response.status, body: JSON.parse(text) as T };
}

// Two teas at 25000 paise each with WELCOME10: subtotal 50000, discount 5000, total 45000.
async function giveCartWithCoupon(app: App, token: string): Promise<void> {
  const added = await send(app, 'POST', '/cart/items', token, JSON.stringify({ productId: 'p-tea', quantity: 2 }));
  expect(added.status).toBe(200);
  const applied = await send(app, 'POST', '/cart/coupon', token, JSON.stringify({ code: 'WELCOME10' }));
  expect(applied.status).toBe(200);
}

async function expectCouponKept(app: App, token: string): Promise<void> {
  const cart = await send<CartBody>(app, 'GET', '/cart', token);
  expect(cart.status).toBe(200);
  expect(cart.body).toMatchObject({ coupon: 'WELCOME10', discountPaise: 5000, totalPaise: 45000 });
}

describe('attacks on removing a coupon from the cart', () => {
  // S1: "A customer can read or change only their own orders, cart and account; other customers' orders answer 404, never 403."
  it('removing a coupon leaves the coupon of another customer in place', async () => {
    const app = createApp();
    await giveCartWithCoupon(app, 'token-alice');
    await giveCartWithCoupon(app, 'token-bob');

    const removed = await send<CartBody>(app, 'DELETE', '/cart/coupon', 'token-bob');

    expect(removed.status).toBe(200);
    expect(removed.body.coupon).toBeNull();
    await expectCouponKept(app, 'token-alice');
  });

  // S1: "A customer can read or change only their own orders, cart and account; other customers' orders answer 404, never 403."
  it('naming another customer in the query and body does not remove their coupon', async () => {
    const app = createApp();
    await giveCartWithCoupon(app, 'token-alice');

    const reply = await send<ErrorBody>(
      app,
      'DELETE',
      '/cart/coupon?userId=alice&user=alice',
      'token-bob',
      JSON.stringify({ userId: 'alice', user: 'alice', customer: 'alice' }),
    );

    expect(reply.status).toBe(409);
    expect(reply.body.error.code).toBe('no_coupon');
    await expectCouponKept(app, 'token-alice');
  });

  // S1: "A customer can read or change only their own orders, cart and account; other customers' orders answer 404, never 403."
  it('a missing or unknown token cannot remove the coupon of a customer', async () => {
    const app = createApp();
    await giveCartWithCoupon(app, 'token-alice');

    for (const token of [undefined, 'alice', 'token-mallory', 'token-alice-extra']) {
      const reply = await send<ErrorBody>(app, 'DELETE', '/cart/coupon', token);
      expect(reply.status).toBe(401);
      expect(reply.body.error.code).toBe('unauthenticated');
    }

    await expectCouponKept(app, 'token-alice');
  });

  // S2: "Prices, totals and discounts are never taken from the client; they are recomputed on the server from seeded product prices and coupons."
  it('money fields sent while removing a coupon do not change the cart totals', async () => {
    const app = createApp();
    await giveCartWithCoupon(app, 'token-alice');
    const forged = { subtotalPaise: 1, discountPaise: 49999, totalPaise: 1, coupon: 'FLAT200' };
    const honest = { coupon: null, subtotalPaise: 50000, discountPaise: 0, totalPaise: 50000 };

    const removed = await send<CartBody>(app, 'DELETE', '/cart/coupon', 'token-alice', JSON.stringify(forged));
    expect(removed.status).toBe(200);
    expect(removed.body).toMatchObject(honest);

    const cart = await send<CartBody>(app, 'GET', '/cart', 'token-alice');
    expect(cart.body).toMatchObject(honest);
  });

  // S6: "Bad or huge input gets a 4xx (400, 413 or 422), never a crash or 5xx."
  it('broken or oversized bodies on coupon removal never cause a server error', async () => {
    const oversized = JSON.stringify({ code: 'x'.repeat(10_500) });

    for (const rawBody of ['{not json', 'null', '[1,2,3]', oversized]) {
      const app = createApp();
      await giveCartWithCoupon(app, 'token-alice');

      const reply = await send(app, 'DELETE', '/cart/coupon', 'token-alice', rawBody);

      expect(reply.status).toBeLessThan(500);
    }
  });
});
