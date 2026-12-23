import { describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.ts';

type App = ReturnType<typeof createApp>;

interface Reply<T> {
  status: number;
  body: T;
}

interface OrderBody {
  id: string;
  customer: string;
  status: string;
  subtotalPaise: number;
  discountPaise: number;
  totalPaise: number;
  createdAt: string;
}

interface ErrorBody {
  error: { code: string };
}

interface ReportBody {
  orders: number;
  revenuePaise: number;
}

type Line = [productId: string, quantity: number];

const ALICE = 'token-alice';
const BOB = 'token-bob';
const ADMIN = 'token-admin';
const START = Date.parse('2026-03-04T23:50:00.000Z');
const MINUTE = 60_000;

async function send<T>(app: App, method: string, path: string, token: string, body?: unknown): Promise<Reply<T>> {
  const headers: Record<string, string> = { Authorization: `Bearer ${token}` };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const response = await app.request(path, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  return { status: response.status, body: JSON.parse(text) as T };
}

function shopWithClock(): { app: App; setElapsed: (ms: number) => void } {
  let current = START;
  const app = createApp({ now: () => new Date(current) });
  return {
    app,
    setElapsed: (ms) => {
      current = START + ms;
    },
  };
}

async function placeOrder(app: App, token: string, lines: Line[], coupon?: string): Promise<OrderBody> {
  for (const [productId, quantity] of lines) {
    const added = await send(app, 'POST', '/cart/items', token, { productId, quantity });
    expect(added.status).toBe(200);
  }
  if (coupon !== undefined) {
    const applied = await send(app, 'POST', '/cart/coupon', token, { code: coupon });
    expect(applied.status).toBe(200);
  }
  const order = await send<OrderBody>(app, 'POST', '/orders', token);
  expect(order.status).toBe(201);
  return order.body;
}

async function stockOf(app: App, productId: string): Promise<number> {
  const product = await send<{ stock: number }>(app, 'GET', `/products/${productId}`, ALICE);
  return product.body.stock;
}

async function statusOf(app: App, orderId: string): Promise<string> {
  const order = await send<OrderBody>(app, 'GET', `/orders/${orderId}`, ADMIN);
  return order.body.status;
}

async function salesReport(app: App): Promise<ReportBody> {
  const report = await send<ReportBody>(app, 'GET', '/admin/reports/sales', ADMIN);
  expect(report.status).toBe(200);
  return report.body;
}

function cancel<T = ErrorBody>(app: App, orderId: string, token: string): Promise<Reply<T>> {
  return send<T>(app, 'POST', `/orders/${orderId}/cancel`, token);
}

async function expectRefusal(app: App, path: string, token: string, status: number, code: string): Promise<void> {
  const reply = await send<ErrorBody>(app, 'POST', path, token);
  expect(reply.status).toBe(status);
  expect(reply.body.error.code).toBe(code);
}

describe('cancelling a recent order, cross-examination', () => {
  // "`POST /orders/:id/cancel` cancels a `placed` order: every line's stock is restored, `status` becomes `cancelled`, and the response is `200` with the order."
  it('returns the discounted order as cancelled and brings a sold-out product back into stock', async () => {
    const app = createApp();
    const placed = await placeOrder(app, ALICE, [['p-lamp', 5], ['p-pen', 3]], 'FLAT200');
    expect(await stockOf(app, 'p-lamp')).toBe(0);

    const reply = await cancel<OrderBody>(app, placed.id, ALICE);

    expect(reply.status).toBe(200);
    expect(reply.body).toEqual({ ...placed, status: 'cancelled' });
    expect(reply.body.subtotalPaise).toBe(655500);
    expect(reply.body.discountPaise).toBe(20000);
    expect(reply.body.totalPaise).toBe(635500);
    expect(await stockOf(app, 'p-lamp')).toBe(5);
    expect(await stockOf(app, 'p-pen')).toBe(200);
    const stored = await send<OrderBody>(app, 'GET', `/orders/${placed.id}`, ALICE);
    expect(stored.body).toEqual(reply.body);
  });

  // "It is allowed up to and including 30 minutes after `createdAt`."
  it('measures the thirty minute window separately from the creation time of each order', async () => {
    const { app, setElapsed } = shopWithClock();
    const older = await placeOrder(app, ALICE, [['p-tea', 2]]);
    setElapsed(20 * MINUTE);
    const newer = await placeOrder(app, ALICE, [['p-tea', 3]]);
    setElapsed(45 * MINUTE);

    await expectRefusal(app, `/orders/${older.id}/cancel`, ALICE, 409, 'cancel_window_closed');
    const reply = await cancel<OrderBody>(app, newer.id, ALICE);

    expect(reply.status).toBe(200);
    expect(reply.body.status).toBe('cancelled');
    expect(await stockOf(app, 'p-tea')).toBe(38);
  });

  // "Later gives `409 cancel_window_closed`, and nothing changes."
  it('holds an admin to the same window when cancelling a customer order', async () => {
    const { app, setElapsed } = shopWithClock();
    const order = await placeOrder(app, ALICE, [['p-rice', 4]]);
    setElapsed(30 * MINUTE + 1);

    await expectRefusal(app, `/orders/${order.id}/cancel`, ADMIN, 409, 'cancel_window_closed');

    expect(await statusOf(app, order.id)).toBe('placed');
    expect(await stockOf(app, 'p-rice')).toBe(21);
  });

  // "Later gives `409 cancel_window_closed`, and nothing changes."
  it('keeps a day-old order sold and still refundable after a refused cancellation', async () => {
    const { app, setElapsed } = shopWithClock();
    const order = await placeOrder(app, BOB, [['p-soap', 10]]);
    setElapsed(24 * 60 * MINUTE + MINUTE);

    await expectRefusal(app, `/orders/${order.id}/cancel`, BOB, 409, 'cancel_window_closed');
    expect(await stockOf(app, 'p-soap')).toBe(90);
    expect(await salesReport(app)).toEqual({ orders: 1, revenuePaise: 45000 });

    const refund = await send<OrderBody>(app, 'POST', `/orders/${order.id}/refund`, BOB);
    expect(refund.status).toBe(200);
    expect(refund.body.status).toBe('refunded');
    expect(await stockOf(app, 'p-soap')).toBe(100);
  });

  // "An order that is not `placed` gives `409 not_cancellable`, whatever its age."
  it('calls an old cancelled order not cancellable rather than out of its window', async () => {
    const { app, setElapsed } = shopWithClock();
    const order = await placeOrder(app, ALICE, [['p-book', 6]]);
    const first = await cancel<OrderBody>(app, order.id, ALICE);
    expect(first.status).toBe(200);
    setElapsed(120 * MINUTE);

    await expectRefusal(app, `/orders/${order.id}/cancel`, ALICE, 409, 'not_cancellable');
    await expectRefusal(app, `/orders/${order.id}/cancel`, ADMIN, 409, 'not_cancellable');

    expect(await stockOf(app, 'p-book')).toBe(60);
  });

  // "A cancelled order cannot be refunded (`409 already_refunded` stays only for refunded orders; a cancelled one gives `409 not_cancellable` on refund too)."
  it('refuses an admin refund of a cancelled order long after the window without restocking again', async () => {
    const { app, setElapsed } = shopWithClock();
    await placeOrder(app, BOB, [['p-tea', 7]]);
    const order = await placeOrder(app, ALICE, [['p-tea', 4]]);
    const cancelled = await cancel<OrderBody>(app, order.id, ADMIN);
    expect(cancelled.status).toBe(200);
    setElapsed(90 * MINUTE);

    await expectRefusal(app, `/orders/${order.id}/refund`, ADMIN, 409, 'not_cancellable');

    expect(await statusOf(app, order.id)).toBe('cancelled');
    expect(await stockOf(app, 'p-tea')).toBe(33);
  });

  // "Cancelled orders do not count in the sales report."
  it('subtracts the discounted totals of cancelled orders alongside refunded ones', async () => {
    const app = createApp();
    const first = await placeOrder(app, ALICE, [['p-tea', 4]], 'FLAT200');
    const second = await placeOrder(app, BOB, [['p-pen', 5]], 'WELCOME10');
    const third = await placeOrder(app, ALICE, [['p-soap', 3]]);
    expect(await salesReport(app)).toEqual({ orders: 3, revenuePaise: 102500 });

    expect((await cancel<OrderBody>(app, first.id, ALICE)).status).toBe(200);
    expect(await salesReport(app)).toEqual({ orders: 2, revenuePaise: 22500 });

    expect((await send(app, 'POST', `/orders/${second.id}/refund`, BOB)).status).toBe(200);
    expect(await salesReport(app)).toEqual({ orders: 1, revenuePaise: 13500 });

    expect((await cancel<OrderBody>(app, third.id, ALICE)).status).toBe(200);
    expect(await salesReport(app)).toEqual({ orders: 0, revenuePaise: 0 });
  });

  // "Visibility is the same as `GET /orders/:id`: own order, or any order for an admin; otherwise `404 not_found`."
  it('hides an admin order from a customer while the admin can cancel it', async () => {
    const app = createApp();
    const order = await placeOrder(app, ADMIN, [['p-pen', 2]]);

    await expectRefusal(app, `/orders/${order.id}/cancel`, ALICE, 404, 'not_found');
    expect(await statusOf(app, order.id)).toBe('placed');
    expect(await stockOf(app, 'p-pen')).toBe(198);

    const reply = await cancel<OrderBody>(app, order.id, ADMIN);
    expect(reply.status).toBe(200);
    expect(reply.body.status).toBe('cancelled');
    expect(await stockOf(app, 'p-pen')).toBe(200);
  });
});
