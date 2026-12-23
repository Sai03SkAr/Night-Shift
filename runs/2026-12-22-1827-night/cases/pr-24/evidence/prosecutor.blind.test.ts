import { describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.ts';

type App = ReturnType<typeof createApp>;

interface Reply<T> {
  status: number;
  body: T;
}

interface WishlistBody {
  productIds: string[];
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

function save(app: App, productId: string, token = ALICE): Promise<Reply<WishlistBody>> {
  return send<WishlistBody>(app, 'PUT', `/wishlist/${productId}`, token);
}

function remove(app: App, productId: string, token = ALICE): Promise<Reply<WishlistBody>> {
  return send<WishlistBody>(app, 'DELETE', `/wishlist/${productId}`, token);
}

function read(app: App, token = ALICE): Promise<Reply<WishlistBody>> {
  return send<WishlistBody>(app, 'GET', '/wishlist', token);
}

function listOf(...productIds: string[]): Reply<WishlistBody> {
  return { status: 200, body: { productIds } };
}

async function appWithPensInCart(): Promise<App> {
  const app = createApp();
  const added = await send(app, 'POST', '/cart/items', ALICE, { productId: 'p-pen', quantity: 3 });
  expect(added.status).toBe(200);
  return app;
}

async function expectSeedStockAndThreePensInCart(app: App): Promise<void> {
  const catalogue = await send<ProductsBody>(app, 'GET', '/products', ALICE);
  expect(catalogue.body.products.map((product) => [product.id, product.stock])).toEqual([
    ['p-tea', 40],
    ['p-rice', 25],
    ['p-soap', 100],
    ['p-lamp', 5],
    ['p-book', 60],
    ['p-pen', 200],
  ]);
  const cart = await send(app, 'GET', '/cart', ALICE);
  expect(cart.body).toEqual({
    lines: [{ productId: 'p-pen', name: 'Gel Pen', quantity: 3, unitPaise: 2000, linePaise: 6000 }],
    subtotalPaise: 6000,
    discountPaise: 0,
    totalPaise: 6000,
    coupon: null,
  });
}

describe('wishlist', () => {
  // "`PUT /wishlist/:productId` saves a product and returns `200 { "productIds": [...] }`, in the order products were first saved."
  it('returns saved products in the order they were first saved', async () => {
    const app = createApp();
    expect(await save(app, 'p-pen')).toEqual(listOf('p-pen'));
    expect(await save(app, 'p-tea')).toEqual(listOf('p-pen', 'p-tea'));
    expect(await save(app, 'p-lamp')).toEqual(listOf('p-pen', 'p-tea', 'p-lamp'));
  });

  // "`PUT /wishlist/:productId` saves a product and returns `200 { "productIds": [...] }`, in the order products were first saved."
  it('saves products without changing stock or the cart', async () => {
    const app = await appWithPensInCart();
    expect(await save(app, 'p-pen')).toEqual(listOf('p-pen'));
    expect(await save(app, 'p-lamp')).toEqual(listOf('p-pen', 'p-lamp'));
    await expectSeedStockAndThreePensInCart(app);
  });

  // "Saving the same product twice changes nothing and still returns `200`."
  it('keeps the list and its order when a product is saved a second time', async () => {
    const app = createApp();
    await save(app, 'p-pen');
    await save(app, 'p-tea');
    expect(await save(app, 'p-pen')).toEqual(listOf('p-pen', 'p-tea'));
    expect(await read(app)).toEqual(listOf('p-pen', 'p-tea'));
  });

  // "`DELETE /wishlist/:productId` removes it and returns `200` with the remaining list."
  it('removes a saved product and returns what remains down to an empty list', async () => {
    const app = createApp();
    await save(app, 'p-pen');
    await save(app, 'p-tea');
    await save(app, 'p-lamp');
    expect(await remove(app, 'p-tea')).toEqual(listOf('p-pen', 'p-lamp'));
    expect(await read(app)).toEqual(listOf('p-pen', 'p-lamp'));
    expect(await remove(app, 'p-pen')).toEqual(listOf('p-lamp'));
    expect(await remove(app, 'p-lamp')).toEqual(listOf());
    expect(await read(app)).toEqual(listOf());
  });

  // "`DELETE /wishlist/:productId` removes it and returns `200` with the remaining list."
  it('removes a wishlisted product without changing stock or the cart', async () => {
    const app = await appWithPensInCart();
    await save(app, 'p-pen');
    expect(await remove(app, 'p-pen')).toEqual(listOf());
    await expectSeedStockAndThreePensInCart(app);
  });

  // "Removing one that is not saved also returns `200`."
  it('answers 200 when the product to remove is not on the list', async () => {
    const app = createApp();
    expect((await remove(app, 'p-tea')).status).toBe(200);
    await save(app, 'p-pen');
    expect((await remove(app, 'p-tea')).status).toBe(200);
    expect(await read(app)).toEqual(listOf('p-pen'));
  });

  // "`GET /wishlist` returns the list."
  it('reads an empty list at first and the saved products afterwards', async () => {
    const app = createApp();
    expect(await read(app)).toEqual(listOf());
    await save(app, 'p-book');
    await save(app, 'p-rice');
    expect(await read(app)).toEqual(listOf('p-book', 'p-rice'));
  });

  // "Each user sees only their own."
  it('shows every user including the admin only the products they saved', async () => {
    const app = createApp();
    await save(app, 'p-tea', ALICE);
    expect(await read(app, BOB)).toEqual(listOf());
    expect(await save(app, 'p-soap', BOB)).toEqual(listOf('p-soap'));
    expect(await read(app, ADMIN)).toEqual(listOf());
    expect(await save(app, 'p-book', ADMIN)).toEqual(listOf('p-book'));
    expect(await read(app, ALICE)).toEqual(listOf('p-tea'));
    expect(await read(app, BOB)).toEqual(listOf('p-soap'));
  });

  // "Each user sees only their own."
  it('leaves the list of one user alone when another user removes the same product', async () => {
    const app = createApp();
    await save(app, 'p-tea', ALICE);
    await save(app, 'p-tea', BOB);
    expect(await remove(app, 'p-tea', BOB)).toEqual(listOf());
    expect(await remove(app, 'p-tea', ADMIN)).toEqual(listOf());
    expect(await read(app, ALICE)).toEqual(listOf('p-tea'));
  });

  // "`PUT` with an unknown product gives `404 product_not_found`."
  it('refuses to save an unknown product and leaves the list as it was', async () => {
    const app = createApp();
    await save(app, 'p-tea');
    const reply = await send<ErrorBody>(app, 'PUT', '/wishlist/p-tea2', ALICE);
    expect(reply.status).toBe(404);
    expect(reply.body.error.code).toBe('product_not_found');
    expect(await read(app)).toEqual(listOf('p-tea'));
  });
});
