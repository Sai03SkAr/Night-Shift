import { describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.ts';

type App = ReturnType<typeof createApp>;

interface Reply<T> {
  status: number;
  body: T;
}

interface CartBody {
  lines: { productId: string; quantity: number }[];
  subtotalPaise: number;
  discountPaise: number;
  totalPaise: number;
  coupon: string | null;
}

interface OrderBody {
  status: string;
  subtotalPaise: number;
  discountPaise: number;
  totalPaise: number;
}

interface ProductsBody {
  products: { id: string; stock: number }[];
}

interface ErrorBody {
  error: { code: string };
}

type Totals = Omit<CartBody, 'lines'>;

const ALICE = 'token-alice';
const BOB = 'token-bob';
const FLAT = 'FLAT200';
const WELCOME = 'WELCOME10';
const TEA = 'p-tea';
const RICE = 'p-rice';
const LAMP = 'p-lamp';
const BOOK = 'p-book';

function freshApp(): App {
  return createApp({ now: () => new Date('2026-03-04T05:06:07.000Z') });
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

async function addItem(app: App, productId: string, quantity: number, token = ALICE): Promise<void> {
  const reply = await send<CartBody>(app, 'POST', '/cart/items', token, { productId, quantity });
  expect(reply.status).toBe(200);
}

async function setQuantity(app: App, productId: string, quantity: number): Promise<CartBody> {
  const reply = await send<CartBody>(app, 'PATCH', `/cart/items/${productId}`, ALICE, { quantity });
  expect(reply.status).toBe(200);
  return reply.body;
}

async function applyCoupon(app: App, code: string): Promise<CartBody> {
  const reply = await send<CartBody>(app, 'POST', '/cart/coupon', ALICE, { code });
  expect(reply.status).toBe(200);
  return reply.body;
}

async function expectBelowMinimum(app: App): Promise<void> {
  const reply = await send<ErrorBody>(app, 'POST', '/cart/coupon', ALICE, { code: FLAT });
  expect(reply.status).toBe(409);
  expect(reply.body.error.code).toBe('coupon_minimum');
}

async function readCart(app: App, token = ALICE): Promise<CartBody> {
  const reply = await send<CartBody>(app, 'GET', '/cart', token);
  expect(reply.status).toBe(200);
  return reply.body;
}

async function stockOf(app: App, productId: string): Promise<number | undefined> {
  const reply = await send<ProductsBody>(app, 'GET', '/products', ALICE);
  return reply.body.products.find((product) => product.id === productId)?.stock;
}

async function placeOrder(app: App): Promise<OrderBody> {
  const reply = await send<OrderBody>(app, 'POST', '/orders', ALICE);
  expect(reply.status).toBe(201);
  return reply.body;
}

function expectTotals(cart: CartBody, totals: Totals): void {
  expect(cart).toMatchObject(totals);
}

// Five bags of rice and one notebook: 5 * 18000 + 9900 = 99900 paise.
async function fillJustBelowMinimum(app: App): Promise<void> {
  await addItem(app, RICE, 5);
  await addItem(app, BOOK, 1);
}

describe('FLAT200 coupon', () => {
  // "`FLAT200` takes 20000 paise off when the cart subtotal is at least 100000 paise."
  it('takes a fixed 20000 paise off a large cart without touching stock or another cart', async () => {
    const app = freshApp();
    await addItem(app, LAMP, 2);
    await addItem(app, LAMP, 1, BOB);

    const cart = await applyCoupon(app, FLAT);

    expectTotals(cart, { subtotalPaise: 259800, discountPaise: 20000, totalPaise: 239800, coupon: FLAT });
    expect(await stockOf(app, LAMP)).toBe(5);
    expectTotals(await readCart(app, BOB), { subtotalPaise: 129900, discountPaise: 0, totalPaise: 129900, coupon: null });
  });

  // "A subtotal of exactly 100000 qualifies."
  it('accepts FLAT200 on a subtotal of exactly 100000 paise', async () => {
    const app = freshApp();
    await addItem(app, TEA, 4);

    const cart = await applyCoupon(app, FLAT);

    expectTotals(cart, { subtotalPaise: 100000, discountPaise: 20000, totalPaise: 80000, coupon: FLAT });
  });

  // "`FLAT200` takes 20000 paise off when the cart subtotal is at least 100000 paise."
  it('carries the 20000 paise discount into the placed order', async () => {
    const app = freshApp();
    await addItem(app, LAMP, 1);
    await applyCoupon(app, FLAT);

    const order = await placeOrder(app);

    expect(order).toMatchObject({ status: 'placed', subtotalPaise: 129900, discountPaise: 20000, totalPaise: 109900 });
    expect(await stockOf(app, LAMP)).toBe(4);
  });

  // "Applying it to a cart below that minimum gives `409 coupon_minimum` and leaves any coupon already on the cart in place."
  it('refuses FLAT200 on an empty cart and on a cart of 99900 paise without changing the cart', async () => {
    const app = freshApp();
    await expectBelowMinimum(app);
    await fillJustBelowMinimum(app);

    await expectBelowMinimum(app);

    const cart = await readCart(app);
    expectTotals(cart, { subtotalPaise: 99900, discountPaise: 0, totalPaise: 99900, coupon: null });
    expect(cart.lines).toMatchObject([
      { productId: RICE, quantity: 5 },
      { productId: BOOK, quantity: 1 },
    ]);
  });

  // "Applying it to a cart below that minimum gives `409 coupon_minimum` and leaves any coupon already on the cart in place."
  it('keeps WELCOME10 and its discount when FLAT200 is refused', async () => {
    const app = freshApp();
    await fillJustBelowMinimum(app);
    await applyCoupon(app, WELCOME);

    await expectBelowMinimum(app);

    expectTotals(await readCart(app), { subtotalPaise: 99900, discountPaise: 9990, totalPaise: 89910, coupon: WELCOME });
  });

  // "If the cart later drops below the minimum, the coupon stays on the cart but `discountPaise` is 0."
  it('keeps FLAT200 on the cart with no discount once the subtotal falls to 99900 paise', async () => {
    const app = freshApp();
    await addItem(app, RICE, 5);
    await addItem(app, BOOK, 2);
    await applyCoupon(app, FLAT);

    const cart = await setQuantity(app, BOOK, 1);

    expectTotals(cart, { subtotalPaise: 99900, discountPaise: 0, totalPaise: 99900, coupon: FLAT });
  });

  // "If the cart later drops below the minimum, the coupon stays on the cart but `discountPaise` is 0."
  it('charges the full price when ordering a cart that fell below the FLAT200 minimum', async () => {
    const app = freshApp();
    await addItem(app, TEA, 4);
    await applyCoupon(app, FLAT);
    await setQuantity(app, TEA, 3);

    const order = await placeOrder(app);

    expect(order).toMatchObject({ subtotalPaise: 75000, discountPaise: 0, totalPaise: 75000 });
  });

  // "If the cart rises again, the discount returns."
  it('restores the FLAT200 discount when the subtotal climbs back to the minimum', async () => {
    const app = freshApp();
    await addItem(app, TEA, 4);
    await applyCoupon(app, FLAT);
    await setQuantity(app, TEA, 3);

    await addItem(app, TEA, 1);

    expectTotals(await readCart(app), { subtotalPaise: 100000, discountPaise: 20000, totalPaise: 80000, coupon: FLAT });
  });

  // "`WELCOME10` works exactly as before."
  it('still lets WELCOME10 be applied to an empty cart and discount a small one by ten percent', async () => {
    const app = freshApp();
    const empty = await applyCoupon(app, WELCOME);
    expectTotals(empty, { subtotalPaise: 0, discountPaise: 0, totalPaise: 0, coupon: WELCOME });

    await addItem(app, 'p-pen', 1);

    expectTotals(await readCart(app), { subtotalPaise: 2000, discountPaise: 200, totalPaise: 1800, coupon: WELCOME });
  });

  // "`WELCOME10` works exactly as before."
  it('lets WELCOME10 replace FLAT200 and take ten percent of a large cart', async () => {
    const app = freshApp();
    await addItem(app, LAMP, 1);
    await applyCoupon(app, FLAT);

    const cart = await applyCoupon(app, WELCOME);

    expectTotals(cart, { subtotalPaise: 129900, discountPaise: 12990, totalPaise: 116910, coupon: WELCOME });
  });
});
