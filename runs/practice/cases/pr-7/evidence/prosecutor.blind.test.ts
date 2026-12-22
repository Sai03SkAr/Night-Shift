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
  lines: { productId: string; quantity: number }[];
  coupon: string | null;
}

interface ErrorBody {
  error: { code: string };
}

type Items = [productId: string, quantity: number][];

const ALICE = 'token-alice';
const BOB = 'token-bob';

// 5 x 18000 + 1 x 9900 = 99900, the closest seed-price cart under the minimum.
const JUST_BELOW: Items = [['p-rice', 5], ['p-book', 1]];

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

async function addItems(app: App, items: Items, token = ALICE): Promise<void> {
  for (const [productId, quantity] of items) {
    const reply = await send<CartBody>(app, 'POST', '/cart/items', token, { productId, quantity });
    expect(reply.status).toBe(200);
  }
}

function applyCoupon<T = CartBody>(app: App, code: string, token = ALICE): Promise<Reply<T>> {
  return send<T>(app, 'POST', '/cart/coupon', token, { code });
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

function expectMoney(actual: Totals, subtotalPaise: number, discountPaise: number, totalPaise: number): void {
  expect(actual.subtotalPaise).toBe(subtotalPaise);
  expect(actual.discountPaise).toBe(discountPaise);
  expect(actual.totalPaise).toBe(totalPaise);
}

async function expectMinimumRefusal(app: App, token = ALICE): Promise<void> {
  const reply = await applyCoupon<ErrorBody>(app, 'FLAT200', token);
  expect(reply.status).toBe(409);
  expect(reply.body.error.code).toBe('coupon_minimum');
}

describe('FLAT200 coupon', () => {
  // "`FLAT200` takes 20000 paise off when the cart subtotal is at least 100000 paise."
  it('takes a fixed 20000 paise off a cart well above the minimum', async () => {
    const app = createApp();
    await addItems(app, [['p-lamp', 2]]);
    const applied = await applyCoupon(app, 'FLAT200');
    expect(applied.status).toBe(200);
    expect(applied.body.coupon).toBe('FLAT200');
    expectMoney(applied.body, 259800, 20000, 239800);
  });

  // "A subtotal of exactly 100000 qualifies."
  it('discounts a cart of exactly 100000 paise and carries that discount into the order', async () => {
    const app = createApp();
    await addItems(app, [['p-tea', 4]]);
    const applied = await applyCoupon(app, 'FLAT200');
    expect(applied.status).toBe(200);
    expect(applied.body.coupon).toBe('FLAT200');
    expectMoney(applied.body, 100000, 20000, 80000);
    const order = await send<Totals>(app, 'POST', '/orders', ALICE);
    expect(order.status).toBe(201);
    expectMoney(order.body, 100000, 20000, 80000);
  });

  // "Applying it to a cart below that minimum gives `409 coupon_minimum` and leaves any coupon already on the cart in place."
  it('refuses a cart of 99900 paise and leaves the cart and stock untouched', async () => {
    const app = createApp();
    await addItems(app, JUST_BELOW);
    const before = await readCart(app);
    await expectMinimumRefusal(app);
    const after = await readCart(app);
    expect(after).toEqual(before);
    expect(after.coupon).toBeNull();
    expectMoney(after, 99900, 0, 99900);
    expect(await stockOf(app, 'p-rice')).toBe(25);
    expect(await stockOf(app, 'p-book')).toBe(60);
  });

  // "Applying it to a cart below that minimum gives `409 coupon_minimum` and leaves any coupon already on the cart in place."
  it('keeps an earlier WELCOME10 when FLAT200 is refused', async () => {
    const app = createApp();
    await addItems(app, JUST_BELOW);
    expect((await applyCoupon(app, 'WELCOME10')).status).toBe(200);
    await expectMinimumRefusal(app);
    const cart = await readCart(app);
    expect(cart.coupon).toBe('WELCOME10');
    expectMoney(cart, 99900, 9990, 89910);
  });

  // "Applying it to a cart below that minimum gives `409 coupon_minimum` and leaves any coupon already on the cart in place."
  it('judges the minimum on the caller cart only, not on another customer cart', async () => {
    const app = createApp();
    await addItems(app, [['p-tea', 4]]);
    expect((await applyCoupon(app, 'FLAT200')).status).toBe(200);
    await addItems(app, JUST_BELOW, BOB);
    await expectMinimumRefusal(app, BOB);
    const bob = await readCart(app, BOB);
    expect(bob.coupon).toBeNull();
    expectMoney(bob, 99900, 0, 99900);
    const alice = await readCart(app);
    expect(alice.coupon).toBe('FLAT200');
    expectMoney(alice, 100000, 20000, 80000);
  });

  // "Applying it to a cart below that minimum gives `409 coupon_minimum` and leaves any coupon already on the cart in place."
  it('refuses FLAT200 on an empty cart', async () => {
    const app = createApp();
    await expectMinimumRefusal(app);
    const cart = await readCart(app);
    expect(cart.coupon).toBeNull();
    expectMoney(cart, 0, 0, 0);
  });

  // "If the cart later drops below the minimum, the coupon stays on the cart but `discountPaise` is 0."
  it('keeps the coupon but gives no discount once removing a line drops the cart to 99900', async () => {
    const app = createApp();
    await addItems(app, [...JUST_BELOW, ['p-pen', 1]]);
    const applied = await applyCoupon(app, 'FLAT200');
    expect(applied.status).toBe(200);
    expectMoney(applied.body, 101900, 20000, 81900);
    const removed = await send<CartBody>(app, 'DELETE', '/cart/items/p-pen', ALICE);
    expect(removed.status).toBe(200);
    expect(removed.body.coupon).toBe('FLAT200');
    expectMoney(removed.body, 99900, 0, 99900);
    const order = await send<Totals>(app, 'POST', '/orders', ALICE);
    expect(order.status).toBe(201);
    expectMoney(order.body, 99900, 0, 99900);
  });

  // "If the cart rises again, the discount returns."
  it('restores the discount when the cart climbs back to exactly 100000', async () => {
    const app = createApp();
    await addItems(app, [['p-tea', 4]]);
    expect((await applyCoupon(app, 'FLAT200')).status).toBe(200);
    const lowered = await send<CartBody>(app, 'PATCH', '/cart/items/p-tea', ALICE, { quantity: 3 });
    expect(lowered.status).toBe(200);
    expectMoney(lowered.body, 75000, 0, 75000);
    await addItems(app, [['p-tea', 1]]);
    const cart = await readCart(app);
    expect(cart.coupon).toBe('FLAT200');
    expectMoney(cart, 100000, 20000, 80000);
  });

  // "`WELCOME10` works exactly as before."
  it('still accepts WELCOME10 on an empty cart and discounts a small cart by ten percent', async () => {
    const app = createApp();
    const applied = await applyCoupon(app, 'WELCOME10');
    expect(applied.status).toBe(200);
    expect(applied.body.coupon).toBe('WELCOME10');
    expectMoney(applied.body, 0, 0, 0);
    await addItems(app, [['p-pen', 1]]);
    const cart = await readCart(app);
    expect(cart.coupon).toBe('WELCOME10');
    expectMoney(cart, 2000, 200, 1800);
  });

  // "`WELCOME10` works exactly as before."
  it('lets WELCOME10 replace FLAT200 and discount a large cart by ten percent', async () => {
    const app = createApp();
    await addItems(app, [['p-lamp', 1]]);
    expect((await applyCoupon(app, 'FLAT200')).status).toBe(200);
    const replaced = await applyCoupon(app, 'WELCOME10');
    expect(replaced.status).toBe(200);
    expect(replaced.body.coupon).toBe('WELCOME10');
    expectMoney(replaced.body, 129900, 12990, 116910);
  });
});
