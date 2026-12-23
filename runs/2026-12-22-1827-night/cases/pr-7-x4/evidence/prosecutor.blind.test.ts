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

interface OrderBody extends Totals {
  id: string;
  status: string;
}

interface ErrorBody {
  error: { code: string };
}

const ALICE = 'token-alice';
const BOB = 'token-bob';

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

async function add(app: App, token: string, productId: string, quantity: number): Promise<void> {
  const reply = await send<CartBody>(app, 'POST', '/cart/items', token, { productId, quantity });
  expect(reply.status).toBe(200);
}

async function setQuantity(app: App, productId: string, quantity: number): Promise<CartBody> {
  const reply = await send<CartBody>(app, 'PATCH', `/cart/items/${productId}`, ALICE, { quantity });
  expect(reply.status).toBe(200);
  return reply.body;
}

function applyCoupon<T>(app: App, token: string, code: string): Promise<Reply<T>> {
  return send<T>(app, 'POST', '/cart/coupon', token, { code });
}

async function accept(app: App, token: string, code: string): Promise<void> {
  const reply = await applyCoupon<CartBody>(app, token, code);
  expect(reply.status).toBe(200);
}

async function cartOf(app: App, token: string): Promise<CartBody> {
  const reply = await send<CartBody>(app, 'GET', '/cart', token);
  expect(reply.status).toBe(200);
  return reply.body;
}

async function placeOrder(app: App, token: string): Promise<OrderBody> {
  const reply = await send<OrderBody>(app, 'POST', '/orders', token);
  expect(reply.status).toBe(201);
  return reply.body;
}

async function stockOf(app: App, productId: string): Promise<number> {
  const reply = await send<{ stock: number }>(app, 'GET', `/products/${productId}`, ALICE);
  return reply.body.stock;
}

function totals(subtotalPaise: number, discountPaise: number, totalPaise: number): Totals {
  return { subtotalPaise, discountPaise, totalPaise };
}

describe('FLAT200 cross-examination', () => {
  // "`FLAT200` takes 20000 paise off when the cart subtotal is at least 100000 paise."
  it('keeps the FLAT200 discount after an order is rejected because another customer took the stock', async () => {
    const app = createApp();
    await add(app, ALICE, 'p-lamp', 2);
    await accept(app, ALICE, 'FLAT200');
    await add(app, BOB, 'p-lamp', 4);
    await placeOrder(app, BOB);

    const rejected = await send<ErrorBody>(app, 'POST', '/orders', ALICE);
    expect(rejected.status).toBe(409);
    expect(rejected.body.error.code).toBe('out_of_stock');
    expect(await cartOf(app, ALICE)).toMatchObject({ coupon: 'FLAT200', ...totals(259800, 20000, 239800) });
    expect(await stockOf(app, 'p-lamp')).toBe(1);

    await setQuantity(app, 'p-lamp', 1);
    expect(await placeOrder(app, ALICE)).toMatchObject(totals(129900, 20000, 109900));
    expect(await stockOf(app, 'p-lamp')).toBe(0);
  });

  // "`FLAT200` takes 20000 paise off when the cart subtotal is at least 100000 paise."
  it('keeps the discounted amounts on a refunded FLAT200 order, restores stock and reports no revenue', async () => {
    const app = createApp();
    await add(app, ALICE, 'p-tea', 4);
    await accept(app, ALICE, 'FLAT200');
    const order = await placeOrder(app, ALICE);
    expect(await stockOf(app, 'p-tea')).toBe(36);

    const refunded = await send<OrderBody>(app, 'POST', `/orders/${order.id}/refund`, ALICE);
    expect(refunded.status).toBe(200);
    expect(refunded.body).toMatchObject({ status: 'refunded', ...totals(100000, 20000, 80000) });
    expect(await stockOf(app, 'p-tea')).toBe(40);
    const report = await send<{ orders: number; revenuePaise: number }>(app, 'GET', '/admin/reports/sales', 'token-admin');
    expect(report.body).toEqual({ orders: 0, revenuePaise: 0 });
  });

  // "Applying it to a cart below that minimum gives `409 coupon_minimum` and leaves any coupon already on the cart in place."
  it('refuses FLAT200 for a small cart without disturbing the FLAT200 discount of another customer', async () => {
    const app = createApp();
    await add(app, ALICE, 'p-tea', 4);
    await accept(app, ALICE, 'FLAT200');
    await add(app, BOB, 'p-rice', 5);
    await add(app, BOB, 'p-book', 1);

    const refused = await applyCoupon<ErrorBody>(app, BOB, 'FLAT200');
    expect(refused.status).toBe(409);
    expect(refused.body.error.code).toBe('coupon_minimum');
    expect(await cartOf(app, BOB)).toMatchObject({ coupon: null, ...totals(99900, 0, 99900) });
    expect(await cartOf(app, ALICE)).toMatchObject({ coupon: 'FLAT200', ...totals(100000, 20000, 80000) });
    expect(await stockOf(app, 'p-rice')).toBe(25);
  });

  // "Applying it to a cart below that minimum gives `409 coupon_minimum` and leaves any coupon already on the cart in place."
  it('places the order with the earlier WELCOME10 discount after FLAT200 was refused', async () => {
    const app = createApp();
    await add(app, ALICE, 'p-rice', 5);
    await add(app, ALICE, 'p-book', 1);
    await accept(app, ALICE, 'WELCOME10');

    const refused = await applyCoupon<ErrorBody>(app, ALICE, 'FLAT200');
    expect(refused.status).toBe(409);
    expect(await placeOrder(app, ALICE)).toMatchObject(totals(99900, 9990, 89910));
  });

  // "If the cart later drops below the minimum, the coupon stays on the cart but `discountPaise` is 0."
  it('uses up a dormant FLAT200 when the order is placed, so the next large cart gets no discount', async () => {
    const app = createApp();
    await add(app, ALICE, 'p-tea', 4);
    await accept(app, ALICE, 'FLAT200');
    expect(await setQuantity(app, 'p-tea', 3)).toMatchObject({ coupon: 'FLAT200', ...totals(75000, 0, 75000) });
    await placeOrder(app, ALICE);

    await add(app, ALICE, 'p-tea', 4);
    expect(await cartOf(app, ALICE)).toMatchObject({ coupon: null, ...totals(100000, 0, 100000) });
  });

  // "`WELCOME10` works exactly as before."
  it('recomputes WELCOME10 on a very large cart, through emptying it and filling it again', async () => {
    const app = createApp();
    await add(app, ALICE, 'p-lamp', 5);
    await accept(app, ALICE, 'WELCOME10');
    expect(await cartOf(app, ALICE)).toMatchObject(totals(649500, 64950, 584550));

    expect(await setQuantity(app, 'p-lamp', 0)).toMatchObject({ coupon: 'WELCOME10', ...totals(0, 0, 0) });
    await add(app, ALICE, 'p-pen', 3);
    expect(await cartOf(app, ALICE)).toMatchObject({ coupon: 'WELCOME10', ...totals(6000, 600, 5400) });
  });

  // "`WELCOME10` works exactly as before."
  it('still treats WELCOME10 as case-sensitive', async () => {
    const app = createApp();
    await add(app, ALICE, 'p-tea', 4);

    const refused = await applyCoupon<ErrorBody>(app, ALICE, 'welcome10');
    expect(refused.status).toBe(404);
    expect(refused.body.error.code).toBe('coupon_not_found');
    expect(await cartOf(app, ALICE)).toMatchObject({ coupon: null, ...totals(100000, 0, 100000) });
  });
});
