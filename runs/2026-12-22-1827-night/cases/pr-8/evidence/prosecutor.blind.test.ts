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
  lines: { productId: string; quantity: number; linePaise: number }[];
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

interface CartBody {
  lines: { productId: string; quantity: number }[];
}

const CREATED_AT = '2026-01-02T03:00:00.000Z';
const MINUTE = 60_000;
const WINDOW = 30 * MINUTE;
const ONE_DAY = 24 * 60 * MINUTE;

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

function openShop() {
  let time = Date.parse(CREATED_AT);
  const app = createApp({ now: () => new Date(time) });
  const wait = (ms: number): void => {
    time += ms;
  };
  return { app, wait };
}

async function addToCart(app: App, token: string, productId: string, quantity: number): Promise<void> {
  const reply = await send<CartBody>(app, 'POST', '/cart/items', token, { productId, quantity });
  expect(reply.status).toBe(200);
}

async function checkout(app: App, token: string): Promise<OrderBody> {
  const reply = await send<OrderBody>(app, 'POST', '/orders', token);
  expect(reply.status).toBe(201);
  return reply.body;
}

// Alice buys 2 teas (2 x 25000) and 3 pens (3 x 2000): 56000 paise.
async function aliceOrders(app: App): Promise<OrderBody> {
  await addToCart(app, 'token-alice', 'p-tea', 2);
  await addToCart(app, 'token-alice', 'p-pen', 3);
  return checkout(app, 'token-alice');
}

// Bob buys 5 teas (5 x 25000): 125000 paise.
async function bobOrders(app: App): Promise<OrderBody> {
  await addToCart(app, 'token-bob', 'p-tea', 5);
  return checkout(app, 'token-bob');
}

function cancel<T = ErrorBody>(app: App, id: string, token: string): Promise<Reply<T>> {
  return send<T>(app, 'POST', `/orders/${id}/cancel`, token);
}

function refund<T = ErrorBody>(app: App, id: string, token: string): Promise<Reply<T>> {
  return send<T>(app, 'POST', `/orders/${id}/refund`, token);
}

function expectError(reply: Reply<ErrorBody>, status: number, code: string): void {
  expect(reply.status).toBe(status);
  expect(reply.body.error.code).toBe(code);
}

async function expectStock(app: App, tea: number, pen: number): Promise<void> {
  const teaReply = await send<{ stock: number }>(app, 'GET', '/products/p-tea');
  const penReply = await send<{ stock: number }>(app, 'GET', '/products/p-pen');
  expect([teaReply.body.stock, penReply.body.stock]).toEqual([tea, pen]);
}

async function expectStatus(app: App, id: string, token: string, status: string): Promise<void> {
  const reply = await send<OrderBody>(app, 'GET', `/orders/${id}`, token);
  expect(reply.body.status).toBe(status);
}

async function expectReport(app: App, orders: number, revenuePaise: number): Promise<void> {
  const reply = await send<ReportBody>(app, 'GET', '/admin/reports/sales', 'token-admin');
  expect(reply.status).toBe(200);
  expect(reply.body).toEqual({ orders, revenuePaise });
}

