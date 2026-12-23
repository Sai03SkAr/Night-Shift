import { describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.ts';

type App = ReturnType<typeof createApp>;

interface Reply<T> {
  status: number;
  body: T;
}

interface ProductBody {
  id: string;
  name: string;
  category: string;
  pricePaise: number;
  stock: number;
}

interface LineBody {
  productId: string;
  quantity: number;
  unitPaise: number;
  linePaise: number;
}

interface CartBody {
  lines: LineBody[];
  subtotalPaise: number;
  discountPaise: number;
  totalPaise: number;
  coupon: string | null;
}

interface OrderBody {
  id: string;
  status: string;
  lines: LineBody[];
  totalPaise: number;
}

interface ErrorBody {
  error: { code: string };
}

const ADMIN = 'token-admin';
const ALICE = 'token-alice';
const BOB = 'token-bob';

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

function reprice<T = ProductBody>(app: App, id: string, pricePaise: number, token = ADMIN): Promise<Reply<T>> {
  return send<T>(app, 'PATCH', `/admin/products/${id}/price`, token, { pricePaise });
}

function addToCart(app: App, token: string, productId: string, quantity: number): Promise<Reply<CartBody>> {
  return send<CartBody>(app, 'POST', '/cart/items', token, { productId, quantity });
}

async function readCart(app: App, token: string): Promise<CartBody> {
  const reply = await send<CartBody>(app, 'GET', '/cart', token);
  return reply.body;
}

async function placeOrder(app: App, token: string, productId: string, quantity: number): Promise<OrderBody> {
  await addToCart(app, token, productId, quantity);
  const reply = await send<OrderBody>(app, 'POST', '/orders', token);
  expect(reply.status).toBe(201);
  return reply.body;
}

function amounts(cart: CartBody) {
  const { subtotalPaise, discountPaise, totalPaise, coupon } = cart;
  return { subtotalPaise, discountPaise, totalPaise, coupon };
}

describe('admin price change, cross-examination', () => {
  // "Carts show the new price straight away."
  it('drops and restores the flat coupon as a new price moves a cart across its minimum', async () => {
    const app = createApp();
    await addToCart(app, ALICE, 'p-lamp', 1);
    await send(app, 'POST', '/cart/coupon', ALICE, { code: 'FLAT200' });

    await reprice(app, 'p-lamp', 99999);
    expect(amounts(await readCart(app, ALICE))).toEqual({ subtotalPaise: 99999, discountPaise: 0, totalPaise: 99999, coupon: 'FLAT200' });

    await reprice(app, 'p-lamp', 100000);
    expect(amounts(await readCart(app, ALICE))).toEqual({ subtotalPaise: 100000, discountPaise: 20000, totalPaise: 80000, coupon: 'FLAT200' });
  });

  // "Carts show the new price straight away."
  it('recomputes the percentage coupon from the new price and rounds it down', async () => {
    const app = createApp();
    await addToCart(app, ALICE, 'p-pen', 3);
    await send(app, 'POST', '/cart/coupon', ALICE, { code: 'WELCOME10' });
    await reprice(app, 'p-pen', 333);
    expect(amounts(await readCart(app, ALICE))).toEqual({ subtotalPaise: 999, discountPaise: 99, totalPaise: 900, coupon: 'WELCOME10' });
  });

  // "Carts show the new price straight away."
  it('uses the new price when cart lines are added to or resized after the change', async () => {
    const app = createApp();
    await addToCart(app, ALICE, 'p-pen', 2);
    await reprice(app, 'p-pen', 2500);

    const added = await addToCart(app, ALICE, 'p-pen', 3);
    expect(added.body.lines).toMatchObject([{ productId: 'p-pen', quantity: 5, unitPaise: 2500, linePaise: 12500 }]);
    expect(added.body.totalPaise).toBe(12500);

    const resized = await send<CartBody>(app, 'PATCH', '/cart/items/p-pen', ALICE, { quantity: 4 });
    expect(resized.body.totalPaise).toBe(10000);

    const fresh = await addToCart(app, BOB, 'p-pen', 1);
    expect(fresh.body.totalPaise).toBe(2500);
  });

  // "`PATCH /admin/products/:id/price` with `{ "pricePaise": n }` sets the price and returns `200` with the product."
  it('charges the new price when a cart filled before the change is ordered after it', async () => {
    const app = createApp();
    await addToCart(app, ALICE, 'p-pen', 4);
    const changed = await reprice(app, 'p-pen', 3000);
    expect(changed.status).toBe(200);

    const order = await send<OrderBody>(app, 'POST', '/orders', ALICE);
    expect(order.status).toBe(201);
    expect(order.body.lines).toMatchObject([{ productId: 'p-pen', quantity: 4, unitPaise: 3000, linePaise: 12000 }]);
    expect(order.body.totalPaise).toBe(12000);
  });

  // "`PATCH /admin/products/:id/price` with `{ "pricePaise": n }` sets the price and returns `200` with the product."
  it('returns a sold-out product with its new price and its stock still at zero', async () => {
    const app = createApp();
    await placeOrder(app, BOB, 'p-lamp', 5);
    const changed = await reprice(app, 'p-lamp', 150000);
    expect(changed.status).toBe(200);
    expect(changed.body).toEqual({ id: 'p-lamp', name: 'Desk Lamp', category: 'home', pricePaise: 150000, stock: 0 });
  });

  // "`PATCH /admin/products/:id/price` with `{ "pricePaise": n }` sets the price and returns `200` with the product."
  it('lets the latest of two price changes decide the catalogue price and sort order', async () => {
    const app = createApp();
    await reprice(app, 'p-pen', 1000);
    await reprice(app, 'p-pen', 200000);

    const one = await send<ProductBody>(app, 'GET', '/products/p-pen');
    expect(one.body.pricePaise).toBe(200000);

    const sorted = await send<{ products: ProductBody[] }>(app, 'GET', '/products?sort=price_desc');
    expect(sorted.body.products.map((product) => product.id)).toEqual(['p-pen', 'p-lamp', 'p-tea', 'p-rice', 'p-book', 'p-soap']);
  });

  // "Orders already placed keep the price they were placed at."
  it('keeps the placed price in sales revenue and through a later cancel and refund', async () => {
    const app = createApp({ now: () => new Date('2026-03-04T05:06:07.000Z') });
    const first = await placeOrder(app, ALICE, 'p-lamp', 2);
    const second = await placeOrder(app, BOB, 'p-tea', 1);
    await reprice(app, 'p-lamp', 1);
    await reprice(app, 'p-tea', 10000000);

    const report = await send<{ orders: number; revenuePaise: number }>(app, 'GET', '/admin/reports/sales', ADMIN);
    expect(report.body).toEqual({ orders: 2, revenuePaise: 284800 });

    const cancelled = await send<OrderBody>(app, 'POST', `/orders/${first.id}/cancel`, ALICE);
    expect(cancelled.body).toMatchObject({ status: 'cancelled', totalPaise: 259800, lines: [{ unitPaise: 129900, linePaise: 259800 }] });

    const refunded = await send<OrderBody>(app, 'POST', `/orders/${second.id}/refund`, BOB);
    expect(refunded.body).toMatchObject({ status: 'refunded', totalPaise: 25000, lines: [{ unitPaise: 25000, linePaise: 25000 }] });
  });

  // "Orders already placed keep the price they were placed at."
  it('keeps a different price on each order placed between successive changes', async () => {
    const app = createApp();
    await placeOrder(app, ALICE, 'p-soap', 2);
    await reprice(app, 'p-soap', 5000);
    await placeOrder(app, ALICE, 'p-soap', 2);
    await reprice(app, 'p-soap', 6000);

    const list = await send<{ orders: OrderBody[] }>(app, 'GET', '/orders', ALICE);
    expect(list.body.orders.map((order) => order.totalPaise)).toEqual([9000, 10000]);
    expect(list.body.orders.map((order) => order.lines[0]?.unitPaise)).toEqual([4500, 5000]);
  });

  // "Customers get `403 forbidden`."
  it('forbids a customer even when the product is unknown or the price is out of range', async () => {
    const app = createApp();
    const unknown = await reprice<ErrorBody>(app, 'p-nothing', 100, ALICE);
    const invalid = await reprice<ErrorBody>(app, 'p-pen', 0, BOB);
    for (const reply of [unknown, invalid]) {
      expect(reply.status).toBe(403);
      expect(reply.body.error.code).toBe('forbidden');
    }
  });

  // "Otherwise `422 invalid_input`."
  it('leaves a filled cart at the old total after prices just outside the limits are refused', async () => {
    const app = createApp();
    await addToCart(app, ALICE, 'p-pen', 3);
    for (const pricePaise of [0, -1, 1.5, 10000001]) {
      const reply = await reprice<ErrorBody>(app, 'p-pen', pricePaise);
      expect(reply.status).toBe(422);
      expect(reply.body.error.code).toBe('invalid_input');
    }
    expect((await readCart(app, ALICE)).totalPaise).toBe(6000);
  });
});
