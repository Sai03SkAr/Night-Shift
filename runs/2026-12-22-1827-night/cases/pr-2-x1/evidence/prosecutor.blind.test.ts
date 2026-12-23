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

interface Reply<T> {
  status: number;
  body: T;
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

async function send<T>(app: App, method: string, path: string, body?: unknown): Promise<Reply<T>> {
  const headers: Record<string, string> = { Authorization: 'Bearer token-alice' };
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
  expect(reply.body.products).toEqual(products);
}

async function placeOrder(app: App, productId: string, quantity: number): Promise<void> {
  const added = await send(app, 'POST', '/cart/items', { productId, quantity });
  expect(added.status).toBe(200);
  const order = await send(app, 'POST', '/orders');
  expect(order.status).toBe(201);
}

describe('GET /products category filter, cross-examination', () => {
  // "`GET /products?category=home` returns only products whose category is exactly `home` (case-sensitive), in the usual seed order."
  it('keeps a sold out product in its category list at its seed position', async () => {
    const app = createApp();
    await placeOrder(app, 'p-lamp', 5);
    await expectProducts(app, '/products?category=home', [SOAP, { ...LAMP, stock: 0 }]);
  });

  // "`GET /products?category=home` returns only products whose category is exactly `home` (case-sensitive), in the usual seed order."
  it('keeps seed order in a category list after an order is refunded', async () => {
    const app = createApp();
    await placeOrder(app, 'p-pen', 3);
    await expectProducts(app, '/products?category=stationery', [BOOK, { ...PEN, stock: 197 }]);
    const refund = await send(app, 'POST', '/orders/o-1/refund');
    expect(refund.status).toBe(200);
    await expectProducts(app, '/products?category=stationery', [BOOK, PEN]);
  });

  // "`GET /products?category=home` returns only products whose category is exactly `home` (case-sensitive), in the usual seed order."
  it('matches home when one of its letters is percent encoded', async () => {
    await expectProducts(createApp(), '/products?category=h%6Fme', [SOAP, LAMP]);
  });

  // "A category no product has returns `200` with an empty `products` list."
  it('treats a lone space or a single letter as an unknown category rather than an empty one', async () => {
    const app = createApp();
    await expectProducts(app, '/products?category=%20', []);
    await expectProducts(app, '/products?category=+', []);
    await expectProducts(app, '/products?category=h', []);
  });

  // "A category no product has returns `200` with an empty `products` list."
  it('returns nothing for a list of categories, a product id or a product name', async () => {
    const app = createApp();
    await expectProducts(app, '/products?category=home,grocery', []);
    await expectProducts(app, '/products?category=p-soap', []);
    await expectProducts(app, '/products?category=Neem%20Soap', []);
  });

  // "An empty value (`?category=`) gives `422 invalid_input`."
  it('rejects a category parameter written without an equals sign as empty', async () => {
    const reply = await send<ErrorBody>(createApp(), 'GET', '/products?category');
    expect(reply.status).toBe(422);
    expect(reply.body.error.code).toBe('invalid_input');
  });

  // "Without the parameter the response is unchanged."
  it('lists every product when only differently named parameters are sent', async () => {
    const app = createApp();
    const everything = [TEA, RICE, SOAP, LAMP, BOOK, PEN];
    await expectProducts(app, '/products?Category=home', everything);
    await expectProducts(app, '/products?categories=home', everything);
    await expectProducts(app, '/products?Category=', everything);
  });

  // "Without the parameter the response is unchanged."
  it('lists the whole catalogue with a sold out product when no category is given after an order', async () => {
    const app = createApp();
    await placeOrder(app, 'p-lamp', 5);
    await expectProducts(app, '/products', [TEA, RICE, SOAP, { ...LAMP, stock: 0 }, BOOK, PEN]);
  });
});
