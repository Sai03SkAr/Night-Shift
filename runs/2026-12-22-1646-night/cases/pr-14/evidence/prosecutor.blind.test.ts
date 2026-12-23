import { describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.ts';

// Not covered: "Products with the same price keep their seed order in both directions."
// No two seed products share a price and the API cannot create or reprice one.

type App = ReturnType<typeof createApp>;

interface Reply<T> {
  status: number;
  body: T;
}

interface Product {
  id: string;
  pricePaise: number;
  stock: number;
}

interface ProductsBody {
  products: Product[];
}

interface CartBody {
  lines: { productId: string; quantity: number; linePaise: number }[];
  totalPaise: number;
}

interface ErrorBody {
  error?: { code: string };
}

const SEED_IDS = ['p-tea', 'p-rice', 'p-soap', 'p-lamp', 'p-book', 'p-pen'];
const SEED_STOCK = [40, 25, 100, 5, 60, 200];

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

async function listProducts(app: App, query: string): Promise<Product[]> {
  const reply = await send<ProductsBody>(app, 'GET', `/products${query}`);
  expect(reply.status).toBe(200);
  return reply.body.products;
}

async function listIds(app: App, query: string): Promise<string[]> {
  const products = await listProducts(app, query);
  return products.map((product) => product.id);
}

async function expectInvalidInput(app: App, query: string): Promise<void> {
  const reply = await send<ErrorBody>(app, 'GET', `/products${query}`);
  expect({ query, status: reply.status, code: reply.body.error?.code }).toEqual({
    query,
    status: 422,
    code: 'invalid_input',
  });
}

async function addToCart(app: App, token: string, productId: string, quantity: number): Promise<void> {
  const reply = await send<CartBody>(app, 'POST', '/cart/items', token, { productId, quantity });
  expect(reply.status).toBe(200);
}

describe('sorting products by price', () => {
  // "`GET /products?sort=price_asc` lists cheapest first and `?sort=price_desc` lists most expensive first."
  it('lists every product from cheapest to most expensive for price_asc', async () => {
    const products = await listProducts(createApp(), '?sort=price_asc');
    expect(products.map((product) => product.id)).toEqual(['p-pen', 'p-soap', 'p-book', 'p-rice', 'p-tea', 'p-lamp']);
    expect(products.map((product) => product.pricePaise)).toEqual([2000, 4500, 9900, 18000, 25000, 129900]);
  });

  // "`GET /products?sort=price_asc` lists cheapest first and `?sort=price_desc` lists most expensive first."
  it('lists every product from most expensive to cheapest for price_desc', async () => {
    const products = await listProducts(createApp(), '?sort=price_desc');
    expect(products.map((product) => product.id)).toEqual(['p-lamp', 'p-tea', 'p-rice', 'p-book', 'p-soap', 'p-pen']);
    expect(products.map((product) => product.pricePaise)).toEqual([129900, 25000, 18000, 9900, 4500, 2000]);
  });

  // "`GET /products?sort=price_asc` lists cheapest first and `?sort=price_desc` lists most expensive first."
  it('leaves stock, carts and orders as they were when a sorted list is read', async () => {
    const app = createApp();
    await addToCart(app, 'token-alice', 'p-lamp', 1);
    await addToCart(app, 'token-alice', 'p-pen', 3);
    await addToCart(app, 'token-bob', 'p-soap', 2);
    const order = await send<CartBody>(app, 'POST', '/orders', 'token-bob');
    expect(order.status).toBe(201);

    const ascending = await listProducts(app, '?sort=price_asc');
    expect(ascending.map((product) => product.stock)).toEqual([200, 98, 60, 25, 40, 5]);
    const descending = await listProducts(app, '?sort=price_desc');
    expect(descending.map((product) => product.stock)).toEqual([5, 40, 25, 60, 98, 200]);

    const cart = await send<CartBody>(app, 'GET', '/cart', 'token-alice');
    expect(cart.body.lines.map((line) => line.productId)).toEqual(['p-lamp', 'p-pen']);
    expect(cart.body.totalPaise).toBe(135900);
    const orders = await send<{ orders: CartBody[] }>(app, 'GET', '/orders', 'token-bob');
    expect(orders.body.orders.map((placed) => placed.totalPaise)).toEqual([9000]);
  });

  // "Any other value gives `422 invalid_input`."
  it('rejects empty, misspelled and differently cased sort values', async () => {
    const app = createApp();
    const values = ['', 'price', 'asc', 'price-asc', 'price_ascending', 'PRICE_ASC', 'Price_Desc', 'price_desc%20'];
    for (const value of values) {
      await expectInvalidInput(app, `?sort=${value}`);
    }
  });

  // "Any other value gives `422 invalid_input`."
  it('rejects a bad sort value even when a category filter is given', async () => {
    const app = createApp();
    await expectInvalidInput(app, '?category=home&sort=name_asc');
    await expectInvalidInput(app, '?category=toys&sort=name_asc');
  });

  // "It combines with the `category` filter: filter first, then sort."
  it('sorts only the products of the requested category', async () => {
    const app = createApp();
    expect(await listIds(app, '?category=grocery&sort=price_asc')).toEqual(['p-rice', 'p-tea']);
    expect(await listIds(app, '?category=home&sort=price_desc')).toEqual(['p-lamp', 'p-soap']);
    expect(await listIds(app, '?sort=price_asc&category=stationery')).toEqual(['p-pen', 'p-book']);
  });

  // "It combines with the `category` filter: filter first, then sort."
  it('returns an empty sorted list for a category that no product has', async () => {
    const app = createApp();
    expect(await listIds(app, '?category=toys&sort=price_asc')).toEqual([]);
    expect(await listIds(app, '?category=Home&sort=price_desc')).toEqual([]);
  });

  // "Without `sort` the order is unchanged."
  it('keeps seed order when no sort is given, with or without a category', async () => {
    const app = createApp();
    expect(await listIds(app, '')).toEqual(SEED_IDS);
    expect(await listIds(app, '?category=grocery')).toEqual(['p-tea', 'p-rice']);
    expect(await listIds(app, '?category=stationery')).toEqual(['p-book', 'p-pen']);
  });

  // "Without `sort` the order is unchanged."
  it('still lists products in seed order after sorted requests on the same app', async () => {
    const app = createApp();
    await listProducts(app, '?sort=price_asc');
    await listProducts(app, '?sort=price_desc');
    await listProducts(app, '?category=grocery&sort=price_asc');

    const products = await listProducts(app, '');
    expect(products.map((product) => product.id)).toEqual(SEED_IDS);
    expect(products.map((product) => product.stock)).toEqual(SEED_STOCK);
    expect(await listIds(app, '?category=grocery')).toEqual(['p-tea', 'p-rice']);
  });
});
