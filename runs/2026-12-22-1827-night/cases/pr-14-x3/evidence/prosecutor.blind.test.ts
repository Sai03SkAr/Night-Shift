import { describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.ts';

type App = ReturnType<typeof createApp>;

interface Reply<T> {
  status: number;
  body: T;
}

interface Product {
  id: string;
  name: string;
  category: string;
  pricePaise: number;
  stock: number;
}

interface ProductsBody {
  products: Product[];
}

interface ErrorBody {
  error: { code: string };
}

interface OrderBody {
  id: string;
  totalPaise: number;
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

async function list(app: App, path: string): Promise<Product[]> {
  const reply = await send<ProductsBody>(app, 'GET', path);
  expect(reply.status).toBe(200);
  return reply.body.products;
}

async function idsAndStock(app: App, path: string): Promise<[string, number][]> {
  const products = await list(app, path);
  return products.map((product): [string, number] => [product.id, product.stock]);
}

async function placeOrder(app: App, productId: string, quantity: number): Promise<string> {
  const added = await send(app, 'POST', '/cart/items', 'token-alice', { productId, quantity });
  expect(added.status).toBe(200);
  const order = await send<OrderBody>(app, 'POST', '/orders', 'token-alice');
  expect(order.status).toBe(201);
  return order.body.id;
}

describe('sorting products by price, further boundaries', () => {
  // "`GET /products?sort=price_asc` lists cheapest first and `?sort=price_desc` lists most expensive first."
  it('moves each whole product record when listing most expensive first', async () => {
    const products = await list(createApp(), '/products?sort=price_desc');

    expect(products).toEqual([
      { id: 'p-lamp', name: 'Desk Lamp', category: 'home', pricePaise: 129900, stock: 5 },
      { id: 'p-tea', name: 'Assam Tea', category: 'grocery', pricePaise: 25000, stock: 40 },
      { id: 'p-rice', name: 'Basmati Rice', category: 'grocery', pricePaise: 18000, stock: 25 },
      { id: 'p-book', name: 'Notebook', category: 'stationery', pricePaise: 9900, stock: 60 },
      { id: 'p-soap', name: 'Neem Soap', category: 'home', pricePaise: 4500, stock: 100 },
      { id: 'p-pen', name: 'Gel Pen', category: 'stationery', pricePaise: 2000, stock: 200 },
    ]);
  });

  // "`GET /products?sort=price_asc` lists cheapest first and `?sort=price_desc` lists most expensive first."
  it('lists cheapest first with restored stock after a sold out order is cancelled', async () => {
    const app = createApp({ now: () => new Date('2026-03-04T05:06:07.000Z') });
    const orderId = await placeOrder(app, 'p-lamp', 5);
    const cancelled = await send(app, 'POST', `/orders/${orderId}/cancel`, 'token-alice');
    expect(cancelled.status).toBe(200);

    expect(await idsAndStock(app, '/products?sort=price_asc')).toEqual([
      ['p-pen', 200],
      ['p-soap', 100],
      ['p-book', 60],
      ['p-rice', 25],
      ['p-tea', 40],
      ['p-lamp', 5],
    ]);
  });

  // "Any other value gives `422 invalid_input`."
  it('refuses a sort parameter written without an equals sign', async () => {
    const app = createApp();

    for (const path of ['/products?sort', '/products?sort&category=home', '/products?category=home&sort']) {
      const reply = await send<ErrorBody>(app, 'GET', path);
      expect(reply.status).toBe(422);
      expect(reply.body.error.code).toBe('invalid_input');
    }
  });

  // "It combines with the `category` filter: filter first, then sort."
  it('keeps a sold out product first in its own category when sorting most expensive first', async () => {
    const app = createApp();
    await placeOrder(app, 'p-lamp', 5);

    expect(await idsAndStock(app, '/products?category=home&sort=price_desc')).toEqual([
      ['p-lamp', 0],
      ['p-soap', 100],
    ]);
  });

  // "Without `sort` the order is unchanged."
  it('lists a category in seed order right after that same category was sorted', async () => {
    const app = createApp();
    const sorted = await list(app, '/products?category=grocery&sort=price_asc');
    expect(sorted.map((product) => product.id)).toEqual(['p-rice', 'p-tea']);

    const plain = await list(app, '/products?category=grocery');

    expect(plain.map((product) => product.id)).toEqual(['p-tea', 'p-rice']);
  });

  // "Without `sort` the order is unchanged."
  it('keeps the low stock report ordered by stock after a price sorted listing', async () => {
    const app = createApp();
    await list(app, '/products?sort=price_desc');

    const report = await send<{ products: { id: string; stock: number }[] }>(
      app,
      'GET',
      '/admin/reports/low-stock?threshold=60',
      'token-admin',
    );

    expect(report.status).toBe(200);
    expect(report.body.products.map((product) => [product.id, product.stock])).toEqual([
      ['p-lamp', 5],
      ['p-rice', 25],
      ['p-tea', 40],
      ['p-book', 60],
    ]);
  });

  // "Without `sort` the order is unchanged."
  it('keeps the order history oldest first after a most expensive first listing', async () => {
    const app = createApp();
    await placeOrder(app, 'p-pen', 1);
    await placeOrder(app, 'p-lamp', 1);
    await list(app, '/products?sort=price_desc');

    const history = await send<{ orders: OrderBody[] }>(app, 'GET', '/orders', 'token-alice');

    expect(history.status).toBe(200);
    expect(history.body.orders.map((order) => [order.id, order.totalPaise])).toEqual([
      ['o-1', 2000],
      ['o-2', 129900],
    ]);
  });
});
