import { describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.ts';

type App = ReturnType<typeof createApp>;

interface Reply<T> {
  status: number;
  body: T;
}

interface ProductsBody {
  products: { id: string; stock: number }[];
}

interface CartBody {
  lines: { productId: string; quantity: number }[];
  discountPaise: number;
  totalPaise: number;
  coupon: string | null;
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

async function listIds(app: App, path: string): Promise<string[]> {
  const reply = await send<ProductsBody>(app, 'GET', path);
  expect(reply.status).toBe(200);
  return reply.body.products.map((product) => product.id);
}

async function listStock(app: App, path: string): Promise<[string, number][]> {
  const reply = await send<ProductsBody>(app, 'GET', path);
  expect(reply.status).toBe(200);
  return reply.body.products.map((product) => [product.id, product.stock]);
}

async function addToCart(app: App, token: string, productId: string, quantity: number): Promise<void> {
  const reply = await send<CartBody>(app, 'POST', '/cart/items', token, { productId, quantity });
  expect(reply.status).toBe(200);
}

async function placeOrder(app: App, token: string): Promise<void> {
  const reply = await send<unknown>(app, 'POST', '/orders', token);
  expect(reply.status).toBe(201);
}

async function expectInvalidInput(app: App, path: string, token?: string): Promise<void> {
  const reply = await send<ErrorBody>(app, 'GET', path, token);
  expect(reply.status).toBe(422);
  expect(reply.body.error.code).toBe('invalid_input');
}

describe('sort products by price: cross-examination', () => {
  // "`GET /products?sort=price_asc` lists cheapest first and `?sort=price_desc` lists most expensive first."
  it('keeps cheapest first and shows fresh stock when an order is placed between two sorted requests', async () => {
    const app = createApp();
    await listStock(app, '/products?sort=price_asc');
    await addToCart(app, 'token-bob', 'p-pen', 3);
    await addToCart(app, 'token-bob', 'p-tea', 2);
    await placeOrder(app, 'token-bob');
    expect(await listStock(app, '/products?sort=price_asc')).toEqual([
      ['p-pen', 197],
      ['p-soap', 100],
      ['p-book', 60],
      ['p-rice', 25],
      ['p-tea', 38],
      ['p-lamp', 5],
    ]);
  });

  // "`GET /products?sort=price_asc` lists cheapest first and `?sort=price_desc` lists most expensive first."
  it('sorts most expensive first when the underscore of the sort value is percent encoded', async () => {
    const ids = await listIds(createApp(), '/products?sort=price%5Fdesc');
    expect(ids).toEqual(['p-lamp', 'p-tea', 'p-rice', 'p-book', 'p-soap', 'p-pen']);
  });

  // "Any other value gives `422 invalid_input`."
  it('refuses an unsupported sort value even when the category matches no product', async () => {
    const app = createApp();
    await expectInvalidInput(app, '/products?category=toys&sort=name_asc');
    await expectInvalidInput(app, '/products?category=toys&sort=');
  });

  // "Any other value gives `422 invalid_input`."
  it('leaves a signed-in customer cart, coupon and stock alone when it refuses a sort value', async () => {
    const app = createApp();
    await addToCart(app, 'token-alice', 'p-tea', 2);
    await addToCart(app, 'token-alice', 'p-pen', 1);
    const applied = await send<CartBody>(app, 'POST', '/cart/coupon', 'token-alice', { code: 'WELCOME10' });
    expect(applied.status).toBe(200);
    await expectInvalidInput(app, '/products?sort=stock_asc', 'token-alice');
    const cart = await send<CartBody>(app, 'GET', '/cart', 'token-alice');
    expect(cart.body.lines.map((line) => [line.productId, line.quantity])).toEqual([
      ['p-tea', 2],
      ['p-pen', 1],
    ]);
    expect(cart.body.coupon).toBe('WELCOME10');
    expect(cart.body.discountPaise).toBe(5200);
    expect(cart.body.totalPaise).toBe(46800);
    const tea = await send<{ stock: number }>(app, 'GET', '/products/p-tea');
    expect(tea.body.stock).toBe(40);
  });

  // "It combines with the `category` filter: filter first, then sort."
  it('returns nothing when a sorted request spells the category with a capital letter', async () => {
    const ids = await listIds(createApp(), '/products?category=Home&sort=price_desc');
    expect(ids).toEqual([]);
  });

  // "It combines with the `category` filter: filter first, then sort."
  it('sorts the whole catalogue again after a request that was filtered to one category', async () => {
    const app = createApp();
    expect(await listIds(app, '/products?category=home&sort=price_desc')).toEqual(['p-lamp', 'p-soap']);
    expect(await listIds(app, '/products?sort=price_asc')).toEqual([
      'p-pen',
      'p-soap',
      'p-book',
      'p-rice',
      'p-tea',
      'p-lamp',
    ]);
  });

  // "Without `sort` the order is unchanged."
  it('keeps the seed order on a plain request after a sorted request and a sell out', async () => {
    const app = createApp();
    await listIds(app, '/products?sort=price_desc');
    await addToCart(app, 'token-alice', 'p-lamp', 5);
    await placeOrder(app, 'token-alice');
    expect(await listStock(app, '/products')).toEqual([
      ['p-tea', 40],
      ['p-rice', 25],
      ['p-soap', 100],
      ['p-lamp', 0],
      ['p-book', 60],
      ['p-pen', 200],
    ]);
  });
});
