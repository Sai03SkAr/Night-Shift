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

interface ProductList {
  products: Product[];
}

interface CartLine {
  productId: string;
  name: string;
  quantity: number;
  unitPaise: number;
  linePaise: number;
}

interface CartBody {
  lines: CartLine[];
  subtotalPaise: number;
  discountPaise: number;
  totalPaise: number;
  coupon: string | null;
}

interface OrderBody {
  id: string;
  customer: string;
  status: string;
  lines: CartLine[];
  subtotalPaise: number;
  discountPaise: number;
  totalPaise: number;
  createdAt: string;
}

interface ErrorBody {
  error: { code: string };
}

const SEED_PRODUCTS: Product[] = [
  { id: 'p-tea', name: 'Assam Tea', category: 'grocery', pricePaise: 25000, stock: 40 },
  { id: 'p-rice', name: 'Basmati Rice', category: 'grocery', pricePaise: 18000, stock: 25 },
  { id: 'p-soap', name: 'Neem Soap', category: 'home', pricePaise: 4500, stock: 100 },
  { id: 'p-lamp', name: 'Desk Lamp', category: 'home', pricePaise: 129900, stock: 5 },
  { id: 'p-book', name: 'Notebook', category: 'stationery', pricePaise: 9900, stock: 60 },
  { id: 'p-pen', name: 'Gel Pen', category: 'stationery', pricePaise: 2000, stock: 200 },
];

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

function setPrice<T>(app: App, productId: string, body: unknown, token = 'token-admin'): Promise<Reply<T>> {
  const path = '/admin/products/' + productId + '/price';
  return send<T>(app, 'PATCH', path, token, body);
}

async function expectCatalogue(app: App, expected: Product[]): Promise<void> {
  const list = await send<ProductList>(app, 'GET', '/products');
  expect(list.status).toBe(200);
  expect(list.body.products).toEqual(expected);
}

async function expectRefusal(app: App, reply: Reply<ErrorBody>, status: number, code: string): Promise<void> {
  expect(reply.status).toBe(status);
  expect(reply.body.error.code).toBe(code);
  await expectCatalogue(app, SEED_PRODUCTS);
}

async function addToCart(app: App, token: string, productId: string, quantity: number): Promise<void> {
  const added = await send<CartBody>(app, 'POST', '/cart/items', token, { productId, quantity });
  expect(added.status).toBe(200);
}

async function applyWelcomeCoupon(app: App, token: string): Promise<void> {
  const applied = await send<CartBody>(app, 'POST', '/cart/coupon', token, { code: 'WELCOME10' });
  expect(applied.status).toBe(200);
}

function line(productId: string, name: string, quantity: number, unitPaise: number): CartLine {
  return { productId, name, quantity, unitPaise, linePaise: unitPaise * quantity };
}

