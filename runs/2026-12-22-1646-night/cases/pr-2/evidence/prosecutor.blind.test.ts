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

async function expectProducts(app: App, path: string, products: Product[]): Promise<void> {
  const reply = await send<ProductsBody>(app, 'GET', path);
  expect(reply.status).toBe(200);
  expect(reply.body).toEqual({ products });
}

async function expectEmptyForEach(queries: string[]): Promise<void> {
  const app = createApp();
  for (const query of queries) {
    await expectProducts(app, '/products?category=' + query, []);
  }
}

describe('filtering products by category', () => {
  // "`GET /products?category=home` returns only products whose category is exactly `home` (case-sensitive), in the usual seed order."
  it('lists only the soap and then the lamp for the home category', async () => {
    await expectProducts(createApp(), '/products?category=home', [SOAP, LAMP]);
  });

  // "`GET /products?category=home` returns only products whose category is exactly `home` (case-sensitive), in the usual seed order."
  it('keeps seed order for the first and last categories in the catalogue', async () => {
    const app = createApp();
    await expectProducts(app, '/products?category=grocery', [TEA, RICE]);
    await expectProducts(app, '/products?category=stationery', [BOOK, PEN]);
  });

  // "`GET /products?category=home` returns only products whose category is exactly `home` (case-sensitive), in the usual seed order."
  it('matches no product when the letter case of the category differs', async () => {
    await expectEmptyForEach(['Home', 'HOME', 'hOme']);
  });

  // "`GET /products?category=home` returns only products whose category is exactly `home` (case-sensitive), in the usual seed order."
  it('matches no product for a shortened, lengthened or space-padded category', async () => {
    await expectEmptyForEach(['hom', 'homes', 'home%20', '%20home']);
  });

  // "A category no product has returns `200` with an empty `products` list."
  it('answers an unknown category with a successful empty list', async () => {
    await expectEmptyForEach(['toys', '%20', 'constructor', '__proto__']);
  });

  // "An empty value (`?category=`) gives `422 invalid_input`."
  it('rejects an empty category value as invalid input', async () => {
    const reply = await send<ErrorBody>(createApp(), 'GET', '/products?category=');
    expect(reply.status).toBe(422);
    expect(reply.body.error.code).toBe('invalid_input');
  });

  // "Without the parameter the response is unchanged."
  it('lists all six seed products without the parameter, even after a filtered request', async () => {
    const app = createApp();
    await expectProducts(app, '/products', SEED);
    await send<ProductsBody>(app, 'GET', '/products?category=home');
    await expectProducts(app, '/products', SEED);
  });

  // "Without the parameter the response is unchanged."
  it('still shows current stock without the parameter after an order is placed', async () => {
    const app = createApp();
    const added = await send(app, 'POST', '/cart/items', 'token-bob', { productId: 'p-lamp', quantity: 2 });
    expect(added.status).toBe(200);
    const order = await send(app, 'POST', '/orders', 'token-bob');
    expect(order.status).toBe(201);
    await expectProducts(app, '/products', [TEA, RICE, SOAP, { ...LAMP, stock: 3 }, BOOK, PEN]);
  });

  // "Without the parameter the response is unchanged."
  it('leaves stock and a shopper cart untouched by browsing a category', async () => {
    const app = createApp();
    await send(app, 'POST', '/cart/items', 'token-alice', { productId: 'p-soap', quantity: 2 });
    const before = await send(app, 'GET', '/cart', 'token-alice');
    await send<ProductsBody>(app, 'GET', '/products?category=home', 'token-alice');
    const after = await send(app, 'GET', '/cart', 'token-alice');
    expect(after).toEqual(before);
    expect(after.body).toMatchObject({ subtotalPaise: 9000, totalPaise: 9000 });
    await expectProducts(app, '/products', SEED);
  });
});
