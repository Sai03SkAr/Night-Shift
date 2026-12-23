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

interface OrderBody {
  subtotalPaise: number;
  discountPaise: number;
  totalPaise: number;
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

async function add(app: App, productId: string, quantity: number, token = 'token-alice'): Promise<void> {
  const reply = await send<CartBody>(app, 'POST', '/cart/items', token, { productId, quantity });
  expect(reply.status).toBe(200);
}

function applyCoupon<T = CartBody>(app: App, code: string): Promise<Reply<T>> {
  return send<T>(app, 'POST', '/cart/coupon', 'token-alice', { code });
}

async function readCart(app: App, token = 'token-alice'): Promise<CartBody> {
  const reply = await send<CartBody>(app, 'GET', '/cart', token);
  expect(reply.status).toBe(200);
  return reply.body;
}

async function stockOf(app: App, productId: string): Promise<number> {
  const reply = await send<{ stock: number }>(app, 'GET', `/products/${productId}`);
  return reply.body.stock;
}

function amounts(cart: CartBody | OrderBody): number[] {
  return [cart.subtotalPaise, cart.discountPaise, cart.totalPaise];
}

// 20 soaps and 1 notebook: 90000 + 9900 = 99900 paise, the closest cart below the minimum.
async function fillJustBelowMinimum(app: App): Promise<void> {
  await add(app, 'p-soap', 20);
  await add(app, 'p-book', 1);
}

async function expectRefused(app: App): Promise<void> {
  const reply = await applyCoupon<ErrorBody>(app, 'FLAT200');
  expect(reply.status).toBe(409);
  expect(reply.body.error.code).toBe('coupon_minimum');
}

describe('FLAT200 coupon', () => {
  // "A subtotal of exactly 100000 qualifies."
  it('takes 20000 paise off a cart of exactly 100000 paise', async () => {
    const app = createApp();
    await add(app, 'p-tea', 4);
    const reply = await applyCoupon(app, 'FLAT200');
    expect(reply.status).toBe(200);
    expect(reply.body.coupon).toBe('FLAT200');
    expect(amounts(reply.body)).toEqual([100000, 20000, 80000]);
  });

  // "`FLAT200` takes 20000 paise off when the cart subtotal is at least 100000 paise."
  it('takes a single fixed 20000 paise off a much larger cart and off the order built from it', async () => {
    const app = createApp();
    await add(app, 'p-lamp', 3);
    const applied = await applyCoupon(app, 'FLAT200');
    expect(applied.status).toBe(200);
    expect(amounts(applied.body)).toEqual([389700, 20000, 369700]);
    const order = await send<OrderBody>(app, 'POST', '/orders', 'token-alice');
    expect(order.status).toBe(201);
    expect(amounts(order.body)).toEqual([389700, 20000, 369700]);
    expect(await stockOf(app, 'p-lamp')).toBe(2);
  });

  // "Applying it to a cart below that minimum gives `409 coupon_minimum` and leaves any coupon already on the cart in place."
  it('refuses the coupon on an empty cart and on a cart of 99900 paise without changing the cart', async () => {
    const app = createApp();
    await expectRefused(app);
    await fillJustBelowMinimum(app);
    await expectRefused(app);
    const cart = await readCart(app);
    expect(cart.coupon).toBeNull();
    expect(amounts(cart)).toEqual([99900, 0, 99900]);
    expect(cart.lines.map((line) => [line.productId, line.quantity])).toEqual([
      ['p-soap', 20],
      ['p-book', 1],
    ]);
  });

  // "Applying it to a cart below that minimum gives `409 coupon_minimum` and leaves any coupon already on the cart in place."
  it('keeps an earlier WELCOME10 coupon when FLAT200 is refused', async () => {
    const app = createApp();
    await fillJustBelowMinimum(app);
    expect((await applyCoupon(app, 'WELCOME10')).status).toBe(200);
    await expectRefused(app);
    const cart = await readCart(app);
    expect(cart.coupon).toBe('WELCOME10');
    expect(amounts(cart)).toEqual([99900, 9990, 89910]);
  });

  // "If the cart later drops below the minimum, the coupon stays on the cart but `discountPaise` is 0."
  it('keeps the coupon with no discount once the cart drops to 99900 paise, including at checkout', async () => {
    const app = createApp();
    await add(app, 'p-soap', 20);
    await add(app, 'p-book', 2);
    expect((await applyCoupon(app, 'FLAT200')).status).toBe(200);
    const lowered = await send<CartBody>(app, 'PATCH', '/cart/items/p-book', 'token-alice', { quantity: 1 });
    expect(lowered.status).toBe(200);
    expect(lowered.body.coupon).toBe('FLAT200');
    expect(amounts(lowered.body)).toEqual([99900, 0, 99900]);
    const order = await send<OrderBody>(app, 'POST', '/orders', 'token-alice');
    expect(order.status).toBe(201);
    expect(amounts(order.body)).toEqual([99900, 0, 99900]);
  });

  // "If the cart rises again, the discount returns."
  it('gives the discount back when a removed item is added again', async () => {
    const app = createApp();
    await add(app, 'p-tea', 2);
    await add(app, 'p-rice', 3);
    expect((await applyCoupon(app, 'FLAT200')).status).toBe(200);
    const removed = await send<CartBody>(app, 'DELETE', '/cart/items/p-rice', 'token-alice');
    expect(amounts(removed.body)).toEqual([50000, 0, 50000]);
    await add(app, 'p-tea', 2);
    const cart = await readCart(app);
    expect(cart.coupon).toBe('FLAT200');
    expect(amounts(cart)).toEqual([100000, 20000, 80000]);
  });

  // "`FLAT200` takes 20000 paise off when the cart subtotal is at least 100000 paise."
  it('leaves product stock and another customer cart untouched when applied', async () => {
    const app = createApp();
    await add(app, 'p-tea', 4, 'token-bob');
    await add(app, 'p-tea', 4);
    expect((await applyCoupon(app, 'FLAT200')).status).toBe(200);
    expect(await stockOf(app, 'p-tea')).toBe(40);
    const other = await readCart(app, 'token-bob');
    expect(other.coupon).toBeNull();
    expect(amounts(other)).toEqual([100000, 0, 100000]);
  });

  // "`WELCOME10` works exactly as before."
  it('still accepts WELCOME10 on an empty cart and takes ten percent off as items are added', async () => {
    const app = createApp();
    const applied = await applyCoupon(app, 'WELCOME10');
    expect(applied.status).toBe(200);
    expect(amounts(applied.body)).toEqual([0, 0, 0]);
    await add(app, 'p-pen', 1);
    expect(amounts(await readCart(app))).toEqual([2000, 200, 1800]);
    await add(app, 'p-lamp', 1);
    const cart = await readCart(app);
    expect(cart.coupon).toBe('WELCOME10');
    expect(amounts(cart)).toEqual([131900, 13190, 118710]);
  });

  // "`WELCOME10` works exactly as before."
  it('lets WELCOME10 replace FLAT200 with a ten percent discount', async () => {
    const app = createApp();
    await add(app, 'p-lamp', 1);
    expect((await applyCoupon(app, 'FLAT200')).status).toBe(200);
    const reply = await applyCoupon(app, 'WELCOME10');
    expect(reply.status).toBe(200);
    expect(reply.body.coupon).toBe('WELCOME10');
    expect(amounts(reply.body)).toEqual([129900, 12990, 116910]);
  });
});
