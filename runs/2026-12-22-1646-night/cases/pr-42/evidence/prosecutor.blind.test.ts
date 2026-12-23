import { describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.ts';

type App = ReturnType<typeof createApp>;

interface Reply<T> {
  status: number;
  body: T;
}

interface LineBody {
  productId: string;
  quantity: number;
}

interface CartBody {
  lines: LineBody[];
  subtotalPaise: number;
  discountPaise: number;
  totalPaise: number;
  coupon: string | null;
}

interface OrderBody {
  discountPaise: number;
  totalPaise: number;
}

interface ErrorBody {
  error: { code: string };
}

const LAST_VALID_INSTANT = '2027-01-05T23:59:59.999Z';
const FIRST_EXPIRED_INSTANT = '2027-01-06T00:00:00.000Z';
const BEFORE_EXPIRY = '2027-01-05T12:00:00.000Z';
const ALICE = 'token-alice';
const BOB = 'token-bob';

function appAt(start: string): { app: App; setTime: (iso: string) => void } {
  let current = start;
  const app = createApp({ now: () => new Date(current) });
  return {
    app,
    setTime: (iso: string) => {
      current = iso;
    },
  };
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

function applyCoupon<T = CartBody>(app: App, token: string, code: string): Promise<Reply<T>> {
  return send<T>(app, 'POST', '/cart/coupon', token, { code });
}

async function readCart(app: App, token: string): Promise<CartBody> {
  const reply = await send<CartBody>(app, 'GET', '/cart', token);
  expect(reply.status).toBe(200);
  return reply.body;
}

async function stockOf(app: App, productId: string): Promise<number | undefined> {
  const reply = await send<{ products: { id: string; stock: number }[] }>(app, 'GET', '/products');
  return reply.body.products.find((product) => product.id === productId)?.stock;
}

/** Alice holds two teas (50000 paise) with NEWYEAR25 applied, then the clock passes the expiry. */
async function aliceWithExpiredCoupon(): Promise<App> {
  const { app, setTime } = appAt(BEFORE_EXPIRY);
  await addItem(app, ALICE, 'p-tea', 2);
  const applied = await applyCoupon(app, ALICE, 'NEWYEAR25');
  expect(applied.status).toBe(200);
  setTime(FIRST_EXPIRED_INSTANT);
  return app;
}

describe('NEWYEAR25 expiring coupon', () => {
  // "`NEWYEAR25` takes 25% off the subtotal, rounded down to a whole paise."
  it('takes a quarter off the whole subtotal and rounds the discount down', async () => {
    const { app } = appAt(BEFORE_EXPIRY);
    for (const productId of ['p-pen', 'p-soap']) {
      const priced = await send(app, 'PATCH', `/admin/products/${productId}/price`, 'token-admin', { pricePaise: 2003 });
      expect(priced.status).toBe(200);
      await addItem(app, ALICE, productId, 1);
    }
    const applied = await applyCoupon(app, ALICE, 'NEWYEAR25');
    expect(applied.status).toBe(200);
    // subtotal 2 * 2003 = 4006; a quarter is 1001.5, so 1001; total 4006 - 1001 = 3005
    expect(applied.body).toMatchObject({ coupon: 'NEWYEAR25', subtotalPaise: 4006, discountPaise: 1001, totalPaise: 3005 });
  });

  // "It works up to and including `2027-01-05T23:59:59.999Z`."
  it('still discounts the cart and the order at the very last valid millisecond', async () => {
    const { app } = appAt(LAST_VALID_INSTANT);
    await addItem(app, ALICE, 'p-tea', 2);
    const applied = await applyCoupon(app, ALICE, 'NEWYEAR25');
    expect(applied.status).toBe(200);
    // 2 * 25000 = 50000; a quarter is 12500; total 37500
    expect(await readCart(app, ALICE)).toMatchObject({ coupon: 'NEWYEAR25', discountPaise: 12500, totalPaise: 37500 });
    const order = await send<OrderBody>(app, 'POST', '/orders', ALICE);
    expect(order.status).toBe(201);
    expect(order.body).toMatchObject({ discountPaise: 12500, totalPaise: 37500 });
  });

  // "Applying it later gives `409 coupon_expired` and leaves any coupon already on the cart in place."
  it('refuses to apply the coupon one millisecond too late and keeps the earlier coupon', async () => {
    const { app } = appAt(FIRST_EXPIRED_INSTANT);
    await addItem(app, ALICE, 'p-tea', 2);
    await addItem(app, BOB, 'p-tea', 2);
    const earlier = await applyCoupon(app, ALICE, 'WELCOME10');
    expect(earlier.status).toBe(200);
    for (const token of [ALICE, BOB]) {
      const late = await applyCoupon<ErrorBody>(app, token, 'NEWYEAR25');
      expect(late.status).toBe(409);
      expect(late.body.error.code).toBe('coupon_expired');
    }
    expect(await readCart(app, ALICE)).toMatchObject({ coupon: 'WELCOME10', discountPaise: 5000, totalPaise: 45000 });
    expect(await readCart(app, BOB)).toMatchObject({ coupon: null, discountPaise: 0, totalPaise: 50000 });
  });

  // "If it expires while on a cart, `GET /cart` still shows the coupon but `discountPaise` is 0."
  it('keeps showing an expired coupon on the cart with no discount', async () => {
    const app = await aliceWithExpiredCoupon();
    expect(await readCart(app, ALICE)).toMatchObject({
      coupon: 'NEWYEAR25',
      subtotalPaise: 50000,
      discountPaise: 0,
      totalPaise: 50000,
    });
  });

  // "`POST /orders` with an expired coupon on the cart gives `409 coupon_expired`; no order is created, stock is unchanged and the cart is kept."
  it('rejects checkout with an expired coupon without creating an order or touching stock or carts', async () => {
    const app = await aliceWithExpiredCoupon();
    await addItem(app, BOB, 'p-pen', 3);
    const order = await send<ErrorBody>(app, 'POST', '/orders', ALICE);
    expect(order.status).toBe(409);
    expect(order.body.error.code).toBe('coupon_expired');
    const orders = await send<{ total: number }>(app, 'GET', '/orders', ALICE);
    expect(orders.body.total).toBe(0);
    expect(await stockOf(app, 'p-tea')).toBe(40);
    const kept = await readCart(app, ALICE);
    expect(kept.coupon).toBe('NEWYEAR25');
    expect(kept.lines).toMatchObject([{ productId: 'p-tea', quantity: 2 }]);
    expect((await readCart(app, BOB)).lines).toMatchObject([{ productId: 'p-pen', quantity: 3 }]);
  });

  // "Other coupons are unaffected."
  it('lets the other coupons work as before once NEWYEAR25 has expired', async () => {
    const { app } = appAt(FIRST_EXPIRED_INSTANT);
    await addItem(app, ALICE, 'p-tea', 2);
    await addItem(app, BOB, 'p-tea', 4);
    const welcome = await applyCoupon(app, ALICE, 'WELCOME10');
    expect(welcome.status).toBe(200);
    expect(welcome.body).toMatchObject({ discountPaise: 5000, totalPaise: 45000 });
    // 4 * 25000 = 100000, exactly the FLAT200 minimum
    const flat = await applyCoupon(app, BOB, 'FLAT200');
    expect(flat.status).toBe(200);
    expect(flat.body).toMatchObject({ discountPaise: 20000, totalPaise: 80000 });
    const order = await send<OrderBody>(app, 'POST', '/orders', BOB);
    expect(order.status).toBe(201);
    expect(order.body).toMatchObject({ discountPaise: 20000, totalPaise: 80000 });
    expect(await stockOf(app, 'p-tea')).toBe(36);
  });

  // "Other coupons are unaffected."
  it('lets another coupon replace an expired one and then check out', async () => {
    const app = await aliceWithExpiredCoupon();
    const replaced = await applyCoupon(app, ALICE, 'WELCOME10');
    expect(replaced.status).toBe(200);
    expect(replaced.body).toMatchObject({ coupon: 'WELCOME10', discountPaise: 5000, totalPaise: 45000 });
    const order = await send<OrderBody>(app, 'POST', '/orders', ALICE);
    expect(order.status).toBe(201);
    expect(order.body).toMatchObject({ discountPaise: 5000, totalPaise: 45000 });
  });
});
