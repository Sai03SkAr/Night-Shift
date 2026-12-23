import { describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.ts';

type App = ReturnType<typeof createApp>;

interface Reply<T> {
  status: number;
  body: T;
}

interface OrderBody {
  id: string;
  status: string;
}

interface ErrorBody {
  error: { code: string };
}

interface ProductBody {
  stock: number;
}

interface SalesBody {
  orders: number;
  revenuePaise: number;
}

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

function clockedApp(start: string): { app: App; setTime: (iso: string) => void } {
  let current = new Date(start);
  const app = createApp({ now: () => current });
  return {
    app,
    setTime: (iso: string) => {
      current = new Date(iso);
    },
  };
}

async function addToCart(app: App, token: string, productId: string, quantity: number): Promise<void> {
  const added = await send<unknown>(app, 'POST', '/cart/items', token, { productId, quantity });
  expect(added.status).toBe(200);
}

async function checkout(app: App, token: string): Promise<OrderBody> {
  const placed = await send<OrderBody>(app, 'POST', '/orders', token);
  expect(placed.status).toBe(201);
  return placed.body;
}

async function buy(app: App, token: string, productId: string, quantity: number): Promise<OrderBody> {
  await addToCart(app, token, productId, quantity);
  return checkout(app, token);
}

function cancel<T = OrderBody>(app: App, orderId: string, token: string): Promise<Reply<T>> {
  return send<T>(app, 'POST', `/orders/${orderId}/cancel`, token);
}

async function stockOf(app: App, productId: string): Promise<number> {
  const product = await send<ProductBody>(app, 'GET', `/products/${productId}`, 'token-alice');
  return product.body.stock;
}

describe('cancelling a recent order, cross-examination', () => {
  // "It is allowed up to and including 30 minutes after `createdAt`."
  it('counts the window from when the order was created rather than from when the cart was filled', async () => {
    const { app, setTime } = clockedApp('2026-05-10T10:00:00.000Z');
    await addToCart(app, 'token-alice', 'p-soap', 4);
    setTime('2026-05-10T10:20:00.000Z');
    const order = await checkout(app, 'token-alice');
    setTime('2026-05-10T10:45:00.000Z');
    const reply = await cancel(app, order.id, 'token-alice');
    expect(reply.status).toBe(200);
    expect(reply.body.status).toBe('cancelled');
    expect(await stockOf(app, 'p-soap')).toBe(100);
  });

  // "It is allowed up to and including 30 minutes after `createdAt`."
  it('allows cancelling one millisecond before the limit of an order created at the end of a minute', async () => {
    const { app, setTime } = clockedApp('2026-05-10T10:00:59.999Z');
    const order = await buy(app, 'token-bob', 'p-pen', 7);
    setTime('2026-05-10T10:30:59.998Z');
    const reply = await cancel(app, order.id, 'token-bob');
    expect(reply.status).toBe(200);
    expect(reply.body.status).toBe('cancelled');
    expect(await stockOf(app, 'p-pen')).toBe(200);
  });

  // "Visibility is the same as `GET /orders/:id`: own order, or any order for an admin; otherwise `404 not_found`."
  it('answers an admin cancelling an order id that does not exist with not_found', async () => {
    const app = createApp();
    await buy(app, 'token-alice', 'p-book', 3);
    const reply = await cancel<ErrorBody>(app, 'o-2', 'token-admin');
    expect(reply.status).toBe(404);
    expect(reply.body.error.code).toBe('not_found');
    expect(await stockOf(app, 'p-book')).toBe(57);
  });

  // "`POST /orders/:id/cancel` cancels a `placed` order: every line's stock is restored, `status` becomes `cancelled`, and the response is `200` with the order."
  it('lets a waiting customer check out once a cancellation brings the stock back', async () => {
    const app = createApp();
    await addToCart(app, 'token-bob', 'p-lamp', 2);
    const first = await buy(app, 'token-alice', 'p-lamp', 5);
    const blocked = await send<ErrorBody>(app, 'POST', '/orders', 'token-bob');
    expect(blocked.status).toBe(409);
    expect(blocked.body.error.code).toBe('out_of_stock');
    const reply = await cancel(app, first.id, 'token-alice');
    expect(reply.status).toBe(200);
    await checkout(app, 'token-bob');
    expect(await stockOf(app, 'p-lamp')).toBe(3);
  });

  // "An order that is not `placed` gives `409 not_cancellable`, whatever its age."
  it('does not release stock held by a newer order when a cancelled order is cancelled again', async () => {
    const app = createApp();
    const first = await buy(app, 'token-alice', 'p-lamp', 5);
    const cancelled = await cancel(app, first.id, 'token-alice');
    expect(cancelled.status).toBe(200);
    await buy(app, 'token-bob', 'p-lamp', 5);
    const again = await cancel<ErrorBody>(app, first.id, 'token-alice');
    expect(again.status).toBe(409);
    expect(again.body.error.code).toBe('not_cancellable');
    expect(await stockOf(app, 'p-lamp')).toBe(0);
  });

  // "A cancelled order cannot be refunded (`409 already_refunded` stays only for refunded orders; a cancelled one gives `409 not_cancellable` on refund too)."
  it('keeps answering already_refunded for a refunded order after a refused cancellation of it', async () => {
    const app = createApp();
    const order = await buy(app, 'token-alice', 'p-rice', 2);
    const refunded = await send<OrderBody>(app, 'POST', `/orders/${order.id}/refund`, 'token-alice');
    expect(refunded.status).toBe(200);
    const refused = await cancel<ErrorBody>(app, order.id, 'token-admin');
    expect(refused.status).toBe(409);
    expect(refused.body.error.code).toBe('not_cancellable');
    const again = await send<ErrorBody>(app, 'POST', `/orders/${order.id}/refund`, 'token-alice');
    expect(again.status).toBe(409);
    expect(again.body.error.code).toBe('already_refunded');
    expect(await stockOf(app, 'p-rice')).toBe(25);
  });

  // "Cancelled orders do not count in the sales report."
  it('counts only the replacement order when a customer cancels and then buys again', async () => {
    const app = createApp();
    const first = await buy(app, 'token-alice', 'p-tea', 2);
    const cancelled = await cancel(app, first.id, 'token-alice');
    expect(cancelled.status).toBe(200);
    await buy(app, 'token-alice', 'p-rice', 3);
    const report = await send<SalesBody>(app, 'GET', '/admin/reports/sales', 'token-admin');
    expect(report.status).toBe(200);
    expect(report.body).toEqual({ orders: 1, revenuePaise: 54000 });
  });
});
