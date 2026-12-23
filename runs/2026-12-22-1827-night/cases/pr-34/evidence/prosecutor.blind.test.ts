import { describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.ts';

type App = ReturnType<typeof createApp>;

interface Reply<T> {
  status: number;
  body: T;
}

interface ProductBody {
  id: string;
  name: string;
  category: string;
  pricePaise: number;
  stock: number;
}

interface CatalogueBody {
  products: ProductBody[];
}

interface CartBody {
  lines: { productId: string; quantity: number; linePaise: number }[];
  totalPaise: number;
}

interface ErrorBody {
  error: { code: string };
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

function restock<T = ProductBody>(app: App, id: string, body: unknown, token = 'token-admin'): Promise<Reply<T>> {
  return send<T>(app, 'POST', `/admin/products/${id}/restock`, token, body);
}

async function stockOf(app: App, id: string): Promise<number> {
  const reply = await send<ProductBody>(app, 'GET', `/products/${id}`);
  return reply.body.stock;
}

async function catalogue(app: App): Promise<ProductBody[]> {
  const reply = await send<CatalogueBody>(app, 'GET', '/products');
  return reply.body.products;
}

async function cartOf(app: App, token: string): Promise<CartBody> {
  const reply = await send<CartBody>(app, 'GET', '/cart', token);
  return reply.body;
}

async function addNineThousand(app: App, id: string): Promise<void> {
  for (let round = 0; round < 9; round += 1) {
    const reply = await restock(app, id, { quantity: 1000 });
    expect(reply.status).toBe(200);
  }
}

async function expectRefused(app: App, id: string, body: unknown, status: number, code: string, token?: string): Promise<void> {
  const reply = await restock<ErrorBody>(app, id, body, token);
  expect(reply.status).toBe(status);
  expect(reply.body.error.code).toBe(code);
}

describe('admins can restock a product', () => {
  // "`POST /admin/products/:id/restock` with `{ "quantity": n }` adds `n` to the stock and returns `200` with the product."
  it('adds the quantity to only that product and returns the updated product', async () => {
    const app = createApp();
    await send(app, 'POST', '/cart/items', 'token-alice', { productId: 'p-tea', quantity: 3 });
    const before = await catalogue(app);
    const cartBefore = await cartOf(app, 'token-alice');

    const reply = await restock(app, 'p-tea', { quantity: 10 });

    expect(reply.status).toBe(200);
    expect(reply.body).toEqual({ id: 'p-tea', name: 'Assam Tea', category: 'grocery', pricePaise: 25000, stock: 50 });
    expect(await catalogue(app)).toEqual(before.map((product) => (product.id === 'p-tea' ? { ...product, stock: 50 } : product)));
    expect(await cartOf(app, 'token-alice')).toEqual(cartBefore);
  });

  // "`quantity` is an integer from 1 to 1000."
  it('accepts the smallest and largest allowed quantities', async () => {
    const app = createApp();

    const smallest = await restock(app, 'p-lamp', { quantity: 1 });
    expect(smallest.status).toBe(200);
    expect(smallest.body.stock).toBe(6);

    const largest = await restock(app, 'p-lamp', { quantity: 1000 });
    expect(largest.status).toBe(200);
    expect(largest.body.stock).toBe(1006);
    expect(await stockOf(app, 'p-lamp')).toBe(1006);
  });

  // "Otherwise `422 invalid_input` and stock is unchanged."
  it('refuses whole numbers just outside the allowed range and keeps the stock', async () => {
    const app = createApp();

    for (const quantity of [0, -1, 1001]) {
      await expectRefused(app, 'p-tea', { quantity }, 422, 'invalid_input');
    }

    expect(await stockOf(app, 'p-tea')).toBe(40);
  });

  // "Otherwise `422 invalid_input` and stock is unchanged."
  it('refuses a missing or non-integer quantity and keeps the stock', async () => {
    const app = createApp();

    for (const body of [{ quantity: 1.5 }, { quantity: '5' }, { quantity: null }, { quantity: true }, {}]) {
      await expectRefused(app, 'p-rice', body, 422, 'invalid_input');
    }

    expect(await stockOf(app, 'p-rice')).toBe(25);
  });

  // "Exactly 10000 is allowed."
  it('lets a restock bring the stock to exactly the limit', async () => {
    const app = createApp();
    await addNineThousand(app, 'p-pen');

    const reply = await restock(app, 'p-pen', { quantity: 800 });

    expect(reply.status).toBe(200);
    expect(reply.body.stock).toBe(10000);
    expect(await stockOf(app, 'p-pen')).toBe(10000);
  });

  // "Stock may never exceed 10000: a request that would pass it gives `409 stock_limit` and changes nothing."
  it('refuses any restock that would pass the stock limit and changes nothing', async () => {
    const app = createApp();
    await send(app, 'POST', '/cart/items', 'token-bob', { productId: 'p-tea', quantity: 2 });
    await addNineThousand(app, 'p-tea');
    const before = await catalogue(app);
    const cartBefore = await cartOf(app, 'token-bob');

    await expectRefused(app, 'p-tea', { quantity: 961 }, 409, 'stock_limit');

    expect(await stockOf(app, 'p-tea')).toBe(9040);
    expect(await catalogue(app)).toEqual(before);
    expect(await cartOf(app, 'token-bob')).toEqual(cartBefore);

    const filled = await restock(app, 'p-tea', { quantity: 960 });
    expect(filled.status).toBe(200);
    await expectRefused(app, 'p-tea', { quantity: 1 }, 409, 'stock_limit');
    expect(await stockOf(app, 'p-tea')).toBe(10000);
  });

  // "An unknown product gives `404 not_found`."
  it('answers not found for an unknown product and leaves the catalogue alone', async () => {
    const app = createApp();
    const before = await catalogue(app);

    await expectRefused(app, 'p-missing', { quantity: 5 }, 404, 'not_found');

    expect(await catalogue(app)).toEqual(before);
  });

  // "Customers get `403 forbidden`."
  it('forbids customers from restocking', async () => {
    const app = createApp();

    for (const token of ['token-alice', 'token-bob']) {
      await expectRefused(app, 'p-soap', { quantity: 5 }, 403, 'forbidden', token);
    }

    expect(await stockOf(app, 'p-soap')).toBe(100);
  });
});
