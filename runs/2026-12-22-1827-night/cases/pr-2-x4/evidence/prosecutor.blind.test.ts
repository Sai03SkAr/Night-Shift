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

interface ListBody {
  products: Product[];
}

interface CartBody {
  lines: { productId: string; quantity: number }[];
  totalPaise: number;
}

interface OrdersBody {
  orders: CartBody[];
}

interface ErrorBody {
  error: { code: string };
}

function product(id: string, name: string, category: string, pricePaise: number, stock: number): Product {
  return { id, name, category, pricePaise, stock };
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

async function addToCart(app: App, token: string, productId: string, quantity: number): Promise<void> {
  const reply = await send<CartBody>(app, 'POST', '/cart/items', token, { productId, quantity });
  expect(reply.status).toBe(200);
}

async function placeOrder(app: App, token: string, path = '/orders'): Promise<CartBody> {
  const reply = await send<CartBody>(app, 'POST', path, token);
  expect(reply.status).toBe(201);
  return reply.body;
}

async function expectList(app: App, path: string, products: Product[]): Promise<void> {
  const reply = await send<ListBody>(app, 'GET', path);
  expect(reply.status).toBe(200);
  expect(reply.body).toEqual({ products });
}

function quantities(cart: CartBody): [string, number][] {
  return cart.lines.map((line) => [line.productId, line.quantity]);
}

describe('category filter boundaries and combinations', () => {
  // "`GET /products?category=home` returns only products whose category is exactly `home` (case-sensitive), in the usual seed order."
  it('shows reduced stock in the grocery and stationery lists after one order spanning several categories', async () => {
    const app = createApp();
    await addToCart(app, 'token-alice', 'p-pen', 5);
    await addToCart(app, 'token-alice', 'p-lamp', 1);
    await addToCart(app, 'token-alice', 'p-tea', 40);
    await placeOrder(app, 'token-alice');
    await expectList(app, '/products?category=grocery', [
      product('p-tea', 'Assam Tea', 'grocery', 25000, 0),
      product('p-rice', 'Basmati Rice', 'grocery', 18000, 25),
    ]);
    await expectList(app, '/products?category=stationery', [
      product('p-book', 'Notebook', 'stationery', 9900, 60),
      product('p-pen', 'Gel Pen', 'stationery', 2000, 195),
    ]);
  });

  // "`GET /products?category=home` returns only products whose category is exactly `home` (case-sensitive), in the usual seed order."
  it('shows full stock in the home list while two carts hold home products', async () => {
    const app = createApp();
    await addToCart(app, 'token-alice', 'p-lamp', 5);
    await addToCart(app, 'token-bob', 'p-soap', 50);
    await expectList(app, '/products?category=home', [
      product('p-soap', 'Neem Soap', 'home', 4500, 100),
      product('p-lamp', 'Desk Lamp', 'home', 129900, 5),
    ]);
    const alice = await send<CartBody>(app, 'GET', '/cart', 'token-alice');
    const bob = await send<CartBody>(app, 'GET', '/cart', 'token-bob');
    expect(quantities(alice.body)).toEqual([['p-lamp', 5]]);
    expect(quantities(bob.body)).toEqual([['p-soap', 50]]);
  });

  // "`GET /products?category=home` returns only products whose category is exactly `home` (case-sensitive), in the usual seed order."
  it('does not filter carts, orders or a single product when they carry a category parameter', async () => {
    const app = createApp();
    const both: [string, number][] = [
      ['p-tea', 1],
      ['p-soap', 1],
    ];
    await addToCart(app, 'token-alice', 'p-tea', 1);
    await addToCart(app, 'token-alice', 'p-soap', 1);

    const cart = await send<CartBody>(app, 'GET', '/cart?category=home', 'token-alice');
    expect(cart.status).toBe(200);
    expect(quantities(cart.body)).toEqual(both);

    const order = await placeOrder(app, 'token-alice', '/orders?category=home');
    expect(quantities(order)).toEqual(both);
    expect(order.totalPaise).toBe(29500);

    const orders = await send<OrdersBody>(app, 'GET', '/orders?category=stationery', 'token-alice');
    expect(orders.status).toBe(200);
    expect(orders.body.orders.map(quantities)).toEqual([both]);

    const tea = await send<Product>(app, 'GET', '/products/p-tea?category=home');
    expect(tea.status).toBe(200);
    expect(tea.body).toEqual(product('p-tea', 'Assam Tea', 'grocery', 25000, 39));
  });

  // "A category no product has returns `200` with an empty `products` list."
  it('answers near misses of the grocery and stationery names with an empty list', async () => {
    const app = createApp();
    const nearMisses = ['Grocery', 'grocer', 'grocerys', 'stationary', 'stationer', 'stationery%20', '%20grocery'];
    for (const value of nearMisses) {
      await expectList(app, `/products?category=${value}`, []);
    }
  });

  // "Without the parameter the response is unchanged."
  it('lists every product with current stock after an empty category has been refused', async () => {
    const app = createApp();
    await addToCart(app, 'token-bob', 'p-lamp', 2);
    await placeOrder(app, 'token-bob');
    const refused = await send<ErrorBody>(app, 'GET', '/products?category=');
    expect(refused.status).toBe(422);
    expect(refused.body.error.code).toBe('invalid_input');
    await expectList(app, '/products', [
      product('p-tea', 'Assam Tea', 'grocery', 25000, 40),
      product('p-rice', 'Basmati Rice', 'grocery', 18000, 25),
      product('p-soap', 'Neem Soap', 'home', 4500, 100),
      product('p-lamp', 'Desk Lamp', 'home', 129900, 3),
      product('p-book', 'Notebook', 'stationery', 9900, 60),
      product('p-pen', 'Gel Pen', 'stationery', 2000, 200),
    ]);
  });
});
