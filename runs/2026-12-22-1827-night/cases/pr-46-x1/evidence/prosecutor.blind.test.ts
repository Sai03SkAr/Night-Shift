import { describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.ts';

type App = ReturnType<typeof createApp>;

interface Reply<T> {
  status: number;
  body: T;
}

interface OrderBody {
  id: string;
  discountPaise: number;
}

interface ReportBody {
  categories: { category: string; units: number; revenuePaise: number }[];
}

interface ErrorBody {
  error: { code: string };
}

type Item = [productId: string, quantity: number];

const REPORT = '/admin/reports/categories';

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

async function checkout(app: App, token: string): Promise<OrderBody> {
  const order = await send<OrderBody>(app, 'POST', '/orders', token);
  expect(order.status).toBe(201);
  return order.body;
}

async function buy(app: App, token: string, items: Item[]): Promise<OrderBody> {
  await fillCart(app, token, items);
  return checkout(app, token);
}

async function expectReport(app: App, categories: ReportBody['categories']): Promise<void> {
  const report = await send<ReportBody>(app, 'GET', REPORT, 'token-admin');
  expect(report.status).toBe(200);
  expect(report.body).toEqual({ categories });
}

describe('sales by category, cross-examination', () => {
  // "`GET /admin/reports/categories` returns `200 { "categories": [{ "category", "units", "revenuePaise" }] }`, ordered by category name, A to Z."
  it('merges different products of one category bought by two customers and the admin', async () => {
    const app = createApp();
    await buy(app, 'token-alice', [['p-tea', 2], ['p-soap', 1]]);
    await buy(app, 'token-bob', [['p-pen', 4], ['p-rice', 3]]);
    await buy(app, 'token-admin', [['p-book', 1]]);
    await expectReport(app, [
      { category: 'grocery', units: 5, revenuePaise: 104000 },
      { category: 'home', units: 1, revenuePaise: 4500 },
      { category: 'stationery', units: 5, revenuePaise: 17900 },
    ]);
  });

  // "`revenuePaise` is the sum of `linePaise`, before any coupon discount."
  it('keeps each order line at the price it was sold for after the price changes', async () => {
    const app = createApp();
    await buy(app, 'token-alice', [['p-tea', 2]]);
    const repriced = await send(app, 'PATCH', '/admin/products/p-tea/price', 'token-admin', { pricePaise: 30000 });
    expect(repriced.status).toBe(200);
    await buy(app, 'token-bob', [['p-tea', 1]]);
    await expectReport(app, [{ category: 'grocery', units: 3, revenuePaise: 80000 }]);
  });

  // "`revenuePaise` is the sum of `linePaise`, before any coupon discount."
  it('reports undiscounted revenue per category for a percentage coupon used at its last valid instant', async () => {
    const app = createApp({ now: () => new Date('2027-01-05T23:59:59.999Z') });
    await fillCart(app, 'token-alice', [['p-lamp', 1], ['p-pen', 3]]);
    const coupon = await send(app, 'POST', '/cart/coupon', 'token-alice', { code: 'NEWYEAR25' });
    expect(coupon.status).toBe(200);
    const order = await checkout(app, 'token-alice');
    expect(order.discountPaise).toBe(33975);
    await expectReport(app, [
      { category: 'home', units: 1, revenuePaise: 129900 },
      { category: 'stationery', units: 3, revenuePaise: 6000 },
    ]);
  });

  // "Only `placed` orders count."
  it('counts an order whose late cancellation was refused but not one cancelled at exactly thirty minutes', async () => {
    let clock = new Date('2026-05-01T10:00:00.000Z');
    const app = createApp({ now: () => clock });
    const kept = await buy(app, 'token-alice', [['p-soap', 2]]);
    const dropped = await buy(app, 'token-bob', [['p-soap', 7]]);
    clock = new Date('2026-05-01T10:30:00.000Z');
    const onTime = await send(app, 'POST', `/orders/${dropped.id}/cancel`, 'token-bob');
    expect(onTime.status).toBe(200);
    clock = new Date('2026-05-01T10:30:00.001Z');
    const late = await send(app, 'POST', `/orders/${kept.id}/cancel`, 'token-alice');
    expect(late.status).toBe(409);
    await expectReport(app, [{ category: 'home', units: 2, revenuePaise: 9000 }]);
  });

  // "Only `placed` orders count."
  it('removes a refunded order only once while another customer keeps sales in that category', async () => {
    const app = createApp();
    const refunded = await buy(app, 'token-alice', [['p-tea', 2]]);
    await buy(app, 'token-bob', [['p-tea', 1], ['p-rice', 1]]);
    const first = await send(app, 'POST', `/orders/${refunded.id}/refund`, 'token-admin');
    expect(first.status).toBe(200);
    const second = await send(app, 'POST', `/orders/${refunded.id}/refund`, 'token-admin');
    expect(second.status).toBe(409);
    await expectReport(app, [{ category: 'grocery', units: 2, revenuePaise: 43000 }]);
  });

  // "Only `placed` orders count."
  it('counts reordered goods only once the new order is placed', async () => {
    const app = createApp();
    const original = await buy(app, 'token-alice', [['p-soap', 3]]);
    const reorder = await send(app, 'POST', `/orders/${original.id}/reorder`, 'token-alice');
    expect(reorder.status).toBe(200);
    await expectReport(app, [{ category: 'home', units: 3, revenuePaise: 13500 }]);
    await checkout(app, 'token-alice');
    await expectReport(app, [{ category: 'home', units: 6, revenuePaise: 27000 }]);
  });

  // "Categories with no sales are left out."
  it('leaves out categories that were only restocked, repriced or in a checkout that ran out of stock', async () => {
    const app = createApp();
    await fillCart(app, 'token-bob', [['p-lamp', 1], ['p-tea', 1]]);
    await buy(app, 'token-alice', [['p-lamp', 5]]);
    const failed = await send<ErrorBody>(app, 'POST', '/orders', 'token-bob');
    expect(failed.status).toBe(409);
    expect(failed.body.error.code).toBe('out_of_stock');
    const restocked = await send(app, 'POST', '/admin/products/p-rice/restock', 'token-admin', { quantity: 10 });
    expect(restocked.status).toBe(200);
    const repriced = await send(app, 'PATCH', '/admin/products/p-pen/price', 'token-admin', { pricePaise: 2500 });
    expect(repriced.status).toBe(200);
    await expectReport(app, [{ category: 'home', units: 5, revenuePaise: 649500 }]);
  });

  // "Admin only: customers get `403 forbidden`, no token gives `401 unauthenticated`."
  it('forbids the second customer who writes the bearer scheme in lower case', async () => {
    const app = createApp();
    await buy(app, 'token-bob', [['p-book', 1]]);
    const response = await app.request(REPORT, { headers: { Authorization: 'bearer token-bob' } });
    expect(response.status).toBe(403);
    const body = (await response.json()) as ErrorBody;
    expect(body.error.code).toBe('forbidden');
  });
});
