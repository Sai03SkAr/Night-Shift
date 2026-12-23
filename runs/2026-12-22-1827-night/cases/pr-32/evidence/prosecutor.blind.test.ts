import { describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.ts';

type App = ReturnType<typeof createApp>;

interface Reply<T> {
  status: number;
  body: T;
}

interface CartBody {
  lines: { productId: string; name: string; quantity: number; unitPaise: number; linePaise: number }[];
  subtotalPaise: number;
  discountPaise: number;
  totalPaise: number;
  coupon: string | null;
}

interface ProductsBody {
  products: { id: string; stock: number }[];
}

interface ErrorBody {
  error: { code: string };
}

const ALICE = 'token-alice';
const BOB = 'token-bob';
const ADMIN = 'token-admin';

const EMPTY_CART: CartBody = { lines: [], subtotalPaise: 0, discountPaise: 0, totalPaise: 0, coupon: null };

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

async function applyCoupon(app: App, token: string, code: string): Promise<CartBody> {
  const reply = await send<CartBody>(app, 'POST', '/cart/coupon', token, { code });
  expect(reply.status).toBe(200);
  return reply.body;
}

async function readCart(app: App, token: string): Promise<CartBody> {
  const reply = await send<CartBody>(app, 'GET', '/cart', token);
  expect(reply.status).toBe(200);
  return reply.body;
}

async function emptyCart(app: App, token: string): Promise<Reply<CartBody>> {
  return send<CartBody>(app, 'DELETE', '/cart', token);
}

async function expectEmptied(app: App, token: string): Promise<void> {
  const reply = await emptyCart(app, token);
  expect(reply.status).toBe(200);
  expect(reply.body).toEqual(EMPTY_CART);
  expect(await readCart(app, token)).toEqual(EMPTY_CART);
}

async function readStocks(app: App): Promise<number[]> {
  const reply = await send<ProductsBody>(app, 'GET', '/products');
  expect(reply.status).toBe(200);
  return reply.body.products.map((product) => product.stock);
}

describe('emptying the cart in one call', () => {
  // "`DELETE /cart` removes every line and the coupon, and returns `200` with the empty cart (`lines` empty, all amounts 0, `coupon` null)."
  it('removes several lines and the percentage coupon and returns the empty cart', async () => {
    const app = createApp();
    await addItem(app, ALICE, 'p-tea', 2);
    await addItem(app, ALICE, 'p-pen', 3);
    await addItem(app, ALICE, 'p-lamp', 5);
    const before = await applyCoupon(app, ALICE, 'WELCOME10');
    // 2 * 25000 + 3 * 2000 + 5 * 129900 = 705500
    expect(before.totalPaise).toBe(634950);
    await expectEmptied(app, ALICE);
  });

  // "`DELETE /cart` removes every line and the coupon, and returns `200` with the empty cart (`lines` empty, all amounts 0, `coupon` null)."
  it('does not bring a flat coupon back when the cart is refilled to its minimum', async () => {
    const app = createApp();
    await addItem(app, ALICE, 'p-tea', 4);
    const before = await applyCoupon(app, ALICE, 'FLAT200');
    expect(before.discountPaise).toBe(20000);
    await expectEmptied(app, ALICE);

    await addItem(app, ALICE, 'p-tea', 4);
    const refilled = await readCart(app, ALICE);
    expect(refilled.coupon).toBeNull();
    expect(refilled.discountPaise).toBe(0);
    expect(refilled.totalPaise).toBe(100000);
  });

  // "`DELETE /cart` removes every line and the coupon, and returns `200` with the empty cart (`lines` empty, all amounts 0, `coupon` null)."
  it('removes a coupon from a cart that has no lines', async () => {
    const app = createApp();
    const before = await applyCoupon(app, ALICE, 'WELCOME10');
    expect(before.coupon).toBe('WELCOME10');
    await expectEmptied(app, ALICE);
  });

  // "Calling it on an empty cart also returns `200`."
  it('answers 200 for a never used cart and for a repeated call', async () => {
    const app = createApp();
    expect((await emptyCart(app, BOB)).status).toBe(200);
    await addItem(app, ALICE, 'p-soap', 1);
    expect((await emptyCart(app, ALICE)).status).toBe(200);
    expect((await emptyCart(app, ALICE)).status).toBe(200);
  });

  // "It changes only the caller's cart, and never changes stock."
  it('leaves the carts of other users as they were', async () => {
    const app = createApp();
    await addItem(app, ALICE, 'p-rice', 1);
    await addItem(app, BOB, 'p-tea', 2);
    await applyCoupon(app, BOB, 'WELCOME10');
    await addItem(app, ADMIN, 'p-book', 1);
    const bobBefore = await readCart(app, BOB);
    const adminBefore = await readCart(app, ADMIN);

    await expectEmptied(app, ALICE);

    expect(await readCart(app, BOB)).toEqual(bobBefore);
    expect(await readCart(app, ADMIN)).toEqual(adminBefore);
  });

  // "It changes only the caller's cart, and never changes stock."
  it('leaves the orders and wishlist of the caller as they were', async () => {
    const app = createApp();
    await addItem(app, ALICE, 'p-soap', 2);
    expect((await send(app, 'POST', '/orders', ALICE)).status).toBe(201);
    expect((await send(app, 'PUT', '/wishlist/p-lamp', ALICE)).status).toBe(200);
    const ordersBefore = await send(app, 'GET', '/orders', ALICE);
    await addItem(app, ALICE, 'p-pen', 1);

    await expectEmptied(app, ALICE);

    expect(await send(app, 'GET', '/orders', ALICE)).toEqual(ordersBefore);
    const wishlist = await send(app, 'GET', '/wishlist', ALICE);
    expect(wishlist.body).toEqual({ productIds: ['p-lamp'] });
  });

  // "It changes only the caller's cart, and never changes stock."
  it('empties no cart when the request carries no valid token', async () => {
    const app = createApp();
    await addItem(app, ALICE, 'p-tea', 1);
    const before = await readCart(app, ALICE);

    await send(app, 'DELETE', '/cart');
    await send(app, 'DELETE', '/cart', 'token-nobody');

    expect(await readCart(app, ALICE)).toEqual(before);
  });

  // "It changes only the caller's cart, and never changes stock."
  it('keeps stock unchanged when a cart holding all remaining lamps is emptied', async () => {
    const app = createApp();
    await addItem(app, BOB, 'p-lamp', 2);
    expect((await send(app, 'POST', '/orders', BOB)).status).toBe(201);
    await addItem(app, ALICE, 'p-lamp', 3);

    expect((await emptyCart(app, ALICE)).status).toBe(200);
    expect((await emptyCart(app, ALICE)).status).toBe(200);

    // only the order of 2 lamps reduced stock: 5 - 2 = 3
    expect(await readStocks(app)).toEqual([40, 25, 100, 3, 60, 200]);
  });

  // "`DELETE /cart/items/:productId` works as before."
  it('removes just one line through the item route and answers 404 for a missing line', async () => {
    const app = createApp();
    await addItem(app, ALICE, 'p-tea', 2);
    await addItem(app, ALICE, 'p-pen', 3);
    await applyCoupon(app, ALICE, 'WELCOME10');
    const expected: CartBody = {
      lines: [{ productId: 'p-tea', name: 'Assam Tea', quantity: 2, unitPaise: 25000, linePaise: 50000 }],
      subtotalPaise: 50000,
      discountPaise: 5000,
      totalPaise: 45000,
      coupon: 'WELCOME10',
    };

    const removed = await send<CartBody>(app, 'DELETE', '/cart/items/p-pen', ALICE);
    expect(removed.status).toBe(200);
    expect(removed.body).toEqual(expected);

    const missing = await send<ErrorBody>(app, 'DELETE', '/cart/items/p-pen', ALICE);
    expect(missing.status).toBe(404);
    expect(missing.body.error.code).toBe('not_found');
    expect(await readCart(app, ALICE)).toEqual(expected);
  });
});
