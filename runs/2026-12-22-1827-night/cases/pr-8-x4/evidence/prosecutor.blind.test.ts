import { describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.ts';

type App = ReturnType<typeof createApp>;

interface Order {
  id: string;
  status: string;
  lines: { productId: string; quantity: number }[];
  totalPaise: number;
  createdAt: string;
}

interface ErrorBody {
  error: { code: string };
}

interface Reply<T> {
  status: number;
  body: T;
}

const ALICE = 'token-alice';
const BOB = 'token-bob';
const ADMIN = 'token-admin';
const START = Date.parse('2026-03-04T05:00:00.000Z');
const MINUTE = 60_000;

async function send<T>(app: App, method: string, path: string, token?: string, body?: unknown): Promise<Reply<T>> {
  const headers: Record<string, string> = {};
  if (token !== undefined) headers['Authorization'] = `Bearer ${token}`;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const response = await app.request(path, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: response.status, body: JSON.parse(await response.text()) as T };
}

function clockedApp(): { app: App; setElapsed: (ms: number) => void } {
  let current = START;
  const app = createApp({ now: () => new Date(current) });
  return {
    app,
    setElapsed: (ms: number) => {
      current = START + ms;
    },
  };
}

async function addToCart(app: App, token: string, productId: string, quantity: number): Promise<void> {
  const added = await send(app, 'POST', '/cart/items', token, { productId, quantity });
  expect(added.status).toBe(200);
}

async function checkout(app: App, token: string): Promise<Order> {
  const placed = await send<Order>(app, 'POST', '/orders', token);
  expect(placed.status).toBe(201);
  return placed.body;
}

async function buy(app: App, token: string, productId: string, quantity: number): Promise<Order> {
  await addToCart(app, token, productId, quantity);
  return checkout(app, token);
}

function act<T>(app: App, action: 'cancel' | 'refund', id: string, token: string): Promise<Reply<T>> {
  return send<T>(app, 'POST', `/orders/${id}/${action}`, token);
}

async function expectRefusal(app: App, action: 'cancel' | 'refund', id: string, token: string, code: string): Promise<void> {
  const refused = await act<ErrorBody>(app, action, id, token);
  expect(refused.status).toBe(409);
  expect(refused.body.error.code).toBe(code);
}

async function stocks(app: App): Promise<number[]> {
  const listed = await send<{ products: { stock: number }[] }>(app, 'GET', '/products');
  return listed.body.products.map((product) => product.stock);
}

async function salesReport(app: App): Promise<{ orders: number; revenuePaise: number }> {
  const report = await send<{ orders: number; revenuePaise: number }>(app, 'GET', '/admin/reports/sales', ADMIN);
  expect(report.status).toBe(200);
  return report.body;
}

describe('cancelling a recent order, cross-examination', () => {
  // "`POST /orders/:id/cancel` cancels a `placed` order: every line's stock is restored, `status` becomes `cancelled`, and the response is `200` with the order."
  it('restores the full quantity of lines that were built up by repeated adds and edits', async () => {
    const app = createApp();
    await addToCart(app, ALICE, 'p-tea', 2);
    await addToCart(app, ALICE, 'p-pen', 1);
    await addToCart(app, ALICE, 'p-tea', 3);
    const edited = await send(app, 'PATCH', '/cart/items/p-pen', ALICE, { quantity: 50 });
    expect(edited.status).toBe(200);
    await addToCart(app, ALICE, 'p-lamp', 5);
    const order = await checkout(app, ALICE);
    expect(await stocks(app)).toEqual([35, 25, 100, 0, 60, 150]);

    const cancelled = await act<Order>(app, 'cancel', order.id, ALICE);

    expect(cancelled.status).toBe(200);
    expect(cancelled.body.status).toBe('cancelled');
    expect(cancelled.body.lines.map((line) => line.quantity)).toEqual([5, 50, 5]);
    expect(cancelled.body.totalPaise).toBe(874500);
    expect(await stocks(app)).toEqual([40, 25, 100, 5, 60, 200]);
  });

  // "It is allowed up to and including 30 minutes after `createdAt`. Later gives `409 cancel_window_closed`, and nothing changes."
  it('keeps the window closed when the minute of the hour or the time of day looks recent again', async () => {
    const { app, setElapsed } = clockedApp();
    const order = await buy(app, ALICE, 'p-tea', 2);

    setElapsed(65 * MINUTE);
    await expectRefusal(app, 'cancel', order.id, ALICE, 'cancel_window_closed');
    setElapsed((24 * 60 + 10) * MINUTE);
    await expectRefusal(app, 'cancel', order.id, ALICE, 'cancel_window_closed');

    const read = await send<Order>(app, 'GET', '/orders/o-1', ALICE);
    expect(read.body).toEqual(order);
    expect(await stocks(app)).toEqual([38, 25, 100, 5, 60, 200]);
    expect(await salesReport(app)).toEqual({ orders: 1, revenuePaise: 50000 });
  });

  // "It is allowed up to and including 30 minutes after `createdAt`. Later gives `409 cancel_window_closed`, and nothing changes."
  it('lets an admin cancel at exactly thirty minutes and returns the order with only its status changed', async () => {
    const { app, setElapsed } = clockedApp();
    const order = await buy(app, BOB, 'p-rice', 3);

    setElapsed(30 * MINUTE);
    const cancelled = await act<Order>(app, 'cancel', order.id, ADMIN);

    expect(cancelled.status).toBe(200);
    expect(cancelled.body).toEqual({ ...order, status: 'cancelled' });
    expect(cancelled.body.createdAt).toBe('2026-03-04T05:00:00.000Z');
    expect(cancelled.body.totalPaise).toBe(54000);
    expect(await stocks(app)).toEqual([40, 25, 100, 5, 60, 200]);
  });

  // "A cancelled order cannot be refunded (`409 already_refunded` stays only for refunded orders; a cancelled one gives `409 not_cancellable` on refund too)."
  it('leaves stock and sales figures alone when a cancelled order is refunded repeatedly', async () => {
    const app = createApp();
    const first = await buy(app, ALICE, 'p-soap', 2);
    await buy(app, BOB, 'p-book', 1);
    const cancelled = await act<Order>(app, 'cancel', first.id, ALICE);
    expect(cancelled.status).toBe(200);

    await expectRefusal(app, 'refund', first.id, ALICE, 'not_cancellable');
    await expectRefusal(app, 'refund', first.id, ADMIN, 'not_cancellable');

    expect(await stocks(app)).toEqual([40, 25, 100, 5, 59, 200]);
    expect(await salesReport(app)).toEqual({ orders: 1, revenuePaise: 9900 });
  });

  // "An order that is not `placed` gives `409 not_cancellable`, whatever its age."
  it('does not bring a refunded order back into the sales figures when cancelling it is refused', async () => {
    const app = createApp();
    const first = await buy(app, ALICE, 'p-soap', 2);
    await buy(app, BOB, 'p-book', 1);
    const refunded = await act<Order>(app, 'refund', first.id, ALICE);
    expect(refunded.status).toBe(200);

    await expectRefusal(app, 'cancel', first.id, ADMIN, 'not_cancellable');

    const read = await send<Order>(app, 'GET', '/orders/o-1', ALICE);
    expect(read.body.status).toBe('refunded');
    expect(await stocks(app)).toEqual([40, 25, 100, 5, 59, 200]);
    expect(await salesReport(app)).toEqual({ orders: 1, revenuePaise: 9900 });
  });
});
