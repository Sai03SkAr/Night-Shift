import { describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.ts';

type App = ReturnType<typeof createApp>;

interface Reply<T> {
  status: number;
  body: T;
}

interface CategoryBody {
  categories: { category: string; units: number; revenuePaise: number }[];
}

interface ErrorBody {
  error: { code: string };
}

type Item = [productId: string, quantity: number];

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

async function fillCart(app: App, token: string, items: Item[]): Promise<void> {
  for (const [productId, quantity] of items) {
    const added = await send(app, 'POST', '/cart/items', token, { productId, quantity });
    expect(added.status).toBe(200);
  }
}

async function applyCoupon(app: App, token: string, code: string): Promise<void> {
  const applied = await send(app, 'POST', '/cart/coupon', token, { code });
  expect(applied.status).toBe(200);
}

async function checkout(app: App, token: string): Promise<string> {
  const order = await send<{ id: string }>(app, 'POST', '/orders', token);
  expect(order.status).toBe(201);
  return order.body.id;
}

async function buy(app: App, token: string, items: Item[]): Promise<string> {
  await fillCart(app, token, items);
  return checkout(app, token);
}

async function refund(app: App, token: string, orderId: string): Promise<void> {
  const refunded = await send(app, 'POST', `/orders/${orderId}/refund`, token);
  expect(refunded.status).toBe(200);
}

async function expectCategories(app: App, expected: CategoryBody['categories']): Promise<void> {
  const report = await send<CategoryBody>(app, 'GET', '/admin/reports/categories', 'token-admin');
  expect(report.status).toBe(200);
  expect(report.body).toEqual({ categories: expected });
}

describe('category sales report cross-examination', () => {
  // Only `placed` orders count.
  it('counts placed orders from different years together with no date window', async () => {
    let clock = new Date('2026-01-01T00:00:00.000Z');
    const app = createApp({ now: () => clock });
    await buy(app, 'token-alice', [['p-book', 1]]);
    clock = new Date('2027-06-15T12:00:00.000Z');
    await buy(app, 'token-bob', [['p-pen', 2]]);
    await expectCategories(app, [{ category: 'stationery', units: 3, revenuePaise: 13900 }]);
  });

  // Only `placed` orders count.
  it('removes just one of several identical large orders when that one is refunded', async () => {
    const app = createApp();
    const first = await buy(app, 'token-alice', [['p-pen', 50]]);
    await buy(app, 'token-alice', [['p-pen', 50]]);
    await buy(app, 'token-bob', [['p-pen', 50]]);
    await expectCategories(app, [{ category: 'stationery', units: 150, revenuePaise: 300000 }]);
    await refund(app, 'token-alice', first);
    await expectCategories(app, [{ category: 'stationery', units: 100, revenuePaise: 200000 }]);
  });

  // `revenuePaise` is the sum of `linePaise`, before any coupon discount.
  it('keeps reporting the full revenue of a product that has sold out', async () => {
    const app = createApp();
    await buy(app, 'token-alice', [['p-lamp', 5]]);
    await expectCategories(app, [{ category: 'home', units: 5, revenuePaise: 649500 }]);
  });

  // `revenuePaise` is the sum of `linePaise`, before any coupon discount.
  it('reports undiscounted category revenue while the sales report keeps the discounted total', async () => {
    const app = createApp();
    await fillCart(app, 'token-alice', [['p-tea', 2], ['p-soap', 1]]);
    await applyCoupon(app, 'token-alice', 'WELCOME10');
    await checkout(app, 'token-alice');
    await expectCategories(app, [
      { category: 'grocery', units: 2, revenuePaise: 50000 },
      { category: 'home', units: 1, revenuePaise: 4500 },
    ]);
    const sales = await send(app, 'GET', '/admin/reports/sales', 'token-admin');
    expect(sales.status).toBe(200);
    expect(sales.body).toEqual({ orders: 1, revenuePaise: 49050 });
  });

  // Only `placed` orders count.
  it('drops the whole line total of a refunded coupon order and keeps the rest of its category', async () => {
    const app = createApp();
    await fillCart(app, 'token-alice', [['p-lamp', 1]]);
    await applyCoupon(app, 'token-alice', 'FLAT200');
    const discounted = await checkout(app, 'token-alice');
    await buy(app, 'token-bob', [['p-soap', 1]]);
    await expectCategories(app, [{ category: 'home', units: 2, revenuePaise: 134400 }]);
    await refund(app, 'token-alice', discounted);
    await expectCategories(app, [{ category: 'home', units: 1, revenuePaise: 4500 }]);
  });

  // Categories with no sales are left out.
  it('lists a category only once a checkout with an acceptable note succeeds', async () => {
    const app = createApp();
    await fillCart(app, 'token-bob', [['p-rice', 2]]);
    const rejected = await send<ErrorBody>(app, 'POST', '/orders', 'token-bob', { note: 'n'.repeat(201) });
    expect(rejected.status).toBe(422);
    expect(rejected.body.error.code).toBe('invalid_input');
    await expectCategories(app, []);
    const accepted = await send(app, 'POST', '/orders', 'token-bob', { note: 'n'.repeat(200) });
    expect(accepted.status).toBe(201);
    await expectCategories(app, [{ category: 'grocery', units: 2, revenuePaise: 36000 }]);
  });

  // `GET /admin/reports/categories` returns `200 { "categories": [{ "category", "units", "revenuePaise" }] }`, ordered by category name, A to Z.
  it('leaves the top products and low stock reports unchanged by reading the category report', async () => {
    const app = createApp();
    await buy(app, 'token-alice', [['p-lamp', 2]]);
    await expectCategories(app, [{ category: 'home', units: 2, revenuePaise: 259800 }]);
    const top = await send(app, 'GET', '/admin/reports/top-products', 'token-admin');
    expect(top.status).toBe(200);
    expect(top.body).toEqual({ products: [{ productId: 'p-lamp', name: 'Desk Lamp', units: 2 }] });
    const low = await send(app, 'GET', '/admin/reports/low-stock', 'token-admin');
    expect(low.status).toBe(200);
    expect(low.body).toEqual({ threshold: 10, products: [{ id: 'p-lamp', name: 'Desk Lamp', stock: 3 }] });
  });
});
