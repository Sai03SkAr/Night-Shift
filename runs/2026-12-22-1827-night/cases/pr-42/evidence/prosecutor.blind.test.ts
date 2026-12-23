import { describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.ts';

type App = ReturnType<typeof createApp>;

interface Reply<T> {
  status: number;
  body: T;
}

interface CartBody {
  lines: { productId: string; quantity: number; linePaise: number }[];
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
const BEFORE_EXPIRY = '2027-01-05T12:00:00.000Z';
const LAST_VALID_INSTANT = '2027-01-05T23:59:59.999Z';
const FIRST_EXPIRED_INSTANT = '2027-01-06T00:00:00.000Z';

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

function shopAt(start: string) {
  let current = start;
  const app = createApp({ now: () => new Date(current) });
  const moveTo = (instant: string): void => {
    current = instant;
  };
  return { app, moveTo };
}

async function addItem(app: App, productId: string, quantity: number, token = ALICE): Promise<void> {
  const reply = await send<CartBody>(app, 'POST', '/cart/items', token, { productId, quantity });
  expect(reply.status).toBe(200);
}

function applyCoupon<T = CartBody>(app: App, code: string): Promise<Reply<T>> {
  return send<T>(app, 'POST', '/cart/coupon', ALICE, { code });
}

async function readCart(app: App, token = ALICE): Promise<CartBody> {
  const reply = await send<CartBody>(app, 'GET', '/cart', token);
  expect(reply.status).toBe(200);
  return reply.body;
}

async function stockOf(app: App, productId: string): Promise<number> {
  const reply = await send<{ stock: number }>(app, 'GET', `/products/${productId}`);
  expect(reply.status).toBe(200);
  return reply.body.stock;
}

/** Alice holds two Assam Tea (subtotal 50000) with the given coupon applied. */
async function teaCartWith(app: App, code: string): Promise<void> {
  await addItem(app, 'p-tea', 2);
  const applied = await applyCoupon(app, code);
  expect(applied.status).toBe(200);
}

async function setPrice(app: App, productId: string, pricePaise: number): Promise<void> {
  const reply = await send(app, 'PATCH', `/admin/products/${productId}/price`, 'token-admin', { pricePaise });
  expect(reply.status).toBe(200);
}

describe('NEWYEAR25 expiring coupon', () => {
  // "`NEWYEAR25` takes 25% off the subtotal, rounded down to a whole paise."
  it('takes a quarter off the whole subtotal and rounds the discount down', async () => {
    const { app } = shopAt(BEFORE_EXPIRY);
    await setPrice(app, 'p-pen', 9999);
    await setPrice(app, 'p-soap', 9999);
    await addItem(app, 'p-pen', 1);
    await addItem(app, 'p-soap', 1);
    const applied = await applyCoupon(app, 'NEWYEAR25');
    expect(applied.status).toBe(200);
    // 19998 * 25 / 100 = 4999.5, rounded down to 4999
    expect(applied.body).toMatchObject({ coupon: 'NEWYEAR25', subtotalPaise: 19998, discountPaise: 4999, totalPaise: 14999 });
  });

  // "It works up to and including `2027-01-05T23:59:59.999Z`."
  it('can be applied and checked out at the very last valid millisecond', async () => {
    const { app } = shopAt(LAST_VALID_INSTANT);
    await teaCartWith(app, 'NEWYEAR25');
    expect(await readCart(app)).toMatchObject({ coupon: 'NEWYEAR25', discountPaise: 12500, totalPaise: 37500 });
    const order = await send<CartBody>(app, 'POST', '/orders', ALICE);
    expect(order.status).toBe(201);
    expect(order.body).toMatchObject({ subtotalPaise: 50000, discountPaise: 12500, totalPaise: 37500 });
  });

  // "Applying it later gives `409 coupon_expired` and leaves any coupon already on the cart in place."
  it('refuses a late application and keeps the earlier coupon on the cart', async () => {
    const { app } = shopAt(FIRST_EXPIRED_INSTANT);
    await teaCartWith(app, 'WELCOME10');
    const late = await applyCoupon<ErrorBody>(app, 'NEWYEAR25');
    expect(late.status).toBe(409);
    expect(late.body.error.code).toBe('coupon_expired');
    expect(await readCart(app)).toMatchObject({ coupon: 'WELCOME10', discountPaise: 5000, totalPaise: 45000 });
  });

  // "Applying it later gives `409 coupon_expired` and leaves any coupon already on the cart in place."
  it('refuses to re-apply itself after expiry and leaves it on the cart', async () => {
    const { app, moveTo } = shopAt(BEFORE_EXPIRY);
    await teaCartWith(app, 'NEWYEAR25');
    moveTo(FIRST_EXPIRED_INSTANT);
    const late = await applyCoupon<ErrorBody>(app, 'NEWYEAR25');
    expect(late.status).toBe(409);
    expect(late.body.error.code).toBe('coupon_expired');
    expect((await readCart(app)).coupon).toBe('NEWYEAR25');
  });

  // "If it expires while on a cart, `GET /cart` still shows the coupon but `discountPaise` is 0."
  it('stays listed on the cart with no discount once it has expired', async () => {
    const { app, moveTo } = shopAt(BEFORE_EXPIRY);
    await teaCartWith(app, 'NEWYEAR25');
    moveTo(FIRST_EXPIRED_INSTANT);
    expect(await readCart(app)).toMatchObject({
      coupon: 'NEWYEAR25',
      subtotalPaise: 50000,
      discountPaise: 0,
      totalPaise: 50000,
    });
  });

  // "`POST /orders` with an expired coupon on the cart gives `409 coupon_expired`; no order is created, stock is unchanged and the cart is kept."
  it('rejects checkout with the expired coupon without creating an order or touching stock and carts', async () => {
    const { app, moveTo } = shopAt(BEFORE_EXPIRY);
    await teaCartWith(app, 'NEWYEAR25');
    await addItem(app, 'p-pen', 3, BOB);
    moveTo(FIRST_EXPIRED_INSTANT);

    const order = await send<ErrorBody>(app, 'POST', '/orders', ALICE);
    expect(order.status).toBe(409);
    expect(order.body.error.code).toBe('coupon_expired');

    const orders = await send<{ total: number }>(app, 'GET', '/orders', ALICE);
    expect(orders.body.total).toBe(0);
    expect(await stockOf(app, 'p-tea')).toBe(40);
    const kept = await readCart(app);
    expect(kept.coupon).toBe('NEWYEAR25');
    expect(kept.lines).toMatchObject([{ productId: 'p-tea', quantity: 2, linePaise: 50000 }]);
    expect((await readCart(app, BOB)).lines).toMatchObject([{ productId: 'p-pen', quantity: 3, linePaise: 6000 }]);
  });

  // "Other coupons are unaffected."
  it('lets WELCOME10 replace the expired coupon and check out with ten percent off', async () => {
    const { app, moveTo } = shopAt(BEFORE_EXPIRY);
    await teaCartWith(app, 'NEWYEAR25');
    moveTo(FIRST_EXPIRED_INSTANT);
    const replaced = await applyCoupon(app, 'WELCOME10');
    expect(replaced.status).toBe(200);
    const order = await send<CartBody>(app, 'POST', '/orders', ALICE);
    expect(order.status).toBe(201);
    expect(order.body).toMatchObject({ subtotalPaise: 50000, discountPaise: 5000, totalPaise: 45000 });
    expect(await stockOf(app, 'p-tea')).toBe(38);
  });

  // "Other coupons are unaffected."
  it('still honours FLAT200 after the new year coupon has expired', async () => {
    const { app } = shopAt(FIRST_EXPIRED_INSTANT);
    await addItem(app, 'p-lamp', 1);
    const applied = await applyCoupon(app, 'FLAT200');
    expect(applied.status).toBe(200);
    const order = await send<CartBody>(app, 'POST', '/orders', ALICE);
    expect(order.status).toBe(201);
    expect(order.body).toMatchObject({ subtotalPaise: 129900, discountPaise: 20000, totalPaise: 109900 });
  });
});
