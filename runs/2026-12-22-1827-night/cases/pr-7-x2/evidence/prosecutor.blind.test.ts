import { describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.ts';

type App = ReturnType<typeof createApp>;

interface Reply<T> {
  status: number;
  body: T;
}

interface Totals {
  coupon: string | null;
  subtotalPaise: number;
  discountPaise: number;
  totalPaise: number;
}

interface CartBody extends Totals {
  lines: { productId: string; quantity: number }[];
}

interface ErrorBody {
  error: { code: string };
}

const ALICE = 'token-alice';
const BOB = 'token-bob';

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

async function setQuantity(app: App, token: string, productId: string, quantity: number): Promise<void> {
  const reply = await send<CartBody>(app, 'PATCH', `/cart/items/${productId}`, token, { quantity });
  expect(reply.status).toBe(200);
}

async function removeItem(app: App, token: string, productId: string): Promise<void> {
  const reply = await send<CartBody>(app, 'DELETE', `/cart/items/${productId}`, token);
  expect(reply.status).toBe(200);
}

async function applyCoupon(app: App, token: string, code: string): Promise<void> {
  const reply = await send<CartBody>(app, 'POST', '/cart/coupon', token, { code });
  expect(reply.status).toBe(200);
}

async function readTotals(app: App, token: string): Promise<Totals> {
  const reply = await send<CartBody>(app, 'GET', '/cart', token);
  expect(reply.status).toBe(200);
  const { coupon, subtotalPaise, discountPaise, totalPaise } = reply.body;
  return { coupon, subtotalPaise, discountPaise, totalPaise };
}

function totals(coupon: string, subtotalPaise: number, discountPaise: number, totalPaise: number): Totals {
  return { coupon, subtotalPaise, discountPaise, totalPaise };
}

async function removeRiceBelowMinimum(app: App): Promise<void> {
  await addItem(app, ALICE, 'p-tea', 2);
  await addItem(app, ALICE, 'p-rice', 3);
  await applyCoupon(app, ALICE, 'FLAT200');
  await removeItem(app, ALICE, 'p-rice');
}

describe('FLAT200 cross-examination', () => {
  // "A subtotal of exactly 100000 qualifies."
  it('accepts FLAT200 when two different products add up to exactly 100000 paise', async () => {
    const app = createApp();
    await addItem(app, ALICE, 'p-rice', 5);
    await addItem(app, ALICE, 'p-pen', 5);
    await applyCoupon(app, ALICE, 'FLAT200');
    expect(await readTotals(app, ALICE)).toEqual(totals('FLAT200', 100000, 20000, 80000));
  });

  // "`FLAT200` takes 20000 paise off when the cart subtotal is at least 100000 paise."
  it('keeps the full FLAT200 discount when the cart is lowered to exactly the minimum', async () => {
    const app = createApp();
    await addItem(app, ALICE, 'p-tea', 5);
    await applyCoupon(app, ALICE, 'FLAT200');
    await setQuantity(app, ALICE, 'p-tea', 4);
    expect(await readTotals(app, ALICE)).toEqual(totals('FLAT200', 100000, 20000, 80000));
  });

  // "If the cart later drops below the minimum, the coupon stays on the cart but `discountPaise` is 0."
  it('drops the FLAT200 discount but not the coupon when removing a product takes the cart below the minimum', async () => {
    const app = createApp();
    await removeRiceBelowMinimum(app);
    expect(await readTotals(app, ALICE)).toEqual(totals('FLAT200', 50000, 0, 50000));
  });

  // "If the cart later drops below the minimum, the coupon stays on the cart but `discountPaise` is 0."
  it('leaves the FLAT200 discount of one customer alone when another customer falls below the minimum', async () => {
    const app = createApp();
    await addItem(app, ALICE, 'p-tea', 4);
    await applyCoupon(app, ALICE, 'FLAT200');
    await addItem(app, BOB, 'p-tea', 4);
    await applyCoupon(app, BOB, 'FLAT200');
    await setQuantity(app, ALICE, 'p-tea', 3);
    expect(await readTotals(app, ALICE)).toEqual(totals('FLAT200', 75000, 0, 75000));
    expect(await readTotals(app, BOB)).toEqual(totals('FLAT200', 100000, 20000, 80000));
  });

  // "If the cart rises again, the discount returns."
  it('brings the FLAT200 discount back when a different product replaces the removed one', async () => {
    const app = createApp();
    await removeRiceBelowMinimum(app);
    await addItem(app, ALICE, 'p-lamp', 1);
    expect(await readTotals(app, ALICE)).toEqual(totals('FLAT200', 179900, 20000, 159900));
  });

  // "Applying it to a cart below that minimum gives `409 coupon_minimum` and leaves any coupon already on the cart in place."
  it('keeps WELCOME10 in force after a refused FLAT200 even once the cart passes the minimum', async () => {
    const app = createApp();
    await addItem(app, ALICE, 'p-tea', 1);
    await applyCoupon(app, ALICE, 'WELCOME10');
    const refused = await send<ErrorBody>(app, 'POST', '/cart/coupon', ALICE, { code: 'FLAT200' });
    expect(refused.status).toBe(409);
    expect(refused.body.error.code).toBe('coupon_minimum');
    await addItem(app, ALICE, 'p-tea', 4);
    expect(await readTotals(app, ALICE)).toEqual(totals('WELCOME10', 125000, 12500, 112500));
  });

  // "`WELCOME10` works exactly as before."
  it('keeps taking ten percent with WELCOME10 when a large cart shrinks below 100000 paise', async () => {
    const app = createApp();
    await addItem(app, ALICE, 'p-tea', 5);
    await applyCoupon(app, ALICE, 'WELCOME10');
    await setQuantity(app, ALICE, 'p-tea', 3);
    expect(await readTotals(app, ALICE)).toEqual(totals('WELCOME10', 75000, 7500, 67500));
  });

  // "`WELCOME10` works exactly as before."
  it('places a small WELCOME10 order at ten percent off and empties the cart', async () => {
    const app = createApp();
    await addItem(app, ALICE, 'p-book', 3);
    await applyCoupon(app, ALICE, 'WELCOME10');
    const order = await send<Omit<Totals, 'coupon'>>(app, 'POST', '/orders', ALICE);
    expect(order.status).toBe(201);
    expect(order.body).toMatchObject({ subtotalPaise: 29700, discountPaise: 2970, totalPaise: 26730 });
    const product = await send<{ stock: number }>(app, 'GET', '/products/p-book');
    expect(product.body.stock).toBe(57);
    const cart = await send<CartBody>(app, 'GET', '/cart', ALICE);
    expect(cart.body).toMatchObject({ lines: [], coupon: null, totalPaise: 0 });
  });
});
