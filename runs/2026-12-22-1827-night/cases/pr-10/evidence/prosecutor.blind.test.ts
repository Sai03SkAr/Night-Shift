import { describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.ts';

type App = ReturnType<typeof createApp>;

interface Reply<T> {
  status: number;
  body: T;
}

interface ProductRow {
  id: string;
  name: string;
  stock: number;
}

interface ReportBody {
  threshold: number;
  products: ProductRow[];
}

interface ErrorBody {
  error: { code: string };
}

const REPORT = '/admin/reports/low-stock';

const LAMP: ProductRow = { id: 'p-lamp', name: 'Desk Lamp', stock: 5 };
const RICE: ProductRow = { id: 'p-rice', name: 'Basmati Rice', stock: 25 };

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

async function buy(app: App, productId: string, quantity: number): Promise<void> {
  const added = await send(app, 'POST', '/cart/items', 'token-alice', { productId, quantity });
  expect(added.status).toBe(200);
  const order = await send(app, 'POST', '/orders', 'token-alice');
  expect(order.status).toBe(201);
}

function ids(body: ReportBody): string[] {
  return body.products.map((product) => product.id);
}

async function expectError(app: App, path: string, token: string | undefined, status: number, code: string): Promise<void> {
  const reply = await send<ErrorBody>(app, 'GET', path, token);
  expect(reply.status, path).toBe(status);
  expect(reply.body.error.code, path).toBe(code);
}

describe('low-stock report for admins', () => {
  // "`GET /admin/reports/low-stock` returns `200 { "threshold": n, "products": [{ "id", "name", "stock" }] }`."
  it('returns the threshold and only the id, name and stock of each listed product', async () => {
    const reply = await report(createApp(), '?threshold=25');
    expect(reply.status).toBe(200);
    expect(reply.body).toEqual({ threshold: 25, products: [LAMP, RICE] });
  });

  // "It lists products whose stock is less than or equal to the threshold."
  it('includes a product whose stock equals the threshold and leaves out one that is one above it', async () => {
    const app = createApp();
    const atLimit = await report(app, '?threshold=5');
    expect(atLimit.body.products).toEqual([LAMP]);
    const belowLimit = await report(app, '?threshold=4');
    expect(belowLimit.status).toBe(200);
    expect(belowLimit.body).toEqual({ threshold: 4, products: [] });
  });

  // "The threshold defaults to 10."
  it('uses a threshold of 10 when none is given, listing stock 10 but not stock 11', async () => {
    const app = createApp();
    await buy(app, 'p-rice', 15);
    await buy(app, 'p-tea', 29);
    const reply = await report(app);
    expect(reply.status).toBe(200);
    expect(reply.body).toEqual({ threshold: 10, products: [LAMP, { ...RICE, stock: 10 }] });
  });

  // "`?threshold=n` accepts an integer from 0 to 1000; anything else gives `422 invalid_input`."
  it('accepts the lowest threshold 0 and the highest threshold 1000', async () => {
    const app = createApp();
    await buy(app, 'p-lamp', 5);
    const lowest = await report(app, '?threshold=0');
    expect(lowest.status).toBe(200);
    expect(lowest.body).toEqual({ threshold: 0, products: [{ ...LAMP, stock: 0 }] });
    const highest = await report(app, '?threshold=1000');
    expect(highest.status).toBe(200);
    expect(highest.body.threshold).toBe(1000);
    expect(highest.body.products).toHaveLength(6);
  });

  // "`?threshold=n` accepts an integer from 0 to 1000; anything else gives `422 invalid_input`."
  it('refuses a threshold that is out of range or not an integer', async () => {
    const app = createApp();
    for (const value of ['-1', '1001', '1.5', 'abc', '10abc', '']) {
      await expectError(app, `${REPORT}?threshold=${value}`, 'token-admin', 422, 'invalid_input');
    }
  });

  // "Products are ordered by stock, lowest first; equal stock is ordered by product id, A to Z."
  it('lists products from the lowest stock to the highest', async () => {
    const reply = await report(createApp(), '?threshold=1000');
    expect(reply.status).toBe(200);
    expect(ids(reply.body)).toEqual(['p-lamp', 'p-rice', 'p-tea', 'p-book', 'p-soap', 'p-pen']);
  });

  // "Products are ordered by stock, lowest first; equal stock is ordered by product id, A to Z."
  it('orders products with equal stock by product id from A to Z', async () => {
    const app = createApp();
    await buy(app, 'p-tea', 35);
    await buy(app, 'p-rice', 20);
    const reply = await report(app, '?threshold=5');
    expect(reply.status).toBe(200);
    expect(ids(reply.body)).toEqual(['p-lamp', 'p-rice', 'p-tea']);
  });

  // "Admin only: customers get `403 forbidden`, no token gives `401 unauthenticated`."
  it('forbids both customers from reading the report, whatever threshold they send', async () => {
    const app = createApp();
    for (const token of ['token-alice', 'token-bob']) {
      await expectError(app, REPORT, token, 403, 'forbidden');
      await expectError(app, `${REPORT}?threshold=abc`, token, 403, 'forbidden');
    }
  });

  // "Admin only: customers get `403 forbidden`, no token gives `401 unauthenticated`."
  it('asks a caller without a token to authenticate', async () => {
    const app = createApp();
    await expectError(app, REPORT, undefined, 401, 'unauthenticated');
    await expectError(app, `${REPORT}?threshold=abc`, undefined, 401, 'unauthenticated');
  });

  // "`GET /admin/reports/low-stock` returns `200 { "threshold": n, "products": [{ "id", "name", "stock" }] }`."
  it('reports current stock without changing the stock or a customer cart', async () => {
    const app = createApp();
    await send(app, 'POST', '/cart/items', 'token-bob', { productId: 'p-lamp', quantity: 2 });
    const cartBefore = await send(app, 'GET', '/cart', 'token-bob');
    const productsBefore = await send(app, 'GET', '/products');
    const reply = await report(app);
    expect(reply.status).toBe(200);
    expect(reply.body.products).toEqual([LAMP]);
    const cartAfter = await send(app, 'GET', '/cart', 'token-bob');
    const productsAfter = await send(app, 'GET', '/products');
    expect(cartAfter.body).toEqual(cartBefore.body);
    expect(productsAfter.body).toEqual(productsBefore.body);
  });
});
