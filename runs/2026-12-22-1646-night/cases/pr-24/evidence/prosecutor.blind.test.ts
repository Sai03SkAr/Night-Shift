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

interface CartBody {
  lines: { productId: string; quantity: number; linePaise: number }[];
  totalPaise: number;
}

interface ProductsBody {
  products: { id: string; stock: number }[];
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

function save(app: App, productId: string, token = ALICE): Promise<Reply<WishlistBody>> {
  return send<WishlistBody>(app, 'PUT', `/wishlist/${productId}`, token);
}

function remove(app: App, productId: string, token = ALICE): Promise<Reply<WishlistBody>> {
  return send<WishlistBody>(app, 'DELETE', `/wishlist/${productId}`, token);
}

function list(app: App, token = ALICE): Promise<Reply<WishlistBody>> {
  return send<WishlistBody>(app, 'GET', '/wishlist', token);
}

function ok(...productIds: string[]): Reply<WishlistBody> {
  return { status: 200, body: { productIds } };
}

async function appWithSaved(...productIds: string[]): Promise<App> {
  const app = createApp();
  for (const productId of productIds) {
    await save(app, productId);
  }
  return app;
}

describe('wishlist', () => {
  // "`PUT /wishlist/:productId` saves a product and returns `200 { "productIds": [...] }`, in the order products were first saved."
  it('returns the saved products in the order they were first saved', async () => {
    const app = createApp();
    expect(await save(app, 'p-pen')).toEqual(ok('p-pen'));
    expect(await save(app, 'p-tea')).toEqual(ok('p-pen', 'p-tea'));
    expect(await save(app, 'p-lamp')).toEqual(ok('p-pen', 'p-tea', 'p-lamp'));
  });

  // "`PUT /wishlist/:productId` saves a product and returns `200 { "productIds": [...] }`, in the order products were first saved."
  it('leaves product stock and the cart alone when a product is saved', async () => {
    const app = createApp();
    await send<CartBody>(app, 'POST', '/cart/items', ALICE, { productId: 'p-pen', quantity: 3 });
    const productsBefore = await send<ProductsBody>(app, 'GET', '/products', ALICE);
    const cartBefore = await send<CartBody>(app, 'GET', '/cart', ALICE);
    expect(cartBefore.body.totalPaise).toBe(6000);

    expect(await save(app, 'p-pen')).toEqual(ok('p-pen'));
    expect(await save(app, 'p-lamp')).toEqual(ok('p-pen', 'p-lamp'));

    expect(await send<ProductsBody>(app, 'GET', '/products', ALICE)).toEqual(productsBefore);
    expect(await send<CartBody>(app, 'GET', '/cart', ALICE)).toEqual(cartBefore);
  });

  // "Saving the same product twice changes nothing and still returns `200`."
  it('keeps one entry in its original place when a product is saved again', async () => {
    const app = await appWithSaved('p-pen', 'p-tea');
    expect(await save(app, 'p-pen')).toEqual(ok('p-pen', 'p-tea'));
    expect(await list(app)).toEqual(ok('p-pen', 'p-tea'));
  });

  // "`DELETE /wishlist/:productId` removes it and returns `200` with the remaining list."
  it('removes only the named product and returns the rest in order', async () => {
    const app = await appWithSaved('p-pen', 'p-tea', 'p-lamp');
    expect(await remove(app, 'p-tea')).toEqual(ok('p-pen', 'p-lamp'));
    expect(await list(app)).toEqual(ok('p-pen', 'p-lamp'));
    expect(await remove(app, 'p-pen')).toEqual(ok('p-lamp'));
    expect(await remove(app, 'p-lamp')).toEqual(ok());
  });

  // "Removing one that is not saved also returns `200`."
  it('accepts removal of a product that is not saved and keeps the list', async () => {
    const app = createApp();
    expect((await remove(app, 'p-soap')).status).toBe(200);
    await save(app, 'p-tea');
    expect((await remove(app, 'p-soap')).status).toBe(200);
    expect(await list(app)).toEqual(ok('p-tea'));
  });

  // "`GET /wishlist` returns the list."
  it('shows an empty list at first and the saved products afterwards', async () => {
    const app = createApp();
    expect(await list(app)).toEqual(ok());
    await save(app, 'p-book');
    await save(app, 'p-rice');
    expect(await list(app)).toEqual(ok('p-book', 'p-rice'));
  });

  // "Each user sees only their own."
  it('keeps the list of each user separate from every other user', async () => {
    const app = await appWithSaved('p-tea');
    expect(await list(app, BOB)).toEqual(ok());
    expect(await save(app, 'p-pen', BOB)).toEqual(ok('p-pen'));
    expect(await list(app)).toEqual(ok('p-tea'));
    expect(await list(app, 'token-admin')).toEqual(ok());
  });

  // "Each user sees only their own."
  it('does not let one user remove a product from the list of another', async () => {
    const app = await appWithSaved('p-tea');
    await save(app, 'p-tea', BOB);
    expect(await remove(app, 'p-tea', BOB)).toEqual(ok());
    expect(await list(app)).toEqual(ok('p-tea'));
  });

  // "`PUT` with an unknown product gives `404 product_not_found`."
  it('refuses to save an unknown product and leaves the list unchanged', async () => {
    const app = await appWithSaved('p-tea');
    for (const productId of ['p-nothing', 'p-teas']) {
      const reply = await send<ErrorBody>(app, 'PUT', `/wishlist/${productId}`, ALICE);
      expect(reply.status).toBe(404);
      expect(reply.body.error.code).toBe('product_not_found');
    }
    expect(await list(app)).toEqual(ok('p-tea'));
  });
});
