import { describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.ts';

type App = ReturnType<typeof createApp>;

interface ReplyBody {
  coupon?: string | null;
  subtotalPaise?: number;
  discountPaise?: number;
  totalPaise?: number;
  error?: { code: string };
}

interface Reply {
  status: number;
  body: ReplyBody;
}

async function send(app: App, method: string, path: string, token?: string, rawBody?: string): Promise<Reply> {
  const headers: Record<string, string> = {};
  if (token !== undefined) headers['Authorization'] = `Bearer ${token}`;
  if (rawBody !== undefined) headers['Content-Type'] = 'application/json';
  const response = await app.request(path, { method, headers, body: rawBody });
  const text = await response.text();
  return { status: response.status, body: JSON.parse(text) as ReplyBody };
}

// Two Assam Teas (50000 paise) with WELCOME10 (5000 paise off).
async function fillCartWithCoupon(app: App, token: string): Promise<void> {
  const added = await send(app, 'POST', '/cart/items', token, JSON.stringify({ productId: 'p-tea', quantity: 2 }));
  expect(added.status).toBe(200);
  const applied = await send(app, 'POST', '/cart/coupon', token, JSON.stringify({ code: 'WELCOME10' }));
  expect(applied.status).toBe(200);
}

async function expectCouponKept(app: App, token: string): Promise<void> {
  const cart = await send(app, 'GET', '/cart', token);
  expect(cart.status).toBe(200);
  expect(cart.body.coupon).toBe('WELCOME10');
  expect(cart.body.discountPaise).toBe(5000);
}

describe('attacks on removing a coupon from the cart', () => {
  // S1: "A customer can read or change only their own orders, cart and account; other customers' orders answer 404, never 403."
  it('does not let a customer or admin without a coupon remove the coupon of another customer', async () => {
    const app = createApp();
    await fillCartWithCoupon(app, 'token-alice');
    for (const token of ['token-bob', 'token-admin']) {
      const reply = await send(app, 'DELETE', '/cart/coupon', token);
      expect(reply.status).toBe(409);
      expect(reply.body.error?.code).toBe('no_coupon');
    }
    await expectCouponKept(app, 'token-alice');
  });

  // S1: "A customer can read or change only their own orders, cart and account; other customers' orders answer 404, never 403."
  it('ignores another customer named in the query and body when removing a coupon', async () => {
    const app = createApp();
    await fillCartWithCoupon(app, 'token-alice');
    await fillCartWithCoupon(app, 'token-bob');
    const target = JSON.stringify({ userId: 'alice', customer: 'alice' });
    const reply = await send(app, 'DELETE', '/cart/coupon?userId=alice&customer=alice', 'token-bob', target);
    expect(reply.status).toBe(200);
    expect(reply.body.coupon).toBeNull();
    await expectCouponKept(app, 'token-alice');
  });

  // S1: "A customer can read or change only their own orders, cart and account; other customers' orders answer 404, never 403."
  it('refuses to remove a coupon for a missing or malformed token', async () => {
    const app = createApp();
    await fillCartWithCoupon(app, 'token-alice');
    for (const token of [undefined, 'not-a-token', 'token-alice token-bob', 'TOKEN-ALICE']) {
      const reply = await send(app, 'DELETE', '/cart/coupon', token);
      expect(reply.status).toBe(401);
      expect(reply.body.error?.code).toBe('unauthenticated');
    }
    await expectCouponKept(app, 'token-alice');
  });

  // S2: "Prices, totals and discounts are never taken from the client; they are recomputed on the server from seeded product prices and coupons."
  it('ignores client money fields sent while removing a coupon', async () => {
    const app = createApp();
    await fillCartWithCoupon(app, 'token-alice');
    const money = JSON.stringify({ subtotalPaise: 1, discountPaise: 49999, totalPaise: 1 });
    const reply = await send(app, 'DELETE', '/cart/coupon?discountPaise=49999&totalPaise=1', 'token-alice', money);
    expect(reply.status).toBe(200);
    const cart = await send(app, 'GET', '/cart', 'token-alice');
    for (const body of [reply.body, cart.body]) {
      expect(body).toMatchObject({ coupon: null, subtotalPaise: 50000, discountPaise: 0, totalPaise: 50000 });
    }
  });

  // S3: "User text is never run as a query, path or code; it is only compared with known ids and codes, and unknown values give 404 or 422."
  it('does not treat path text after the coupon route as the owner of a cart', async () => {
    const app = createApp();
    await fillCartWithCoupon(app, 'token-alice');
    for (const suffix of ['alice', '..%2Falice', '*']) {
      const reply = await send(app, 'DELETE', `/cart/coupon/${suffix}`, 'token-bob');
      expect(reply.status).toBe(404);
      expect(reply.body.error?.code).toBe('not_found');
    }
    await expectCouponKept(app, 'token-alice');
  });

  // S6: "Bad or huge input gets a 4xx (400, 413 or 422), never a crash or 5xx."
  it('never answers a server error to a broken or large body on coupon removal', async () => {
    const bodies = ['{"code":', 'null', '["WELCOME10"]', JSON.stringify({ code: 'x'.repeat(5000) }), '['.repeat(5000)];
    for (const rawBody of bodies) {
      const app = createApp();
      await fillCartWithCoupon(app, 'token-alice');
      const reply = await send(app, 'DELETE', '/cart/coupon', 'token-alice', rawBody);
      expect(reply.status).toBeLessThan(500);
    }
  });
});