describe('admin price change', () => {
  // "`PATCH /admin/products/:id/price` with `{ "pricePaise": n }` sets the price and returns `200` with the product."
  it('sets the price of one product, returns that product and leaves stock and other products alone', async () => {
    const app = createApp();
    const tea: Product = { id: 'p-tea', name: 'Assam Tea', category: 'grocery', pricePaise: 27500, stock: 40 };

    const changed = await setPrice<Product>(app, 'p-tea', { pricePaise: 27500 });
    expect(changed.status).toBe(200);
    expect(changed.body).toEqual(tea);

    const single = await send<Product>(app, 'GET', '/products/p-tea');
    expect(single.status).toBe(200);
    expect(single.body).toEqual(tea);
    await expectCatalogue(app, [tea, ...SEED_PRODUCTS.slice(1)]);
  });

  // "`pricePaise` is an integer from 1 to 10000000."
  it('accepts the lowest price of 1 paisa and the highest price of 10000000 paise', async () => {
    const app = createApp();

    for (const pricePaise of [1, 10000000]) {
      const changed = await setPrice<Product>(app, 'p-soap', { pricePaise });
      expect(changed.status).toBe(200);
      expect(changed.body.pricePaise).toBe(pricePaise);
      const stored = await send<Product>(app, 'GET', '/products/p-soap');
      expect(stored.body.pricePaise).toBe(pricePaise);
      expect(stored.body.stock).toBe(100);
    }
  });

  // "Otherwise `422 invalid_input`."
  it('refuses a price that is out of range, not an integer or missing and keeps the old price', async () => {
    const app = createApp();
    const badBodies = [
      { pricePaise: 0 },
      { pricePaise: -1 },
      { pricePaise: 10000001 },
      { pricePaise: 1.5 },
      { pricePaise: '5000' },
      { pricePaise: null },
      {},
    ];

    for (const body of badBodies) {
      const reply = await setPrice<ErrorBody>(app, 'p-soap', body);
      await expectRefusal(app, reply, 422, 'invalid_input');
    }
  });

  // "An unknown product gives `404 not_found`."
  it('answers not found for an unknown product and changes no product', async () => {
    const app = createApp();
    const reply = await setPrice<ErrorBody>(app, 'p-ghost', { pricePaise: 5000 });
    await expectRefusal(app, reply, 404, 'not_found');
  });

  // "Customers get `403 forbidden`."
  it('forbids every customer from changing a price and keeps the old price', async () => {
    const app = createApp();

    for (const token of ['token-alice', 'token-bob']) {
      const reply = await setPrice<ErrorBody>(app, 'p-lamp', { pricePaise: 1 }, token);
      await expectRefusal(app, reply, 403, 'forbidden');
    }
  });

  // "Carts show the new price straight away."
  it('shows the new price in every cart that already holds the product without changing quantities', async () => {
    const app = createApp();
    await addToCart(app, 'token-alice', 'p-tea', 2);
    await addToCart(app, 'token-alice', 'p-pen', 3);
    await applyWelcomeCoupon(app, 'token-alice');
    await addToCart(app, 'token-bob', 'p-tea', 1);
    await addToCart(app, 'token-bob', 'p-soap', 2);

    const changed = await setPrice<Product>(app, 'p-tea', { pricePaise: 31000 });
    expect(changed.status).toBe(200);

    const alice = await send<CartBody>(app, 'GET', '/cart', 'token-alice');
    expect(alice.body).toEqual({
      lines: [line('p-tea', 'Assam Tea', 2, 31000), line('p-pen', 'Gel Pen', 3, 2000)],
      subtotalPaise: 68000,
      discountPaise: 6800,
      totalPaise: 61200,
      coupon: 'WELCOME10',
    });
    const bob = await send<CartBody>(app, 'GET', '/cart', 'token-bob');
    expect(bob.body).toEqual({
      lines: [line('p-tea', 'Assam Tea', 1, 31000), line('p-soap', 'Neem Soap', 2, 4500)],
      subtotalPaise: 40000,
      discountPaise: 0,
      totalPaise: 40000,
      coupon: null,
    });
  });

  // "Orders already placed keep the price they were placed at."
  it('keeps the old prices and totals on an order placed before the change', async () => {
    const app = createApp({ now: () => new Date('2026-03-04T05:06:07.000Z') });
    await addToCart(app, 'token-alice', 'p-tea', 2);
    await addToCart(app, 'token-alice', 'p-pen', 1);
    await applyWelcomeCoupon(app, 'token-alice');
    const placed = await send<OrderBody>(app, 'POST', '/orders', 'token-alice');
    expect(placed.status).toBe(201);

    const changed = await setPrice<Product>(app, 'p-tea', { pricePaise: 99000 });
    expect(changed.status).toBe(200);
    expect(changed.body.stock).toBe(38);

    const expected: OrderBody = {
      id: 'o-1',
      customer: 'alice',
      status: 'placed',
      lines: [line('p-tea', 'Assam Tea', 2, 25000), line('p-pen', 'Gel Pen', 1, 2000)],
      subtotalPaise: 52000,
      discountPaise: 5200,
      totalPaise: 46800,
      createdAt: '2026-03-04T05:06:07.000Z',
    };
    const order = await send<OrderBody>(app, 'GET', '/orders/o-1', 'token-alice');
    expect(order.status).toBe(200);
    expect(order.body).toEqual(expected);
    const report = await send<{ orders: number; revenuePaise: number }>(app, 'GET', '/admin/reports/sales', 'token-admin');
    expect(report.body).toEqual({ orders: 1, revenuePaise: 46800 });
  });
});
