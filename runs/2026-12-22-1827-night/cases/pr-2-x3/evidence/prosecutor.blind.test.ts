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

interface CartBody {
  lines: { productId: string; name: string; quantity: number; unitPaise: number; linePaise: number }[];
  subtotalPaise: number;
  discountPaise: number;
  totalPaise: number;
  coupon: string | null;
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
  expect(reply.body.products).toEqual(products);
}

async function addToCart(app: App, token: string, productId: string, quantity: number): Promise<void> {
  const reply = await send<CartBody>(app, 'POST', '/cart/items', token, { productId, quantity });
  expect(reply.status).toBe(200);
}

async function expectOk(app: App, path: string, expected: unknown): Promise<void> {
  const reply = await send<unknown>(app, 'GET', path, 'token-alice');
  expect(reply.status).toBe(200);
  expect(reply.body).toEqual(expected);
}

describe('category filter cross-examination', () => {
  // "A category no product has returns `200` with an empty `products` list."
  it('treats words and digits that look like no value as ordinary unknown categories', async () => {
    const app = createApp();
    for (const category of ['0', 'false', 'null', 'undefined', 'all']) {
      await expectProducts(app, `/products?category=${category}`, []);
    }
  });

  // "A category no product has returns `200` with an empty `products` list."
  it('treats extra equals signs as part of an unknown category', async () => {
    const app = createApp();
    for (const query of ['category==', 'category==home', 'category=home=']) {
      await expectProducts(app, `/products?${query}`, []);
    }
  });

  // "Without the parameter the response is unchanged."
  it('lists the whole catalogue for a bare question mark or a value with no parameter name', async () => {
    const app = createApp();
    for (const path of ['/products?', '/products?&', '/products?=home', '/products?=']) {
      await expectProducts(app, path, [TEA, RICE, SOAP, LAMP, BOOK, PEN]);
    }
  });

  // "`GET /products?category=home` returns only products whose category is exactly `home` (case-sensitive), in the usual seed order."
  it('shows the remaining home stock and keeps the cart after an order is refused for lack of stock', async () => {
    const app = createApp();
    await addToCart(app, 'token-alice', 'p-lamp', 5);
    await addToCart(app, 'token-bob', 'p-lamp', 1);
    const placed = await send<unknown>(app, 'POST', '/orders', 'token-bob');
    expect(placed.status).toBe(201);
    const refused = await send<ErrorBody>(app, 'POST', '/orders', 'token-alice');
    expect(refused.status).toBe(409);
    expect(refused.body.error.code).toBe('out_of_stock');

    await expectProducts(app, '/products?category=home', [SOAP, { ...LAMP, stock: 4 }]);
    const cart = await send<CartBody>(app, 'GET', '/cart', 'token-alice');
    expect(cart.body.lines).toEqual([
      { productId: 'p-lamp', name: 'Desk Lamp', quantity: 5, unitPaise: 129900, linePaise: 649500 },
    ]);
    expect(cart.body.totalPaise).toBe(649500);
  });

  // "`GET /products?category=home` returns only products whose category is exactly `home` (case-sensitive), in the usual seed order."
  it('lists home products at full price while a coupon stays on the cart', async () => {
    const app = createApp();
    await addToCart(app, 'token-alice', 'p-lamp', 1);
    await addToCart(app, 'token-alice', 'p-soap', 2);
    const applied = await send<CartBody>(app, 'POST', '/cart/coupon', 'token-alice', { code: 'WELCOME10' });
    expect(applied.status).toBe(200);

    await expectProducts(app, '/products?category=home', [SOAP, LAMP]);
    const cart = await send<CartBody>(app, 'GET', '/cart', 'token-alice');
    expect(cart.body.coupon).toBe('WELCOME10');
    expect(cart.body.subtotalPaise).toBe(138900);
    expect(cart.body.discountPaise).toBe(13890);
    expect(cart.body.totalPaise).toBe(125010);
  });

  // "An empty value (`?category=`) gives `422 invalid_input`."
  it('applies the empty category rule to the product list only and not to other routes', async () => {
    const app = createApp();
    await expectOk(app, '/products/p-tea?category=', TEA);
    await expectOk(app, '/cart?category=', {
      lines: [],
      subtotalPaise: 0,
      discountPaise: 0,
      totalPaise: 0,
      coupon: null,
    });
    await expectOk(app, '/orders?category=', { orders: [] });
    await expectOk(app, '/account?category=', {
      id: 'alice',
      role: 'customer',
      name: 'Alice',
      email: 'alice@example.com',
    });
    const posted = await send<ErrorBody>(app, 'POST', '/products?category=');
    expect(posted.status).toBe(404);
    expect(posted.body.error.code).toBe('not_found');
  });
});
