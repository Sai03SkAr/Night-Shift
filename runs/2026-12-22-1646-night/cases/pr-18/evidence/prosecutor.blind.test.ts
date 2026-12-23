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

interface Line {
  productId: string;
  name: string;
  quantity: number;
  unitPaise: number;
  linePaise: number;
}

interface Totals {
  lines: Line[];
  subtotalPaise: number;
  discountPaise: number;
  totalPaise: number;
}

interface Cart extends Totals {
  coupon: string | null;
}

interface Order extends Totals {
  id: string;
  status: string;
}

interface ErrorBody {
  error: { code: string };
}

const TEA: Product = { id: 'p-tea', name: 'Assam Tea', category: 'grocery', pricePaise: 25000, stock: 40 };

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

function setPrice<T>(app: App, id: string, body: unknown, token = 'token-admin'): Promise<Reply<T>> {
  return send<T>(app, 'PATCH', `/admin/products/${id}/price`, token, body);
}

async function changePrice(app: App, id: string, pricePaise: number): Promise<void> {
  const reply = await setPrice<Product>(app, id, { pricePaise });
  expect(reply.status).toBe(200);
}

async function addToCart(app: App, token: string, productId: string, quantity: number): Promise<void> {
  const reply = await send<Cart>(app, 'POST', '/cart/items', token, { productId, quantity });
  expect(reply.status).toBe(200);
}

async function readCart(app: App, token: string): Promise<Cart> {
  const reply = await send<Cart>(app, 'GET', '/cart', token);
  expect(reply.status).toBe(200);
  return reply.body;
}

async function readProducts(app: App): Promise<Product[]> {
  const reply = await send<{ products: Product[] }>(app, 'GET', '/products');
  expect(reply.status).toBe(200);
  return reply.body.products;
}

async function readProduct(app: App, id: string): Promise<Product> {
  const reply = await send<Product>(app, 'GET', `/products/${id}`);
  expect(reply.status).toBe(200);
  return reply.body;
}

async function expectTeaRefused(app: App, body: unknown): Promise<void> {
  const reply = await setPrice<ErrorBody>(app, 'p-tea', body);
  expect(reply.status).toBe(422);
  expect(reply.body.error.code).toBe('invalid_input');
  expect(await readProduct(app, 'p-tea')).toEqual(TEA);
}

