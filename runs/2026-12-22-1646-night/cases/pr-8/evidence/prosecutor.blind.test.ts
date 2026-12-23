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
  totalPaise: number;
}

interface CartBody {
  lines: { productId: string; quantity: number }[];
  totalPaise: number;
}

interface ErrorBody {
  error: { code: string };
}

const MINUTE = 60_000;
const WINDOW = 30 * MINUTE;
const A_DAY = 24 * 60 * MINUTE;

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

function clockedApp(): { app: App; advance: (ms: number) => void } {
  let current = Date.parse('2026-03-04T05:00:00.000Z');
  const app = createApp({ now: () => new Date(current) });
  const advance = (ms: number): void => {
    current += ms;
  };
  return { app, advance };
}

async function addToCart(app: App, token: string, productId: string, quantity: number): Promise<void> {
  const added = await send<CartBody>(app, 'POST', '/cart/items', token, { productId, quantity });
  expect(added.status).toBe(200);
}

async function checkout(app: App, token: string): Promise<OrderBody> {
  const placed = await send<OrderBody>(app, 'POST', '/orders', token);
  expect(placed.status).toBe(201);
  return placed.body;
}

async function placeOrder(app: App, token: string, productId: string, quantity: number): Promise<OrderBody> {
  await addToCart(app, token, productId, quantity);
  return checkout(app, token);
}

function cancel<T = ErrorBody>(app: App, id: string, token: string): Promise<Reply<T>> {
  return send<T>(app, 'POST', `/orders/${id}/cancel`, token);
}

function refund<T = ErrorBody>(app: App, id: string, token: string): Promise<Reply<T>> {
  return send<T>(app, 'POST', `/orders/${id}/refund`, token);
}

async function expectError(pending: Promise<Reply<ErrorBody>>, status: number, code: string): Promise<void> {
  const reply = await pending;
  expect(reply.status).toBe(status);
  expect(reply.body.error.code).toBe(code);
}

async function stockOf(app: App, productId: string): Promise<number> {
  const product = await send<{ stock: number }>(app, 'GET', `/products/${productId}`);
  return product.body.stock;
}

async function statusOf(app: App, id: string, token: string): Promise<string> {
  const order = await send<OrderBody>(app, 'GET', `/orders/${id}`, token);
  return order.body.status;
}

async function salesReport(app: App): Promise<{ orders: number; revenuePaise: number }> {
  const report = await send<{ orders: number; revenuePaise: number }>(app, 'GET', '/admin/reports/sales', 'token-admin');
  return report.body;
}

