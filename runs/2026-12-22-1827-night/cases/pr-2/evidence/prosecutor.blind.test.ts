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

interface ProductsBody {
  products: Product[];
}

interface ErrorBody {
  error: { code: string };
}

interface CartBody {
  lines: { productId: string; quantity: number; linePaise: number }[];
  totalPaise: number;
}

interface Reply<T> {
  status: number;
  body: T;
}

const TEA: Product = { id: 'p-tea', name: 'Assam Tea', category: 'grocery', pricePaise: 25000, stock: 40 };
const RICE: Product = { id: 'p-rice', name: 'Basmati Rice', category: 'grocery', pricePaise: 18000, stock: 25 };
const SOAP: Product = { id: 'p-soap', name: 'Neem Soap', category: 'home', pricePaise: 4500, stock: 100 };
const LAMP: Product = { id: 'p-lamp', name: 'Desk Lamp', category: 'home', pricePaise: 129900, stock: 5 };
const BOOK: Product = { id: 'p-book', name: 'Notebook', category: 'stationery', pricePaise: 9900, stock: 60 };
const PEN: Product = { id: 'p-pen', name: 'Gel Pen', category: 'stationery', pricePaise: 2000, stock: 200 };
const SEED: Product[] = [TEA, RICE, SOAP, LAMP, BOOK, PEN];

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

async function expectProducts(app: App, path: string, expected: Product[]): Promise<void> {
  const reply = await send<ProductsBody>(app, 'GET', path);
  expect(reply.status).toBe(200);
  expect(reply.body).toEqual({ products: expected });
}

async function addToCart(app: App, token: string, productId: string, quantity: number): Promise<void> {
  const reply = await send<CartBody>(app, 'POST', '/cart/items', token, { productId, quantity });
  expect(reply.status).toBe(200);
}

async function expectSoapCart(app: App, token: string, quantity: number, totalPaise: number): Promise<void> {
  const cart = await send<CartBody>(app, 'GET', '/cart', token);
  expect(cart.status).toBe(200);
  expect(cart.body.lines).toMatchObject([{ productId: 'p-soap', quantity, linePaise: totalPaise }]);
  expect(cart.body.totalPaise).toBe(totalPaise);
}

describe('filter products by category', () => {
  // "`GET /products?category=home` returns only products whose category is exactly `home` (case-sensitive), in the usual seed order."
  it('lists only the home products in seed order', async () => {
    await expectProducts(createApp(), '/products?category=home', [SOAP, LAMP]);
  });

  // "`GET /products?category=home` returns only products whose category is exactly `home` (case-sensitive), in the usual seed order."
  it('does not match home when the case or any character differs', async () => {
    const app = createApp();
    for (const value of ['Home', 'HOME', 'hom', 'homes', '%20home', 'home%20']) {
      await expectProducts(app, `/products?category=${value}`, []);
    }
  });

  // "`GET /products?category=home` returns only products whose category is exactly `home` (case-sensitive), in the usual seed order."
  it('lists each of the other seed categories on its own in seed order', async () => {
    const app = createApp();
    await expectProducts(app, '/products?category=grocery', [TEA, RICE]);
    await expectProducts(app, '/products?category=stationery', [BOOK, PEN]);
  });

  // "A category no product has returns `200` with an empty `products` list."
  it('answers a category that no product has with an empty list', async () => {
    const app = createApp();
    const values = ['toys', 'constructor', '__proto__', 'home,grocery', 'x'.repeat(500)];
    for (const value of values) {
      await expectProducts(app, `/products?category=${value}`, []);
    }
  });

  // "An empty value (`?category=`) gives `422 invalid_input`."
  it('rejects an empty category and leaves the stock and cart as they were', async () => {
    const app = createApp();
    await addToCart(app, 'token-alice', 'p-soap', 2);
    const reply = await send<ErrorBody>(app, 'GET', '/products?category=');
    expect(reply.status).toBe(422);
    expect(reply.body.error.code).toBe('invalid_input');
    await expectProducts(app, '/products', SEED);
    await expectSoapCart(app, 'token-alice', 2, 9000);
  });

  // "`GET /products?category=home` returns only products whose category is exactly `home` (case-sensitive), in the usual seed order."
  it('shows current stock in the home list after an order and keeps another cart intact', async () => {
    const app = createApp();
    await addToCart(app, 'token-bob', 'p-soap', 4);
    await addToCart(app, 'token-alice', 'p-lamp', 2);
    const order = await send<unknown>(app, 'POST', '/orders', 'token-alice');
    expect(order.status).toBe(201);
    await expectProducts(app, '/products?category=home', [SOAP, { ...LAMP, stock: 3 }]);
    await expectSoapCart(app, 'token-bob', 4, 18000);
  });

  // "Without the parameter the response is unchanged."
  it('still lists every product without the parameter, even after a filtered request', async () => {
    const app = createApp();
    await expectProducts(app, '/products', SEED);
    await expectProducts(app, '/products?category=home', [SOAP, LAMP]);
    await expectProducts(app, '/products', SEED);
    await expectProducts(app, '/products?page=2', SEED);
    const single = await send<Product>(app, 'GET', '/products/p-tea');
    expect(single.status).toBe(200);
    expect(single.body).toEqual(TEA);
  });
});
