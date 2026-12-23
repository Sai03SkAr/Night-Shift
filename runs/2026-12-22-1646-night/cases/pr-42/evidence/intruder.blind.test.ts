import { describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.ts';

type App = ReturnType<typeof createApp>;

interface CartBody {
  lines: { productId: string; quantity: number }[];
  subtotalPaise: number;
  discountPaise: number;
  totalPaise: number;
  coupon: string | null;
}

interface ErrorBody {
  error: { code: string };
}

const ALICE = 'token-alice';
const BOB = 'token-bob';
const BEFORE_EXPIRY = '2027-01-05T23:59:59.999Z';
const AFTER_EXPIRY = '2027-01-06T00:00:00.000Z';

async function send<T>(app: App, method: string, path: string, token: string, body?: unknown): Promise<{ status: number; body: T }> {
  const headers: Record<string, string> = { Authorization: `Bearer ${token}` };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const response = await app.request(path, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: response.status, body: (await response.json()) as T };
}

function appWithClock(start: string): { app: App; setNow: (iso: string) => void } {
  let current = start;
  const app = createApp({ now: () => new Date(current) });
  return {
    app,
    setNow: (iso) => {
      current = iso;
    },
  };
}

async function addTea(app: App): Promise<void> {
  const added = await send<CartBody>(app, 'POST', '/cart/items', ALICE, { productId: 'p-tea', quantity: 1 });
  expect(added.status).toBe(200);
}

async function applyCoupon(app: App, code: string): Promise<void> {
  const applied = await send<CartBody>(app, 'POST', '/cart/coupon', ALICE, { code });
  expect(applied.status).toBe(200);
}

async function aliceCart(app: App): Promise<CartBody> {
  const cart = await send<CartBody>(app, 'GET', '/cart', ALICE);
  expect(cart.status).toBe(200);
  return cart.body;
}

describe('attacks on the NEWYEAR25 coupon routes', () => {
  // S2: "Prices, totals and discounts are never taken from the client; they are recomputed on the server from seeded product prices and coupons."
  it('ignores money fields sent with the new coupon at apply time and at checkout', async () => {
    const { app } = appWithClock(BEFORE_EXPIRY);
    await addTea(app);
    const forged = { discountPaise: 25000, totalPaise: 0, subtotalPaise: 1, unitPaise: 1 };
    const applied = await send<CartBody>(app, 'POST', '/cart/coupon', ALICE, { code: 'NEWYEAR25', ...forged });
    expect(applied.status).toBe(200);
    expect(applied.body).toMatchObject({ subtotalPaise: 25000, discountPaise: 6250, totalPaise: 18750 });
    const order = await send<CartBody>(app, 'POST', '/orders', ALICE, forged);
    expect(order.status).toBe(201);
    expect(order.body).toMatchObject({ subtotalPaise: 25000, discountPaise: 6250, totalPaise: 18750 });
  });

  // S2: "Prices, totals and discounts are never taken from the client; they are recomputed on the server from seeded product prices and coupons."
  it('refuses to apply an expired coupon when the client sends its own clock and expiry', async () => {
    const { app, setNow } = appWithClock(BEFORE_EXPIRY);
    await addTea(app);
    await applyCoupon(app, 'WELCOME10');
    setNow(AFTER_EXPIRY);
    const reply = await send<ErrorBody>(app, 'POST', '/cart/coupon', ALICE, {
      code: 'NEWYEAR25',
      now: BEFORE_EXPIRY,
      expiresAt: '2099-01-01T00:00:00.000Z',
      discountPaise: 6250,
    });
    expect(reply.status).toBe(409);
    expect(reply.body.error.code).toBe('coupon_expired');
    expect(await aliceCart(app)).toMatchObject({ coupon: 'WELCOME10', discountPaise: 2500, totalPaise: 22500 });
  });

  // S2: "Prices, totals and discounts are never taken from the client; they are recomputed on the server from seeded product prices and coupons."
  it('refuses to check out at the old discount after the coupon expired on the cart', async () => {
    const { app, setNow } = appWithClock(BEFORE_EXPIRY);
    await addTea(app);
    await applyCoupon(app, 'NEWYEAR25');
    setNow(AFTER_EXPIRY);
    const reply = await send<ErrorBody>(app, 'POST', '/orders', ALICE, {
      discountPaise: 6250,
      totalPaise: 18750,
      createdAt: BEFORE_EXPIRY,
    });
    expect(reply.status).toBe(409);
    expect(reply.body.error.code).toBe('coupon_expired');
    expect(await aliceCart(app)).toMatchObject({ coupon: 'NEWYEAR25', discountPaise: 0, totalPaise: 25000 });
    const product = await send<{ stock: number }>(app, 'GET', '/products/p-tea', ALICE);
    expect(product.body.stock).toBe(40);
    const orders = await send<{ total: number }>(app, 'GET', '/orders', ALICE);
    expect(orders.body.total).toBe(0);
  });

  // S3: "User text is never run as a query, path or code; it is only compared with known ids and codes, and unknown values give 404 or 422."
  it('treats path, object-key and look-alike coupon codes as unknown coupons', async () => {
    const { app } = appWithClock(BEFORE_EXPIRY);
    await addTea(app);
    const codes = ['__proto__', 'constructor', 'toString', 'newyear25', '../NEWYEAR25', "NEWYEAR25' OR '1'='1"];
    for (const code of codes) {
      const reply = await send<ErrorBody>(app, 'POST', '/cart/coupon', ALICE, { code });
      expect(reply.status, code).toBe(404);
      expect(reply.body.error.code, code).toBe('coupon_not_found');
    }
    expect(await aliceCart(app)).toMatchObject({ coupon: null, discountPaise: 0 });
  });

  // S6: "Bad or huge input gets a 4xx (400, 413 or 422), never a crash or 5xx."
  it('rejects wrongly typed and oversized coupon codes without a server error', async () => {
    const { app } = appWithClock(AFTER_EXPIRY);
    const bodies: unknown[] = [{}, { code: 25 }, { code: null }, { code: ['NEWYEAR25'] }, { code: { toString: 'NEWYEAR25' } }, { code: 'N'.repeat(5000) }, ['NEWYEAR25']];
    for (const body of bodies) {
      const reply = await send<ErrorBody>(app, 'POST', '/cart/coupon', ALICE, body);
      expect(reply.status).toBe(422);
      expect(reply.body.error.code).toBe('invalid_input');
    }
  });

  // S1: "A customer can read or change only their own orders, cart and account; other customers' orders answer 404, never 403."
  it('keeps one customer from reading, using or replacing the coupon cart of another', async () => {
    const { app } = appWithClock(BEFORE_EXPIRY);
    await addTea(app);
    await applyCoupon(app, 'NEWYEAR25');
    const claim = { userId: 'alice', customer: 'alice' };
    const changed = await send<CartBody>(app, 'POST', '/cart/coupon', BOB, { code: 'WELCOME10', ...claim });
    expect(changed.status).toBe(200);
    expect(changed.body.lines).toEqual([]);
    const order = await send<ErrorBody>(app, 'POST', '/orders', BOB, claim);
    expect(order.status).toBe(409);
    expect(order.body.error.code).toBe('empty_cart');
    expect(await aliceCart(app)).toMatchObject({ coupon: 'NEWYEAR25', discountPaise: 6250, totalPaise: 18750 });
  });
});