describe('cancelling a recent order', () => {
  // "`POST /orders/:id/cancel` cancels a `placed` order: every line's stock is restored, `status` becomes `cancelled`, and the response is `200` with the order."
  it('cancels a placed order, restores every line and leaves the cart and other orders alone', async () => {
    const { app } = clockedApp();
    await addToCart(app, 'token-alice', 'p-lamp', 5);
    await addToCart(app, 'token-alice', 'p-tea', 2);
    const mine = await checkout(app, 'token-alice');
    const theirs = await placeOrder(app, 'token-bob', 'p-soap', 4);
    await addToCart(app, 'token-alice', 'p-pen', 3);

    const reply = await cancel<OrderBody>(app, mine.id, 'token-alice');

    expect(reply.status).toBe(200);
    // 5 lamps at 129900 plus 2 teas at 25000
    expect(reply.body).toMatchObject({ id: mine.id, customer: 'alice', status: 'cancelled', totalPaise: 699500 });
    expect(await statusOf(app, mine.id, 'token-alice')).toBe('cancelled');
    expect(await stockOf(app, 'p-lamp')).toBe(5);
    expect(await stockOf(app, 'p-tea')).toBe(40);
    expect(await stockOf(app, 'p-soap')).toBe(96);
    expect(await statusOf(app, theirs.id, 'token-bob')).toBe('placed');
    const cart = await send<CartBody>(app, 'GET', '/cart', 'token-alice');
    expect(cart.body.lines).toMatchObject([{ productId: 'p-pen', quantity: 3 }]);
    expect(cart.body.totalPaise).toBe(6000);
  });

  // "It is allowed up to and including 30 minutes after `createdAt`."
  it('allows cancelling at exactly thirty minutes after creation', async () => {
    const { app, advance } = clockedApp();
    const order = await placeOrder(app, 'token-alice', 'p-tea', 2);
    advance(WINDOW);

    const reply = await cancel<OrderBody>(app, order.id, 'token-alice');

    expect(reply.status).toBe(200);
    expect(reply.body.status).toBe('cancelled');
    expect(await stockOf(app, 'p-tea')).toBe(40);
  });

  // "Later gives `409 cancel_window_closed`, and nothing changes."
  it('refuses to cancel one millisecond after the window and changes nothing', async () => {
    const { app, advance } = clockedApp();
    const order = await placeOrder(app, 'token-alice', 'p-tea', 2);
    await addToCart(app, 'token-alice', 'p-pen', 3);
    advance(WINDOW + 1);

    await expectError(cancel(app, order.id, 'token-alice'), 409, 'cancel_window_closed');
    await expectError(cancel(app, order.id, 'token-admin'), 409, 'cancel_window_closed');

    expect(await statusOf(app, order.id, 'token-alice')).toBe('placed');
    expect(await stockOf(app, 'p-tea')).toBe(38);
    expect(await salesReport(app)).toEqual({ orders: 1, revenuePaise: 50000 });
    const cart = await send<CartBody>(app, 'GET', '/cart', 'token-alice');
    expect(cart.body.totalPaise).toBe(6000);
  });

  // "An order that is not `placed` gives `409 not_cancellable`, whatever its age."
  it('rejects a second cancel both inside and after the window without restoring stock twice', async () => {
    const { app, advance } = clockedApp();
    const order = await placeOrder(app, 'token-alice', 'p-tea', 2);
    await placeOrder(app, 'token-bob', 'p-tea', 5);
    expect((await cancel<OrderBody>(app, order.id, 'token-alice')).status).toBe(200);

    await expectError(cancel(app, order.id, 'token-alice'), 409, 'not_cancellable');
    advance(A_DAY);
    await expectError(cancel(app, order.id, 'token-alice'), 409, 'not_cancellable');

    // 40 in the seed, less the 5 still held by the other order
    expect(await stockOf(app, 'p-tea')).toBe(35);
  });

  // "An order that is not `placed` gives `409 not_cancellable`, whatever its age."
  it('rejects cancelling a refunded order whether it is fresh or old', async () => {
    const { app, advance } = clockedApp();
    const order = await placeOrder(app, 'token-alice', 'p-tea', 2);
    expect((await refund<OrderBody>(app, order.id, 'token-alice')).status).toBe(200);

    await expectError(cancel(app, order.id, 'token-alice'), 409, 'not_cancellable');
    advance(A_DAY);
    await expectError(cancel(app, order.id, 'token-alice'), 409, 'not_cancellable');

    expect(await statusOf(app, order.id, 'token-alice')).toBe('refunded');
    expect(await stockOf(app, 'p-tea')).toBe(40);
  });

  // "Visibility is the same as `GET /orders/:id`: own order, or any order for an admin; otherwise `404 not_found`."
  it('hides another customer\'s order and unknown orders from a cancel request', async () => {
    const { app } = clockedApp();
    const order = await placeOrder(app, 'token-alice', 'p-tea', 2);

    await expectError(cancel(app, order.id, 'token-bob'), 404, 'not_found');
    await expectError(cancel(app, 'o-999', 'token-alice'), 404, 'not_found');

    expect(await statusOf(app, order.id, 'token-alice')).toBe('placed');
    expect(await stockOf(app, 'p-tea')).toBe(38);
  });

  // "Visibility is the same as `GET /orders/:id`: own order, or any order for an admin; otherwise `404 not_found`."
  it('lets an admin cancel a customer\'s order', async () => {
    const { app } = clockedApp();
    const order = await placeOrder(app, 'token-alice', 'p-tea', 2);

    const reply = await cancel<OrderBody>(app, order.id, 'token-admin');

    expect(reply.status).toBe(200);
    expect(reply.body).toMatchObject({ id: order.id, customer: 'alice', status: 'cancelled' });
    expect(await statusOf(app, order.id, 'token-alice')).toBe('cancelled');
    expect(await stockOf(app, 'p-tea')).toBe(40);
  });

  // "A cancelled order cannot be refunded (`409 already_refunded` stays only for refunded orders; a cancelled one gives `409 not_cancellable` on refund too)."
  it('rejects refunding a cancelled order while a refunded one still says already refunded', async () => {
    const { app } = clockedApp();
    const cancelled = await placeOrder(app, 'token-alice', 'p-tea', 2);
    const refunded = await placeOrder(app, 'token-alice', 'p-soap', 4);
    expect((await cancel<OrderBody>(app, cancelled.id, 'token-alice')).status).toBe(200);
    expect((await refund<OrderBody>(app, refunded.id, 'token-alice')).status).toBe(200);

    await expectError(refund(app, cancelled.id, 'token-alice'), 409, 'not_cancellable');
    await expectError(refund(app, cancelled.id, 'token-admin'), 409, 'not_cancellable');
    await expectError(refund(app, refunded.id, 'token-alice'), 409, 'already_refunded');

    expect(await statusOf(app, cancelled.id, 'token-alice')).toBe('cancelled');
    expect(await stockOf(app, 'p-tea')).toBe(40);
    expect(await stockOf(app, 'p-soap')).toBe(100);
  });

  // "Cancelled orders do not count in the sales report."
  it('drops a cancelled order from the sales report count and revenue', async () => {
    const { app } = clockedApp();
    const order = await placeOrder(app, 'token-alice', 'p-tea', 2);
    await placeOrder(app, 'token-bob', 'p-soap', 4);
    // 2 teas at 25000 plus 4 soaps at 4500
    expect(await salesReport(app)).toEqual({ orders: 2, revenuePaise: 68000 });

    expect((await cancel<OrderBody>(app, order.id, 'token-alice')).status).toBe(200);

    expect(await salesReport(app)).toEqual({ orders: 1, revenuePaise: 18000 });
  });
});
