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

interface ErrorBody {
  error: { code: string };
}

interface ProductsBody {
  products: { id: string; stock: number }[];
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

async function add(app: App, token: string, productId: string, quantity: number): Promise<void> {
  const reply = await send(app, 'POST', '/cart/items', token, { productId, quantity });
  expect(reply.status).toBe(200);
}

async function applyCoupon(app: App, token: string, code: string): Promise<void> {
  const reply = await send(app, 'POST', '/cart/coupon', token, { code });
  expect(reply.status).toBe(200);
}

async function readCart(app: App, token: string): Promise<CartBody> {
  const reply = await send<CartBody>(app, 'GET', '/cart', token);
  expect(reply.status).toBe(200);
  return reply.body;
}

async function read(app: App, path: string, token?: string): Promise<unknown> {
  const reply = await send<unknown>(app, 'GET', path, token);
  expect(reply.status).toBe(200);
  return reply.body;
}

function emptyCart(app: App, token?: string): Promise<Reply<CartBody>> {
  return send<CartBody>(app, 'DELETE', '/cart', token);
}

async function expectEmptied(app: App, token: string): Promise<void> {
  const reply = await emptyCart(app, token);
  expect(reply.status).toBe(200);
  expect(reply.body).toEqual(EMPTY_CART);
  expect(await readCart(app, token)).toEqual(EMPTY_CART);
}

describe('emptying the cart in one call', () => {
  // "`DELETE /cart` removes every line and the coupon, and returns `200` with the empty cart (`lines` empty, all amounts 0, `coupon` null)."
  it('removes every line and a discounting coupon and returns the empty cart', async () => {
    const app = createApp();
    await add(app, ALICE, 'p-tea', 4);
    await add(app, ALICE, 'p-pen', 1);
    await add(app, ALICE, 'p-book', 2);
    await applyCoupon(app, ALICE, 'FLAT200');
    // 4 x 25000 + 1 x 2000 + 2 x 9900 = 121800, less 20000
    expect((await readCart(app, ALICE)).totalPaise).toBe(101800);

    await expectEmptied(app, ALICE);
  });

  // "`DELETE /cart` removes every line and the coupon, and returns `200` with the empty cart (`lines` empty, all amounts 0, `coupon` null)."
  it('removes a coupon that was applied to a cart with no lines', async () => {
    const app = createApp();
    await applyCoupon(app, ALICE, 'WELCOME10');
    expect((await readCart(app, ALICE)).coupon).toBe('WELCOME10');

    await expectEmptied(app, ALICE);
  });

  // "`DELETE /cart` removes every line and the coupon, and returns `200` with the empty cart (`lines` empty, all amounts 0, `coupon` null)."
  it('does not bring the old lines or coupon back when an item is added afterwards', async () => {
    const app = createApp();
    await add(app, ALICE, 'p-tea', 4);
    await applyCoupon(app, ALICE, 'FLAT200');
    await expectEmptied(app, ALICE);

    await add(app, ALICE, 'p-tea', 4);

    expect(await readCart(app, ALICE)).toEqual({
      lines: [{ productId: 'p-tea', name: 'Assam Tea', quantity: 4, unitPaise: 25000, linePaise: 100000 }],
      subtotalPaise: 100000,
      discountPaise: 0,
      totalPaise: 100000,
      coupon: null,
    });
  });

  // "Calling it on an empty cart also returns `200`."
  it('answers 200 on a never-used cart and again on a repeated call', async () => {
    const app = createApp();
    await expectEmptied(app, BOB);
    await expectEmptied(app, BOB);
  });

  // "It changes only the caller's cart, and never changes stock."
  it('leaves the carts of other users alone, including when an admin calls it', async () => {
    const app = createApp();
    await add(app, ALICE, 'p-soap', 3);
    await add(app, BOB, 'p-rice', 2);
    await applyCoupon(app, BOB, 'WELCOME10');
    await add(app, ADMIN, 'p-pen', 1);
    const aliceBefore = await readCart(app, ALICE);
    const bobBefore = await readCart(app, BOB);

    await expectEmptied(app, ADMIN);
    expect(await readCart(app, ALICE)).toEqual(aliceBefore);
    expect(await readCart(app, BOB)).toEqual(bobBefore);

    await expectEmptied(app, ALICE);
    expect(await readCart(app, BOB)).toEqual(bobBefore);
  });

  // "It changes only the caller's cart, and never changes stock."
  it('changes no cart when the call carries no token or an unknown token', async () => {
    const app = createApp();
    await add(app, ALICE, 'p-soap', 3);
    await add(app, BOB, 'p-rice', 2);
    const aliceBefore = await readCart(app, ALICE);
    const bobBefore = await readCart(app, BOB);

    await emptyCart(app);
    await emptyCart(app, 'token-nobody');

    expect(await readCart(app, ALICE)).toEqual(aliceBefore);
    expect(await readCart(app, BOB)).toEqual(bobBefore);
  });

  // "It changes only the caller's cart, and never changes stock."
  it('keeps the orders and wishlist of the caller', async () => {
    const app = createApp();
    await add(app, ALICE, 'p-book', 1);
    expect((await send(app, 'POST', '/orders', ALICE)).status).toBe(201);
    expect((await send(app, 'PUT', '/wishlist/p-lamp', ALICE)).status).toBe(200);
    await add(app, ALICE, 'p-pen', 2);
    const ordersBefore = await read(app, '/orders', ALICE);
    const wishlistBefore = await read(app, '/wishlist', ALICE);

    await expectEmptied(app, ALICE);

    expect(await read(app, '/orders', ALICE)).toEqual(ordersBefore);
    expect(await read(app, '/wishlist', ALICE)).toEqual(wishlistBefore);
  });

  // "It changes only the caller's cart, and never changes stock."
  it('neither returns nor takes stock when clearing a cart that holds all remaining units', async () => {
    const app = createApp();
    await add(app, BOB, 'p-lamp', 2);
    expect((await send(app, 'POST', '/orders', BOB)).status).toBe(201);
    // 5 lamps in the seed, 2 ordered, so 3 remain
    await add(app, ALICE, 'p-lamp', 3);
    const before = (await read(app, '/products')) as ProductsBody;
    expect(before.products.find((product) => product.id === 'p-lamp')?.stock).toBe(3);

    await expectEmptied(app, ALICE);

    expect(await read(app, '/products')).toEqual(before);
  });

  // "`DELETE /cart/items/:productId` works as before."
  it('still removes only the named line and keeps the coupon', async () => {
    const app = createApp();
    await add(app, ALICE, 'p-tea', 2);
    await add(app, ALICE, 'p-pen', 5);
    await applyCoupon(app, ALICE, 'WELCOME10');

    const reply = await send<CartBody>(app, 'DELETE', '/cart/items/p-tea', ALICE);

    expect(reply.status).toBe(200);
    expect(reply.body).toEqual({
      lines: [{ productId: 'p-pen', name: 'Gel Pen', quantity: 5, unitPaise: 2000, linePaise: 10000 }],
      subtotalPaise: 10000,
      discountPaise: 1000,
      totalPaise: 9000,
      coupon: 'WELCOME10',
    });
  });

  // "`DELETE /cart/items/:productId` works as before."
  it('still answers not_found for a product that is not in the cart', async () => {
    const app = createApp();
    await add(app, ALICE, 'p-tea', 1);
    const before = await readCart(app, ALICE);

    const reply = await send<ErrorBody>(app, 'DELETE', '/cart/items/p-pen', ALICE);

    expect(reply.status).toBe(404);
    expect(reply.body.error.code).toBe('not_found');
    expect(await readCart(app, ALICE)).toEqual(before);
  });
});
