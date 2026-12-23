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

interface Body {
  products?: Product[];
  error?: { code: string };
  id?: string;
}

interface Reply {
  status: number;
  body: Body;
}

async function send(app: App, method: string, path: string, token?: string, body?: unknown): Promise<Reply> {
  const headers: Record<string, string> = {};
  if (token !== undefined) headers['Authorization'] = `Bearer ${token}`;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const response = await app.request(path, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: response.status, body: (await response.json()) as Body };
}

async function addToCart(app: App, token: string, productId: string, quantity: number): Promise<void> {
  const added = await send(app, 'POST', '/cart/items', token, { productId, quantity });
  expect(added.status).toBe(200);
}

async function placeOrder(app: App, token: string): Promise<string> {
  const order = await send(app, 'POST', '/orders', token);
  expect(order.status).toBe(201);
  return order.body.id ?? '';
}

async function expectList(app: App, path: string, products: Product[]): Promise<void> {
  const reply = await send(app, 'GET', path);
  expect(reply.status).toBe(200);
  expect(reply.body).toEqual({ products });
}

async function expectInvalid(app: App, path: string, token?: string): Promise<void> {
  const reply = await send(app, 'GET', path, token);
  expect(reply.status).toBe(422);
  expect(reply.body.error?.code).toBe('invalid_input');
}

function homeProducts(soapStock: number, lampStock: number): Product[] {
  return [
    { id: 'p-soap', name: 'Neem Soap', category: 'home', pricePaise: 4500, stock: soapStock },
    { id: 'p-lamp', name: 'Desk Lamp', category: 'home', pricePaise: 129900, stock: lampStock },
  ];
}

describe('blind cross-examination of the category filter', () => {
  // "`GET /products?category=home` returns only products whose category is exactly `home` (case-sensitive), in the usual seed order."
  it('still lists both home products when every home item is sold out', async () => {
    const app = createApp();
    await addToCart(app, 'token-alice', 'p-soap', 50);
    await addToCart(app, 'token-alice', 'p-lamp', 5);
    await placeOrder(app, 'token-alice');
    await addToCart(app, 'token-bob', 'p-soap', 50);
    await placeOrder(app, 'token-bob');

    await expectList(app, '/products?category=home', homeProducts(0, 0));
  });

  // "`GET /products?category=home` returns only products whose category is exactly `home` (case-sensitive), in the usual seed order."
  it('shows restored stock in the home list after an order is refunded', async () => {
    const app = createApp();
    await addToCart(app, 'token-alice', 'p-lamp', 5);
    const orderId = await placeOrder(app, 'token-alice');
    await expectList(app, '/products?category=home', homeProducts(100, 0));
    const refund = await send(app, 'POST', `/orders/${orderId}/refund`, 'token-alice');
    expect(refund.status).toBe(200);

    await expectList(app, '/products?category=home', homeProducts(100, 5));
  });

  // "`GET /products?category=home` returns only products whose category is exactly `home` (case-sensitive), in the usual seed order."
  it('filters by home when unrelated parameters surround the category', async () => {
    const app = createApp();

    await expectList(app, '/products?ref=mail&category=home', homeProducts(100, 5));
    await expectList(app, '/products?category=home&ref=mail', homeProducts(100, 5));
    await expectList(app, '/products?category=home&', homeProducts(100, 5));
  });

  // "`GET /products?category=home` returns only products whose category is exactly `home` (case-sensitive), in the usual seed order."
  it('leaves carts, orders and sales figures alone when shoppers browse by category', async () => {
    const app = createApp();
    await addToCart(app, 'token-bob', 'p-soap', 3);
    await placeOrder(app, 'token-bob');
    await addToCart(app, 'token-alice', 'p-lamp', 2);
    const readState = async (): Promise<Reply[]> => [
      await send(app, 'GET', '/cart', 'token-alice'),
      await send(app, 'GET', '/orders', 'token-bob'),
      await send(app, 'GET', '/admin/reports/sales', 'token-admin'),
    ];
    const before = await readState();

    await expectList(app, '/products?category=home', homeProducts(97, 5));

    expect(await readState()).toEqual(before);
    expect(before[2]?.body).toEqual({ orders: 1, revenuePaise: 13500 });
  });

  // "A category no product has returns `200` with an empty `products` list."
  it('keeps answering correctly when an unknown category is asked for between home requests', async () => {
    const app = createApp();

    await expectList(app, '/products?category=home', homeProducts(100, 5));
    await expectList(app, '/products?category=garden', []);
    await expectList(app, '/products?category=home', homeProducts(100, 5));
  });

  // "An empty value (`?category=`) gives `422 invalid_input`."
  it('rejects an empty category even when other parameters come with it', async () => {
    const app = createApp();

    await expectInvalid(app, '/products?ref=mail&category=');
    await expectInvalid(app, '/products?category=&ref=mail');
    await expectInvalid(app, '/products?category=&');
  });

  // "An empty value (`?category=`) gives `422 invalid_input`."
  it('rejects an empty category from signed-in shoppers and admins alike', async () => {
    const app = createApp();

    await expectInvalid(app, '/products?category=', 'token-alice');
    await expectInvalid(app, '/products?category=', 'token-admin');
  });
});
