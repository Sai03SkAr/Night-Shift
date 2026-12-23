import { describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.ts';

type App = ReturnType<typeof createApp>;

interface Reply<T> {
  status: number;
  body: T;
}

interface ReportBody {
  threshold: number;
  products: { id: string; name: string; stock: number }[];
}

interface ErrorBody {
  error: { code: string };
}

interface ProductsBody {
  products: { id: string; stock: number }[];
}

interface CartBody {
  lines: { productId: string; quantity: number }[];
}

const REPORT = '/admin/reports/low-stock';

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

function report(app: App, query = ''): Promise<Reply<ReportBody>> {
  return send<ReportBody>(app, 'GET', REPORT + query, 'token-admin');
}

async function addToCart(app: App, productId: string, quantity: number): Promise<void> {
  const added = await send(app, 'POST', '/cart/items', 'token-alice', { productId, quantity });
  expect(added.status).toBe(200);
}

async function buy(app: App, productId: string, quantity: number): Promise<void> {
  await addToCart(app, productId, quantity);
  const order = await send(app, 'POST', '/orders', 'token-alice');
  expect(order.status).toBe(201);
}

async function listedIds(app: App, query: string): Promise<string[]> {
  const reply = await report(app, query);
  expect(reply.status).toBe(200);
  return reply.body.products.map((product) => product.id).sort();
}

describe('low-stock report', () => {
  // "`GET /admin/reports/low-stock` returns `200 { "threshold": n, "products": [{ "id", "name", "stock" }] }`."
  it('returns the threshold and only id, name and stock, leaving stock and carts as they were', async () => {
    const app = createApp();
    await addToCart(app, 'p-lamp', 2);

    const reply = await report(app);
    expect(reply.status).toBe(200);
    expect(reply.body).toEqual({ threshold: 10, products: [{ id: 'p-lamp', name: 'Desk Lamp', stock: 5 }] });

    const catalogue = await send<ProductsBody>(app, 'GET', '/products');
    expect(catalogue.body.products.map((product) => product.stock)).toEqual([40, 25, 100, 5, 60, 200]);
    const cart = await send<CartBody>(app, 'GET', '/cart', 'token-alice');
    expect(cart.body.lines.map((line) => [line.productId, line.quantity])).toEqual([['p-lamp', 2]]);
  });

  // "It lists products whose stock is less than or equal to the threshold."
  it('includes a product whose stock equals the threshold and leaves it out one below', async () => {
    const app = createApp();

    expect(await listedIds(app, '?threshold=25')).toEqual(['p-lamp', 'p-rice']);
    expect(await listedIds(app, '?threshold=24')).toEqual(['p-lamp']);
    expect(await listedIds(app, '?threshold=5')).toEqual(['p-lamp']);
    expect(await listedIds(app, '?threshold=4')).toEqual([]);
  });

  // "The threshold defaults to 10."
  it('uses a threshold of 10 when none is given, listing stock 10 but not stock 11', async () => {
    const app = createApp();
    await buy(app, 'p-rice', 15);
    await buy(app, 'p-tea', 29);

    const reply = await report(app);
    expect(reply.status).toBe(200);
    expect(reply.body.threshold).toBe(10);
    expect(reply.body.products.map((product) => [product.id, product.stock])).toEqual([
      ['p-lamp', 5],
      ['p-rice', 10],
    ]);
  });

  // "`?threshold=n` accepts an integer from 0 to 1000; anything else gives `422 invalid_input`."
  it('accepts a threshold of 0 and lists a sold-out product', async () => {
    const app = createApp();
    await buy(app, 'p-lamp', 5);

    const reply = await report(app, '?threshold=0');
    expect(reply.status).toBe(200);
    expect(reply.body).toEqual({ threshold: 0, products: [{ id: 'p-lamp', name: 'Desk Lamp', stock: 0 }] });
  });

  // "`?threshold=n` accepts an integer from 0 to 1000; anything else gives `422 invalid_input`."
  it('accepts a threshold of 1000 and lists every product', async () => {
    const app = createApp();

    const reply = await report(app, '?threshold=1000');
    expect(reply.status).toBe(200);
    expect(reply.body.threshold).toBe(1000);
    expect(reply.body.products.map((product) => product.id).sort()).toEqual([
      'p-book',
      'p-lamp',
      'p-pen',
      'p-rice',
      'p-soap',
      'p-tea',
    ]);
  });

  // "`?threshold=n` accepts an integer from 0 to 1000; anything else gives `422 invalid_input`."
  it('rejects thresholds that are out of range or not integers', async () => {
    const app = createApp();

    for (const value of ['-1', '1001', '1.5', 'abc', '10abc', '']) {
      const reply = await send<ErrorBody>(app, 'GET', `${REPORT}?threshold=${value}`, 'token-admin');
      expect([value, reply.status, reply.body.error.code]).toEqual([value, 422, 'invalid_input']);
    }
  });

  // "Products are ordered by stock, lowest first; equal stock is ordered by product id, A to Z."
  it('orders products by lowest stock first and breaks ties by product id', async () => {
    const app = createApp();
    await buy(app, 'p-tea', 37);
    await buy(app, 'p-rice', 20);

    const reply = await report(app, '?threshold=60');
    expect(reply.status).toBe(200);
    expect(reply.body.products.map((product) => [product.id, product.stock])).toEqual([
      ['p-tea', 3],
      ['p-lamp', 5],
      ['p-rice', 5],
      ['p-book', 60],
    ]);
  });

  // "Admin only: customers get `403 forbidden`, no token gives `401 unauthenticated`."
  it('refuses customers with 403 and callers without a token with 401', async () => {
    const app = createApp();

    for (const token of ['token-alice', 'token-bob']) {
      const refused = await send<ErrorBody>(app, 'GET', REPORT, token);
      expect([refused.status, refused.body.error.code]).toEqual([403, 'forbidden']);
    }
    const anonymous = await send<ErrorBody>(app, 'GET', REPORT);
    expect([anonymous.status, anonymous.body.error.code]).toEqual([401, 'unauthenticated']);
  });
});