describe('cancelling a recent order', () => {
  // "`POST /orders/:id/cancel` cancels a `placed` order: every line's stock is restored, `status` becomes `cancelled`, and the response is `200` with the order."
  it('cancels a placed order, restores every line of stock and leaves other data alone', async () => {
    const { app } = openShop();
    const order = await aliceOrders(app);
    const other = await bobOrders(app);
    await addToCart(app, 'token-alice', 'p-pen', 4);
    await expectStock(app, 33, 197);

    const reply = await cancel<OrderBody>(app, order.id, 'token-alice');

    expect(reply.status).toBe(200);
    expect(reply.body).toEqual({ ...order, status: 'cancelled' });
    expect(reply.body.totalPaise).toBe(56000);
    await expectStock(app, 35, 200);
    await expectStatus(app, order.id, 'token-alice', 'cancelled');
    await expectStatus(app, other.id, 'token-bob', 'placed');
    const cart = await send<CartBody>(app, 'GET', '/cart', 'token-alice');
    expect(cart.body.lines.map((line) => [line.productId, line.quantity])).toEqual([['p-pen', 4]]);
  });

  // "It is allowed up to and including 30 minutes after `createdAt`."
  it('still allows cancelling exactly thirty minutes after the order was created', async () => {
    const { app, wait } = openShop();
    const order = await aliceOrders(app);
    wait(WINDOW);

    const reply = await cancel<OrderBody>(app, order.id, 'token-alice');

    expect(reply.status).toBe(200);
    expect(reply.body.status).toBe('cancelled');
    await expectStock(app, 40, 200);
  });

  // "Later gives `409 cancel_window_closed`, and nothing changes."
  it('refuses to cancel one millisecond after the window and changes nothing', async () => {
    const { app, wait } = openShop();
    const order = await aliceOrders(app);
    wait(WINDOW + 1);

    expectError(await cancel(app, order.id, 'token-alice'), 409, 'cancel_window_closed');

    await expectStock(app, 38, 197);
    await expectStatus(app, order.id, 'token-alice', 'placed');
    await expectReport(app, 1, 56000);
  });

  // "An order that is not `placed` gives `409 not_cancellable`, whatever its age."
  it('answers not_cancellable for a refunded order both when fresh and when old', async () => {
    const { app, wait } = openShop();
    const order = await aliceOrders(app);
    expect((await refund<OrderBody>(app, order.id, 'token-alice')).status).toBe(200);

    expectError(await cancel(app, order.id, 'token-alice'), 409, 'not_cancellable');
    wait(ONE_DAY);
    expectError(await cancel(app, order.id, 'token-alice'), 409, 'not_cancellable');

    await expectStock(app, 40, 200);
    await expectStatus(app, order.id, 'token-alice', 'refunded');
  });

  // "An order that is not `placed` gives `409 not_cancellable`, whatever its age."
  it('does not cancel the same order twice or restore its stock again', async () => {
    const { app, wait } = openShop();
    const order = await aliceOrders(app);
    await bobOrders(app);
    expect((await cancel<OrderBody>(app, order.id, 'token-alice')).status).toBe(200);

    expectError(await cancel(app, order.id, 'token-alice'), 409, 'not_cancellable');
    wait(ONE_DAY);
    expectError(await cancel(app, order.id, 'token-alice'), 409, 'not_cancellable');

    await expectStock(app, 35, 200);
  });

  // "Visibility is the same as `GET /orders/:id`: own order, or any order for an admin; otherwise `404 not_found`."
  it('hides another customer order and unknown ids behind not_found', async () => {
    const { app, wait } = openShop();
    const order = await aliceOrders(app);

    expectError(await cancel(app, order.id, 'token-bob'), 404, 'not_found');
    expectError(await cancel(app, 'o-999', 'token-alice'), 404, 'not_found');
    await expectStock(app, 38, 197);
    await expectStatus(app, order.id, 'token-alice', 'placed');
    wait(ONE_DAY);
    expectError(await cancel(app, order.id, 'token-bob'), 404, 'not_found');
  });

  // "Visibility is the same as `GET /orders/:id`: own order, or any order for an admin; otherwise `404 not_found`."
  it('lets an admin cancel a customer order', async () => {
    const { app } = openShop();
    const order = await aliceOrders(app);

    const reply = await cancel<OrderBody>(app, order.id, 'token-admin');

    expect(reply.status).toBe(200);
    expect(reply.body.customer).toBe('alice');
    expect(reply.body.status).toBe('cancelled');
    await expectStock(app, 40, 200);
  });

  // "A cancelled order cannot be refunded (`409 already_refunded` stays only for refunded orders; a cancelled one gives `409 not_cancellable` on refund too)."
  it('refuses to refund a cancelled order while a refunded one still says already_refunded', async () => {
    const { app } = openShop();
    const cancelled = await aliceOrders(app);
    const refunded = await bobOrders(app);
    expect((await cancel<OrderBody>(app, cancelled.id, 'token-alice')).status).toBe(200);
    expect((await refund<OrderBody>(app, refunded.id, 'token-bob')).status).toBe(200);

    expectError(await refund(app, cancelled.id, 'token-alice'), 409, 'not_cancellable');
    expectError(await refund(app, cancelled.id, 'token-admin'), 409, 'not_cancellable');
    expectError(await refund(app, refunded.id, 'token-bob'), 409, 'already_refunded');

    await expectStock(app, 40, 200);
    await expectStatus(app, cancelled.id, 'token-alice', 'cancelled');
  });

  // "Cancelled orders do not count in the sales report."
  it('leaves cancelled orders out of the sales report count and revenue', async () => {
    const { app } = openShop();
    const order = await aliceOrders(app);
    await bobOrders(app);
    await expectReport(app, 2, 181000);

    expect((await cancel<OrderBody>(app, order.id, 'token-alice')).status).toBe(200);

    await expectReport(app, 1, 125000);
  });
});
