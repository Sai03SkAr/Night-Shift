import { describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.ts';

type App = ReturnType<typeof createApp>;

interface ReportBody {
  categories: { category: string; units: number; revenuePaise: number }[];
}

interface OrderBody {
  id: string;
  totalPaise: number;
}

interface ErrorBody {
  error: { code: string };
}

type Item = [productId: string, quantity: number];

async function send<T>(app: App, method: string, path: string, token: string, body?: unknown): Promise<{ status: number; body: T }> {
  const headers: Record<string, string> = { Authorization: `Bearer ${token}` };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const response = await app.request(path, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: response.status, body: (await response.json()) as T };
}

async function addItems(app: App, token: string, items: Item[]): Promise<void> {
  for (const [productId, quantity] of items) {
    const added = await send(app, 'POST', '/cart/items', token, { productId, quantity });
    expect(added.status).toBe(200);
  }
}

async function applyCoupon(app: App, token: string, code: string): Promise<void> {
  const applied = await send(app, 'POST', '/cart/coupon', token, { code });
  expect(applied.status).toBe(200);
}

async function placeOrder(app: App, token: string): Promise<OrderBody> {
  const order = await send<OrderBody>(app, 'POST', '/orders', token);
  expect(order.status).toBe(201);
  return order.body;
}

async function buy(app: App, token: string, items: Item[]): Promise<OrderBody> {
  await addItems(app, token, items);
  return placeOrder(app, token);
}

async function expectReport(app: App, categories: ReportBody['categories']): Promise<void> {
  const report = await send<ReportBody>(app, 'GET', '/admin/reports/categories', 'token-admin');
  expect(report.status).toBe(200);
  expect(report.body).toEqual({ categories });
}

async function expectRefusal(app: App, path: string, token: string, status: number, code: string): Promise<void> {
  const reply = await send<ErrorBody>(app, 'POST', path, token);
  expect(reply.status).toBe(status);
  expect(reply.body.error.code).toBe(code);
}

describe('sales by category, cross-examination', () => {
  // "`GET /admin/reports/categories` returns `200 { "categories": [{ "category", "units", "revenuePaise" }] }`, ordered by category name, A to Z."
  it('sorts and sums all three categories when one order holds the whole catalogue in shuffled order', async () => {
    const app = createApp();
    await buy(app, 'token-alice', [
      ['p-pen', 1],
      ['p-lamp', 1],
      ['p-rice', 1],
      ['p-book', 1],
      ['p-soap', 1],
      ['p-tea', 1],
    ]);

    await expectReport(app, [
      { category: 'grocery', units: 2, revenuePaise: 43000 },
      { category: 'home', units: 2, revenuePaise: 134400 },
      { category: 'stationery', units: 2, revenuePaise: 11900 },
    ]);
  });

  // "Only `placed` orders count."
  it('keeps counting an order that another customer tried and failed to refund or cancel', async () => {
    const app = createApp({ now: () => new Date('2026-05-01T12:00:00.000Z') });
    const order = await buy(app, 'token-alice', [['p-soap', 2]]);

    await expectRefusal(app, `/orders/${order.id}/refund`, 'token-bob', 404, 'not_found');
    await expectRefusal(app, `/orders/${order.id}/cancel`, 'token-bob', 404, 'not_found');

    await expectReport(app, [{ category: 'home', units: 2, revenuePaise: 9000 }]);
  });

  // "Only `placed` orders count."
  it('removes an order refunded by the admin exactly once even when the refund is repeated', async () => {
    const app = createApp();
    const refunded = await buy(app, 'token-alice', [['p-book', 3]]);
    await buy(app, 'token-bob', [['p-book', 1]]);

    const first = await send(app, 'POST', `/orders/${refunded.id}/refund`, 'token-admin');
    expect(first.status).toBe(200);
    await expectRefusal(app, `/orders/${refunded.id}/refund`, 'token-admin', 409, 'already_refunded');

    await expectReport(app, [{ category: 'stationery', units: 1, revenuePaise: 9900 }]);
  });

  // "Only `placed` orders count."
  it('counts nothing for a checkout refused one millisecond after its coupon expired', async () => {
    let instant = '2027-01-05T23:59:59.999Z';
    const app = createApp({ now: () => new Date(instant) });
    await addItems(app, 'token-alice', [['p-lamp', 1]]);
    await applyCoupon(app, 'token-alice', 'NEWYEAR25');
    instant = '2027-01-06T00:00:00.000Z';

    await expectRefusal(app, '/orders', 'token-alice', 409, 'coupon_expired');

    await expectReport(app, []);
  });

  // "Categories with no sales are left out."
  it('brings a cancelled category back with only the figures of the new sale', async () => {
    const app = createApp({ now: () => new Date('2026-05-01T12:00:00.000Z') });
    const cancelled = await buy(app, 'token-alice', [['p-pen', 4]]);
    const cancel = await send(app, 'POST', `/orders/${cancelled.id}/cancel`, 'token-alice');
    expect(cancel.status).toBe(200);
    await expectReport(app, []);

    await buy(app, 'token-alice', [['p-book', 1]]);

    await expectReport(app, [{ category: 'stationery', units: 1, revenuePaise: 9900 }]);
  });

  // "Categories with no sales are left out."
  it('reports only what was checked out after the cart was edited down before ordering', async () => {
    const app = createApp();
    await addItems(app, 'token-alice', [
      ['p-soap', 5],
      ['p-tea', 2],
    ]);
    const lowered = await send(app, 'PATCH', '/cart/items/p-soap', 'token-alice', { quantity: 2 });
    expect(lowered.status).toBe(200);
    const removed = await send(app, 'DELETE', '/cart/items/p-tea', 'token-alice');
    expect(removed.status).toBe(200);

    await placeOrder(app, 'token-alice');

    await expectReport(app, [{ category: 'home', units: 2, revenuePaise: 9000 }]);
  });

  // "`revenuePaise` is the sum of `linePaise`, before any coupon discount."
  it('reports the whole 100000 paise when a flat coupon applies at exactly its minimum', async () => {
    const app = createApp();
    await addItems(app, 'token-alice', [['p-tea', 4]]);
    await applyCoupon(app, 'token-alice', 'FLAT200');
    const order = await placeOrder(app, 'token-alice');
    expect(order.totalPaise).toBe(80000);

    await expectReport(app, [{ category: 'grocery', units: 4, revenuePaise: 100000 }]);
  });

  // "`revenuePaise` is the sum of `linePaise`, before any coupon discount."
  it('takes no share of a flat coupon out of either category in a mixed order', async () => {
    const app = createApp();
    await addItems(app, 'token-bob', [
      ['p-lamp', 1],
      ['p-pen', 2],
    ]);
    await applyCoupon(app, 'token-bob', 'FLAT200');
    const order = await placeOrder(app, 'token-bob');
    expect(order.totalPaise).toBe(113900);

    await expectReport(app, [
      { category: 'home', units: 1, revenuePaise: 129900 },
      { category: 'stationery', units: 2, revenuePaise: 4000 },
    ]);
  });
});
