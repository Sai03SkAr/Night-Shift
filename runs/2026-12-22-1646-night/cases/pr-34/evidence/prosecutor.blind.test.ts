import { describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.ts';

type App = ReturnType<typeof createApp>;

interface Product {
  id: string;
  name: string;
  category: string;
  pricePaise: number;
  stock: number;
}

interface ProductList {
  products: Product[];
}

interface ErrorBody {
  error: { code: string };
}

interface Reply<T> {
  status: number;
  body: T;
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

function restock<T>(app: App, id: string, body: unknown, token = 'token-admin'): Promise<Reply<T>> {
  return send<T>(app, 'POST', `/admin/products/${id}/restock`, token, body);
}

async function allProducts(app: App): Promise<Product[]> {
  const reply = await send<ProductList>(app, 'GET', '/products');
  return reply.body.products;
}

async function stockOf(app: App, id: string): Promise<number | undefined> {
  const products = await allProducts(app);
  return products.find((product) => product.id === id)?.stock;
}

// Gel Pen starts at 200, so nine restocks of 1000 leave it at 9200.
async function appWithPensAt9200(): Promise<App> {
  const app = createApp();
  for (let round = 0; round < 9; round += 1) {
    await restock(app, 'p-pen', { quantity: 1000 });
  }
  return app;
}

async function expectRefused(app: App, id: string, body: unknown, status: number, code: string, token?: string): Promise<void> {
  const reply = await restock<ErrorBody>(app, id, body, token);
  expect(reply.status).toBe(status);
  expect(reply.body.error.code).toBe(code);
}

describe('admin restock', () => {
  // "`POST /admin/products/:id/restock` with `{ "quantity": n }` adds `n` to the stock and returns `200` with the product."
  it('adds the quantity to the named product only and returns that product', async () => {
    const app = createApp();
    const before = await allProducts(app);
    const reply = await restock<Product>(app, 'p-tea', { quantity: 7 });
    expect(reply.status).toBe(200);
    expect(reply.body).toEqual({ id: 'p-tea', name: 'Assam Tea', category: 'grocery', pricePaise: 25000, stock: 47 });
    const expected = before.map((product) => (product.id === 'p-tea' ? { ...product, stock: 47 } : product));
    expect(await allProducts(app)).toEqual(expected);
  });

  // "`quantity` is an integer from 1 to 1000."
  it('accepts the smallest and largest allowed quantities', async () => {
    const app = createApp();
    const smallest = await restock<Product>(app, 'p-rice', { quantity: 1 });
    expect(smallest.status).toBe(200);
    expect(smallest.body.stock).toBe(26);
    const largest = await restock<Product>(app, 'p-rice', { quantity: 1000 });
    expect(largest.status).toBe(200);
    expect(largest.body.stock).toBe(1026);
  });

  // "Otherwise `422 invalid_input` and stock is unchanged."
  it('rejects a quantity that is out of range, not an integer or missing and keeps the stock', async () => {
    const app = createApp();
    const badBodies: unknown[] = [
      { quantity: 0 },
      { quantity: 1001 },
      { quantity: -1 },
      { quantity: 1.5 },
      { quantity: '5' },
      { quantity: null },
      {},
    ];
    for (const body of badBodies) {
      await expectRefused(app, 'p-tea', body, 422, 'invalid_input');
    }
    expect(await stockOf(app, 'p-tea')).toBe(40);
  });

  // "Exactly 10000 is allowed."
  it('allows a restock that brings the stock to exactly ten thousand', async () => {
    const app = await appWithPensAt9200();
    const reply = await restock<Product>(app, 'p-pen', { quantity: 800 });
    expect(reply.status).toBe(200);
    expect(reply.body.stock).toBe(10000);
    expect(await stockOf(app, 'p-pen')).toBe(10000);
  });

  // "Stock may never exceed 10000: a request that would pass it gives `409 stock_limit` and changes nothing."
  it('refuses a restock that would pass ten thousand and changes neither stock nor carts', async () => {
    const app = await appWithPensAt9200();
    await send(app, 'POST', '/cart/items', 'token-alice', { productId: 'p-pen', quantity: 3 });
    const productsBefore = await allProducts(app);
    const cartBefore = await send(app, 'GET', '/cart', 'token-alice');

    await expectRefused(app, 'p-pen', { quantity: 801 }, 409, 'stock_limit');
    expect(await allProducts(app)).toEqual(productsBefore);
    expect(await stockOf(app, 'p-pen')).toBe(9200);
    expect(await send(app, 'GET', '/cart', 'token-alice')).toEqual(cartBefore);

    await restock(app, 'p-pen', { quantity: 800 });
    await expectRefused(app, 'p-pen', { quantity: 1 }, 409, 'stock_limit');
    expect(await stockOf(app, 'p-pen')).toBe(10000);
  });

  // "An unknown product gives `404 not_found`."
  it('answers not found when the product does not exist', async () => {
    await expectRefused(createApp(), 'p-ghost', { quantity: 5 }, 404, 'not_found');
  });

  // "Customers get `403 forbidden`."
  it('forbids customers from restocking and keeps the stock', async () => {
    const app = createApp();
    await expectRefused(app, 'p-tea', { quantity: 5 }, 403, 'forbidden', 'token-alice');
    await expectRefused(app, 'p-tea', { quantity: 5 }, 403, 'forbidden', 'token-bob');
    expect(await stockOf(app, 'p-tea')).toBe(40);
  });
});
