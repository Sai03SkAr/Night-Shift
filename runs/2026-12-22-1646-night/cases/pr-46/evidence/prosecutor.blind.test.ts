import { describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.ts';

type App = ReturnType<typeof createApp>;

interface Reply<T> {
  status: number;
  body: T;
}

interface CategoryRow {
  category: string;
  units: number;
  revenuePaise: number;
}

interface ReportBody {
  categories: CategoryRow[];
}

interface ErrorBody {
  error: { code: string };
}

interface ProductsBody {
  products: { id: string; stock: number }[];
}

type Item = [productId: string, quantity: number];

const REPORT = '/admin/reports/categories';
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

function fixedApp(): App {
  return createApp({ now: () => new Date('2026-03-04T05:06:07.000Z') });
}

async function addToCart(app: App, token: string, items: Item[]): Promise<void> {
  for (const [productId, quantity] of items) {
    const added = await send<unknown>(app, 'POST', '/cart/items', token, { productId, quantity });
    expect(added.status).toBe(200);
  }
}

async function checkout(app: App, token: string): Promise<string> {
  const order = await send<{ id: string }>(app, 'POST', '/orders', token);
  expect(order.status).toBe(201);
  return order.body.id;
}

async function placeOrder(app: App, token: string, items: Item[]): Promise<string> {
  await addToCart(app, token, items);
  return checkout(app, token);
}

async function placeCouponOrder(app: App, token: string, items: Item[], code: string): Promise<void> {
  await addToCart(app, token, items);
  const applied = await send<unknown>(app, 'POST', '/cart/coupon', token, { code });
  expect(applied.status).toBe(200);
  await checkout(app, token);
}

async function changeOrder(app: App, token: string, orderId: string, action: 'refund' | 'cancel'): Promise<void> {
  const changed = await send<unknown>(app, 'POST', `/orders/${orderId}/${action}`, token);
  expect(changed.status).toBe(200);
}

async function expectReport(app: App, categories: CategoryRow[]): Promise<void> {
  const report = await send<ReportBody>(app, 'GET', REPORT, ADMIN);
  expect(report.status).toBe(200);
  expect(report.body).toEqual({ categories });
}

async function expectRefusal(app: App, token: string | undefined, status: number, code: string): Promise<void> {
  const reply = await send<ErrorBody>(app, 'GET', REPORT, token);
  expect(reply.status).toBe(status);
  expect(reply.body.error.code).toBe(code);
}

describe('sales by category report', () => {
  // "`GET /admin/reports/categories` returns `200 { "categories": [{ "category", "units", "revenuePaise" }] }`, ordered by category name, A to Z."
  it('sums units and revenue per category across customers and lists categories from A to Z', async () => {
    const app = fixedApp();
    await placeOrder(app, ALICE, [['p-pen', 3], ['p-soap', 2], ['p-rice', 1]]);
    await placeOrder(app, BOB, [['p-book', 1], ['p-tea', 2], ['p-pen', 4]]);
    await placeOrder(app, ALICE, [['p-lamp', 1]]);
    await expectReport(app, [
      { category: 'grocery', units: 3, revenuePaise: 68000 },
      { category: 'home', units: 3, revenuePaise: 138900 },
      { category: 'stationery', units: 8, revenuePaise: 23900 },
    ]);
  });

  // "`GET /admin/reports/categories` returns `200 { "categories": [{ "category", "units", "revenuePaise" }] }`, ordered by category name, A to Z."
  it('leaves stock and another customer cart as they were when the report is read', async () => {
    const app = fixedApp();
    await placeOrder(app, ALICE, [['p-pen', 2]]);
    await addToCart(app, BOB, [['p-soap', 7]]);
    const cartBefore = await send<unknown>(app, 'GET', '/cart', BOB);
    await expectReport(app, [{ category: 'stationery', units: 2, revenuePaise: 4000 }]);
    const cartAfter = await send<unknown>(app, 'GET', '/cart', BOB);
    expect(cartAfter.body).toEqual(cartBefore.body);
    const listing = await send<ProductsBody>(app, 'GET', '/products');
    expect(listing.body.products.map((product) => product.stock)).toEqual([40, 25, 100, 5, 60, 198]);
  });

  // "Only `placed` orders count."
  it('ignores refunded orders, cancelled orders and items still in a cart', async () => {
    const app = fixedApp();
    const refunded = await placeOrder(app, ALICE, [['p-tea', 2]]);
    const cancelled = await placeOrder(app, BOB, [['p-lamp', 1]]);
    await placeOrder(app, ALICE, [['p-pen', 5]]);
    await placeOrder(app, BOB, [['p-tea', 1]]);
    await changeOrder(app, ALICE, refunded, 'refund');
    await changeOrder(app, BOB, cancelled, 'cancel');
    await addToCart(app, ALICE, [['p-soap', 4]]);
    await expectReport(app, [
      { category: 'grocery', units: 1, revenuePaise: 25000 },
      { category: 'stationery', units: 5, revenuePaise: 10000 },
    ]);
  });

  // "Categories with no sales are left out."
  it('returns an empty list before anything has been sold', async () => {
    await expectReport(fixedApp(), []);
  });

  // "Categories with no sales are left out."
  it('lists only the one category that has a sale', async () => {
    const app = fixedApp();
    await placeOrder(app, BOB, [['p-soap', 1]]);
    await expectReport(app, [{ category: 'home', units: 1, revenuePaise: 4500 }]);
  });

  // "`revenuePaise` is the sum of `linePaise`, before any coupon discount."
  it('reports revenue before coupon discounts while the sales report stays after discounts', async () => {
    const app = fixedApp();
    await placeCouponOrder(app, ALICE, [['p-tea', 4]], 'FLAT200');
    await placeCouponOrder(app, BOB, [['p-book', 3]], 'WELCOME10');
    await expectReport(app, [
      { category: 'grocery', units: 4, revenuePaise: 100000 },
      { category: 'stationery', units: 3, revenuePaise: 29700 },
    ]);
    const sales = await send<unknown>(app, 'GET', '/admin/reports/sales', ADMIN);
    expect(sales.body).toEqual({ orders: 2, revenuePaise: 106730 });
  });

  // "`revenuePaise` is the sum of `linePaise`, before any coupon discount."
  it('keeps the line amount an order was placed at after the product price changes', async () => {
    const app = fixedApp();
    await placeOrder(app, ALICE, [['p-pen', 2]]);
    const repriced = await send<unknown>(app, 'PATCH', '/admin/products/p-pen/price', ADMIN, { pricePaise: 3000 });
    expect(repriced.status).toBe(200);
    await placeOrder(app, BOB, [['p-pen', 1]]);
    await expectReport(app, [{ category: 'stationery', units: 3, revenuePaise: 7000 }]);
  });

  // "Admin only: customers get `403 forbidden`, no token gives `401 unauthenticated`."
  it('refuses signed-in customers as forbidden', async () => {
    const app = fixedApp();
    await placeOrder(app, ALICE, [['p-pen', 1]]);
    await expectRefusal(app, ALICE, 403, 'forbidden');
    await expectRefusal(app, BOB, 403, 'forbidden');
  });

  // "Admin only: customers get `403 forbidden`, no token gives `401 unauthenticated`."
  it('refuses a request without a token as unauthenticated', async () => {
    await expectRefusal(fixedApp(), undefined, 401, 'unauthenticated');
  });
});