describe('admins can change a product price', () => {
  // "`PATCH /admin/products/:id/price` with `{ "pricePaise": n }` sets the price and returns `200` with the product."
  it('sets the new price, returns the product and leaves every other product alone', async () => {
    const app = createApp();
    const before = await readProducts(app);
    const reply = await setPrice<Product>(app, 'p-tea', { pricePaise: 31000 });
    expect(reply.status).toBe(200);
    expect(reply.body).toEqual({ ...TEA, pricePaise: 31000 });
    const expected = before.map((product) => (product.id === 'p-tea' ? { ...product, pricePaise: 31000 } : product));
    expect(await readProducts(app)).toEqual(expected);
  });

  // "`pricePaise` is an integer from 1 to 10000000."
  it('accepts the lowest price of 1 and the highest price of 10000000', async () => {
    const app = createApp();
    for (const pricePaise of [1, 10000000]) {
      const reply = await setPrice<Product>(app, 'p-tea', { pricePaise });
      expect(reply.status).toBe(200);
      expect(reply.body.pricePaise).toBe(pricePaise);
      expect(await readProduct(app, 'p-tea')).toEqual({ ...TEA, pricePaise });
    }
  });

  // "Otherwise `422 invalid_input`."
  it('refuses whole numbers just outside the price range and keeps the old price', async () => {
    const app = createApp();
    for (const pricePaise of [0, -1, 10000001]) {
      await expectTeaRefused(app, { pricePaise });
    }
  });

  // "Otherwise `422 invalid_input`."
  it('refuses a price that is missing or not an integer and keeps the old price', async () => {
    const app = createApp();
    for (const body of [{ pricePaise: 1.5 }, { pricePaise: '30000' }, { pricePaise: null }, {}]) {
      await expectTeaRefused(app, body);
    }
  });

  // "An unknown product gives `404 not_found`."
  it('answers not found for an unknown product and changes no product', async () => {
    const app = createApp();
    const before = await readProducts(app);
    const reply = await setPrice<ErrorBody>(app, 'p-nothing', { pricePaise: 100 });
    expect(reply.status).toBe(404);
    expect(reply.body.error.code).toBe('not_found');
    expect(await readProducts(app)).toEqual(before);
  });

  // "Customers get `403 forbidden`."
  it('forbids a customer from changing a price and leaves the price and cart as they were', async () => {
    const app = createApp();
    await addToCart(app, 'token-alice', 'p-tea', 2);
    const reply = await setPrice<ErrorBody>(app, 'p-tea', { pricePaise: 1 }, 'token-alice');
    expect(reply.status).toBe(403);
    expect(reply.body.error.code).toBe('forbidden');
    expect(await readProduct(app, 'p-tea')).toEqual(TEA);
    expect((await readCart(app, 'token-alice')).totalPaise).toBe(50000);
  });

  // "Carts show the new price straight away."
  it('reprices the changed line in every cart straight away without touching other lines or stock', async () => {
    const app = createApp();
    await addToCart(app, 'token-alice', 'p-pen', 3);
    await addToCart(app, 'token-alice', 'p-soap', 1);
    await addToCart(app, 'token-bob', 'p-pen', 2);
    await changePrice(app, 'p-pen', 2500);
    expect(await readCart(app, 'token-alice')).toEqual({
      lines: [
        { productId: 'p-pen', name: 'Gel Pen', quantity: 3, unitPaise: 2500, linePaise: 7500 },
        { productId: 'p-soap', name: 'Neem Soap', quantity: 1, unitPaise: 4500, linePaise: 4500 },
      ],
      subtotalPaise: 12000,
      discountPaise: 0,
      totalPaise: 12000,
      coupon: null,
    });
    expect((await readCart(app, 'token-bob')).totalPaise).toBe(5000);
    expect((await readProduct(app, 'p-pen')).stock).toBe(200);
  });

  // "Carts show the new price straight away."
  it('recomputes a coupon discount from the new price across the coupon minimum', async () => {
    const app = createApp();
    await addToCart(app, 'token-alice', 'p-lamp', 1);
    const applied = await send<Cart>(app, 'POST', '/cart/coupon', 'token-alice', { code: 'FLAT200' });
    expect(applied.status).toBe(200);
    await changePrice(app, 'p-lamp', 99999);
    expect(await readCart(app, 'token-alice')).toMatchObject({ subtotalPaise: 99999, discountPaise: 0, totalPaise: 99999 });
    await changePrice(app, 'p-lamp', 100000);
    expect(await readCart(app, 'token-alice')).toMatchObject({ subtotalPaise: 100000, discountPaise: 20000, totalPaise: 80000 });
  });

  // "Orders already placed keep the price they were placed at."
  it('keeps a placed order and the sales revenue at the old price after a price change', async () => {
    const app = createApp();
    await addToCart(app, 'token-alice', 'p-tea', 2);
    const placed = await send<Order>(app, 'POST', '/orders', 'token-alice');
    expect(placed.status).toBe(201);
    await changePrice(app, 'p-tea', 99000);
    const order = await send<Order>(app, 'GET', `/orders/${placed.body.id}`, 'token-alice');
    expect(order.status).toBe(200);
    expect(order.body).toMatchObject({
      status: 'placed',
      lines: [{ productId: 'p-tea', name: 'Assam Tea', quantity: 2, unitPaise: 25000, linePaise: 50000 }],
      subtotalPaise: 50000,
      discountPaise: 0,
      totalPaise: 50000,
    });
    const sales = await send<{ orders: number; revenuePaise: number }>(app, 'GET', '/admin/reports/sales', 'token-admin');
    expect(sales.body).toEqual({ orders: 1, revenuePaise: 50000 });
    expect((await readProduct(app, 'p-tea')).stock).toBe(38);
  });
});
