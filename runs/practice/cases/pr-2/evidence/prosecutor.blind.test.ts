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

interface CartBody {
  lines: { productId: string; quantity: number; linePaise: number }[];
  totalPaise: number;
}

interface ErrorBody {
  error: { code: string };
}

interface Reply<T> {
  status: number;
  body: T;
}

const tea: Product = { id: 'p-tea', name: 'Assam Tea', category: 'grocery', pricePaise: 25000, stock: 40 };
const rice: Product = { id: 'p-rice', name: 'Basmati Rice', category: 'grocery', pricePaise: 18000, stock: 25 };
const soap: Product = { id: 'p-soap', name: 'Neem Soap', category: 'home', pricePaise: 4500, stock: 100 };
const lamp: Product = { id: 'p-lamp', name: 'Desk Lamp', category: 'home', pricePaise: 129900, stock: 5 };
const book: Product = { id: 'p-book', name: 'Notebook', category: 'stationery', pricePaise: 9900, stock: 60 };
const pen: Product = { id: 'p-pen', name: 'Gel Pen', category: 'stationery', pricePaise: 2000, stock: 200 };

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

function list(app: App, query: string): Promise<Reply<ProductsBody>> {
  return send<ProductsBody>(app, 'GET', `/products${query}`);
}

async function addToCart(app: App, token: string, productId: string, quantity: number): Promise<void> {
  const added = await send<CartBody>(app, 'POST', '/cart/items', token, { productId, quantity });
  expect(added.status).toBe(200);
}

async function readCart(app: App, token: string): Promise<CartBody> {
  const cart = await send<CartBody>(app, 'GET', '/cart', token);
  expect(cart.status).toBe(200);
  return cart.body;
}

async function expectProducts(app: App, query: string, products: Product[]): Promise<void> {
  const reply = await list(app, query);
  expect(reply.status).toBe(200);
  expect(reply.body.products).toEqual(products);
}

describe('filter products by category', () => {
  // "`GET /products?category=home` returns only products whose category is exactly `home` (case-sensitive), in the usual seed order."
  it('lists only the soap and then the lamp for the home category', async () => {
    await expectProducts(createApp(), '?category=home', [soap, lamp]);
  });

  // "Shoppers want to browse one category at a time."
  it('lets a shopper browse the first and the last seeded categories one at a time', async () => {
    const app = createApp();
    await expectProducts(app, '?category=grocery', [tea, rice]);
    await expectProducts(app, '?category=stationery', [book, pen]);
  });

  // "A category no product has returns `200` with an empty `products` list."
  it('returns an empty list for a category that no product has', async () => {
    await expectProducts(createApp(), '?category=toys', []);
  });

  // "`GET /products?category=home` returns only products whose category is exactly `home` (case-sensitive), in the usual seed order."
  it('matches no product when the category differs from home by case, length or a space', async () => {
    const app = createApp();
    for (const nearMiss of ['Home', 'HOME', 'hom', 'homes', 'home%20', '%20home']) {
      await expectProducts(app, `?category=${nearMiss}`, []);
    }
  });

  // "An empty value (`?category=`) gives `422 invalid_input`."
  it('refuses an empty category value as invalid input', async () => {
    const reply = await send<ErrorBody>(createApp(), 'GET', '/products?category=');
    expect(reply.status).toBe(422);
    expect(reply.body.error.code).toBe('invalid_input');
  });

  // "Without the parameter the response is unchanged."
  it('still lists all six products with current stock when no category is given', async () => {
    const app = createApp();
    await addToCart(app, 'token-bob', 'p-soap', 2);
    const order = await send<{ status: string }>(app, 'POST', '/orders', 'token-bob');
    expect(order.status).toBe(201);
    await expectProducts(app, '', [tea, rice, { ...soap, stock: 98 }, lamp, book, pen]);
  });

  // "Without the parameter the response is unchanged."
  it('leaves stock, both customer carts and single product reads untouched after filtering', async () => {
    const app = createApp();
    await addToCart(app, 'token-alice', 'p-lamp', 2);
    await addToCart(app, 'token-bob', 'p-pen', 3);
    await list(app, '?category=home');
    await list(app, '?category=toys');
    await list(app, '?category=');
    await expectProducts(app, '', [tea, rice, soap, lamp, book, pen]);
    const single = await send<Product>(app, 'GET', '/products/p-lamp');
    expect(single.status).toBe(200);
    expect(single.body).toEqual(lamp);
    const alice = await readCart(app, 'token-alice');
    expect(alice.lines.map((line) => [line.productId, line.quantity, line.linePaise])).toEqual([['p-lamp', 2, 259800]]);
    expect(alice.totalPaise).toBe(259800);
    const bob = await readCart(app, 'token-bob');
    expect(bob.lines.map((line) => [line.productId, line.quantity, line.linePaise])).toEqual([['p-pen', 3, 6000]]);
    expect(bob.totalPaise).toBe(6000);
  });
});
