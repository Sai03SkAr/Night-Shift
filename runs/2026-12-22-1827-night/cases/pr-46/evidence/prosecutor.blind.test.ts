import { describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.ts';

type App = ReturnType<typeof createApp>;

interface Reply<T> {
  status: number;
  body: T;
}

interface ReportBody {
  categories: { category: string; units: number; revenuePaise: number }[];
}

interface ErrorBody {
  error: { code: string };
}

interface OrderBody {
  id: string;
}

type Line = [productId: string, quantity: number];

const REPORT = '/admin/reports/categories';

function newShop(): App {
  return createApp({ now: () => new Date('2026-03-04T05:06:07.000Z') });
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

async function fillCart(app: App, token: string, lines: Line[]): Promise<void> {
  for (const [productId, quantity] of lines) {
    const added = await send(app, 'POST', '/cart/items', token, { productId, quantity });
    expect(added.status).toBe(200);
  }
}

async function applyCoupon(app: App, token: string, code: string): Promise<void> {
  const applied = await send(app, 'POST', '/cart/coupon', token, { code });
  expect(applied.status).toBe(200);
}

async function placeOrder(app: App, token: string, lines: Line[], coupon?: string): Promise<string> {
  await fillCart(app, token, lines);
  if (coupon !== undefined) await applyCoupon(app, token, coupon);
  const order = await send<OrderBody>(app, 'POST', '/orders', token);
  expect(order.status).toBe(201);
  return order.body.id;
}

async function closeOrder(app: App, token: string, orderId: string, action: 'refund' | 'cancel'): Promise<void> {
  const closed = await send(app, 'POST', `/orders/${orderId}/${action}`, token);
  expect(closed.status).toBe(200);
}

async function expectReport(app: App, categories: ReportBody['categories']): Promise<void> {
  const report = await send<ReportBody>(app, 'GET', REPORT, 'token-admin');
  expect(report.status).toBe(200);
  expect(report.body).toEqual({ categories });
}

async function expectRefusal(token: string | undefined, status: number, code: string): Promise<void> {
  const app = newShop();
  await placeOrder(app, 'token-alice', [['p-pen', 1]]);
  const reply = await send<ErrorBody>(app, 'GET', REPORT, token);
  expect(reply.status).toBe(status);
  expect(reply.body.error.code).toBe(code);
}

async function shopState(app: App): Promise<unknown[]> {
  const reads = [
    await send(app, 'GET', '/products'),
    await send(app, 'GET', '/cart', 'token-alice'),
    await send(app, 'GET', '/orders', 'token-bob'),
    await send(app, 'GET', '/admin/reports/sales', 'token-admin'),
  ];
  return reads.map((read) => read.body);
}

describe('sales by category report', () => {
  // "`GET /admin/reports/categories` returns `200 { "categories": [{ "category", "units", "revenuePaise" }] }`, ordered by category name, A to Z."
  it('lists categories alphabetically even when they were sold in reverse order', async () => {
    const app = newShop();
    await placeOrder(app, 'token-alice', [['p-pen', 2]]);
    await placeOrder(app, 'token-bob', [['p-soap', 1]]);
    await placeOrder(app, 'token-alice', [
      ['p-rice', 2],
      ['p-tea', 1],
    ]);
    await expectReport(app, [
      { category: 'grocery', units: 3, revenuePaise: 61000 },
      { category: 'home', units: 1, revenuePaise: 4500 },
      { category: 'stationery', units: 2, revenuePaise: 4000 },
    ]);
  });

  // "Only `placed` orders count."
  it('counts neither refunded orders, cancelled orders nor items still in a cart', async () => {
    const app = newShop();
    await placeOrder(app, 'token-alice', [['p-tea', 1]]);
    const refunded = await placeOrder(app, 'token-bob', [['p-tea', 4]]);
    await closeOrder(app, 'token-bob', refunded, 'refund');
    const cancelled = await placeOrder(app, 'token-alice', [['p-rice', 2]]);
    await closeOrder(app, 'token-alice', cancelled, 'cancel');
    await fillCart(app, 'token-bob', [['p-rice', 3]]);
    await expectReport(app, [{ category: 'grocery', units: 1, revenuePaise: 25000 }]);
  });

  // "Categories with no sales are left out."
  it('shows only the category with a single unit sold when the other sales were undone', async () => {
    const app = newShop();
    const refunded = await placeOrder(app, 'token-bob', [['p-soap', 1]]);
    await closeOrder(app, 'token-bob', refunded, 'refund');
    await placeOrder(app, 'token-alice', [['p-pen', 1]]);
    await expectReport(app, [{ category: 'stationery', units: 1, revenuePaise: 2000 }]);
  });

  // "Categories with no sales are left out."
  it('returns an empty category list for a shop that has sold nothing', async () => {
    await expectReport(newShop(), []);
  });

  // "`revenuePaise` is the sum of `linePaise`, before any coupon discount."
  it('adds up full line totals across orders that used coupons', async () => {
    const app = newShop();
    await placeOrder(
      app,
      'token-alice',
      [
        ['p-lamp', 1],
        ['p-soap', 2],
      ],
      'FLAT200',
    );
    await placeOrder(app, 'token-bob', [['p-soap', 3]], 'WELCOME10');
    await expectReport(app, [{ category: 'home', units: 6, revenuePaise: 152400 }]);
  });

  // "Admin only: customers get `403 forbidden`, no token gives `401 unauthenticated`."
  it('refuses a signed-in customer with forbidden', async () => {
    await expectRefusal('token-alice', 403, 'forbidden');
  });

  // "Admin only: customers get `403 forbidden`, no token gives `401 unauthenticated`."
  it('refuses a request without a token as unauthenticated', async () => {
    await expectRefusal(undefined, 401, 'unauthenticated');
  });

  // "`GET /admin/reports/categories` returns `200 { "categories": [{ "category", "units", "revenuePaise" }] }`, ordered by category name, A to Z."
  it('leaves stock, carts, orders and the sales report as they were after being read', async () => {
    const app = newShop();
    await placeOrder(app, 'token-bob', [['p-book', 2]]);
    await fillCart(app, 'token-alice', [['p-lamp', 1]]);
    await applyCoupon(app, 'token-alice', 'FLAT200');
    const before = await shopState(app);
    await expectReport(app, [{ category: 'stationery', units: 2, revenuePaise: 19800 }]);
    expect(await shopState(app)).toEqual(before);
  });
});
