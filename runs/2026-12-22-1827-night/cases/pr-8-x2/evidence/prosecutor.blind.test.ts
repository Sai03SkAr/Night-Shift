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

type Line = [productId: string, quantity: number];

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

async function placeOrder(app: App, token: string, lines: Line[]): Promise<string> {
  await fillCart(app, token, lines);
  const order = await send<OrderBody>(app, 'POST', '/orders', token);
  expect(order.status).toBe(201);
  return order.body.id;
}

function cancel<T = OrderBody>(app: App, id: string, token: string): Promise<Reply<T>> {
  return send<T>(app, 'POST', `/orders/${id}/cancel`, token);
}

async function stockOf(app: App, productId: string): Promise<number> {
  const product = await send<{ stock: number }>(app, 'GET', `/products/${productId}`);
  return product.body.stock;
}

async function cartOf(app: App, token: string): Promise<unknown> {
  const cart = await send(app, 'GET', '/cart', token);
  return cart.body;
}

async function salesReport(app: App): Promise<unknown> {
  const report = await send(app, 'GET', '/admin/reports/sales', 'token-admin');
  return report.body;
}

async function statusOf(app: App, id: string, token: string): Promise<string> {
  const order = await send<OrderBody>(app, 'GET', `/orders/${id}`, token);
  return order.body.status;
}

function appWithClock(start: string): { app: App; setTime: (time: string) => void } {
  let current = start;
  const app = createApp({ now: () => new Date(current) });
  const setTime = (time: string): void => {
    current = time;
  };
  return { app, setTime };
}

describe('cancelling a recent order, cross-examination', () => {
  // "`POST /orders/:id/cancel` cancels a `placed` order: every line's stock is restored, `status` becomes `cancelled`, and the response is `200` with the order."
  it('adds back only the cancelled quantities when another customer bought the same products afterwards', async () => {
    const app = createApp();
    const first = await placeOrder(app, 'token-alice', [['p-lamp', 3], ['p-tea', 10]]);
    await placeOrder(app, 'token-bob', [['p-lamp', 2], ['p-tea', 5]]);

    const reply = await cancel(app, first, 'token-alice');

    expect(reply.status).toBe(200);
    expect(await stockOf(app, 'p-lamp')).toBe(3);
    expect(await stockOf(app, 'p-tea')).toBe(35);
  });

  // "`POST /orders/:id/cancel` cancels a `placed` order: every line's stock is restored, `status` becomes `cancelled`, and the response is `200` with the order."
  it('shows the order as cancelled on later reads while the other order of the customer stays placed', async () => {
    const app = createApp();
    const first = await placeOrder(app, 'token-alice', [['p-pen', 3]]);
    await placeOrder(app, 'token-alice', [['p-book', 2]]);

    await cancel(app, first, 'token-alice');

    expect(await statusOf(app, first, 'token-alice')).toBe('cancelled');
    const list = await send<{ orders: OrderBody[] }>(app, 'GET', '/orders', 'token-alice');
    expect(list.body.orders.map((order) => order.status)).toEqual(['cancelled', 'placed']);
    expect(await stockOf(app, 'p-pen')).toBe(200);
    expect(await stockOf(app, 'p-book')).toBe(58);
  });

  // "`POST /orders/:id/cancel` cancels a `placed` order: every line's stock is restored, `status` becomes `cancelled`, and the response is `200` with the order."
  it('leaves the pending carts of both customers as they were after a cancellation', async () => {
    const app = createApp();
    const id = await placeOrder(app, 'token-alice', [['p-pen', 5]]);
    await fillCart(app, 'token-alice', [['p-book', 1]]);
    await fillCart(app, 'token-bob', [['p-soap', 2]]);
    const aliceBefore = await cartOf(app, 'token-alice');
    const bobBefore = await cartOf(app, 'token-bob');

    const reply = await cancel(app, id, 'token-alice');

    expect(reply.status).toBe(200);
    expect(await cartOf(app, 'token-alice')).toEqual(aliceBefore);
    expect(await cartOf(app, 'token-bob')).toEqual(bobBefore);
  });

  // "It is allowed up to and including 30 minutes after `createdAt`."
  it('allows cancelling thirty minutes later when the window runs into a new year', async () => {
    const { app, setTime } = appWithClock('2026-12-31T23:50:00.000Z');
    const id = await placeOrder(app, 'token-bob', [['p-rice', 4]]);
    setTime('2027-01-01T00:20:00.000Z');

    const reply = await cancel(app, id, 'token-bob');

    expect(reply.status).toBe(200);
    expect(reply.body.status).toBe('cancelled');
    expect(await stockOf(app, 'p-rice')).toBe(25);
  });

  // "Later gives `409 cancel_window_closed`, and nothing changes."
  it('keeps the pending cart, coupon, stock and sales figures when a late cancellation is refused', async () => {
    const { app, setTime } = appWithClock('2026-05-06T10:00:00.000Z');
    const id = await placeOrder(app, 'token-alice', [['p-tea', 2]]);
    await fillCart(app, 'token-alice', [['p-lamp', 1]]);
    const coupon = await send(app, 'POST', '/cart/coupon', 'token-alice', { code: 'FLAT200' });
    expect(coupon.status).toBe(200);
    const cartBefore = await cartOf(app, 'token-alice');
    setTime('2026-05-06T10:31:00.000Z');

    const reply = await cancel<ErrorBody>(app, id, 'token-alice');

    expect(reply.status).toBe(409);
    expect(reply.body.error.code).toBe('cancel_window_closed');
    expect(await cartOf(app, 'token-alice')).toEqual(cartBefore);
    expect(await stockOf(app, 'p-tea')).toBe(38);
    expect(await stockOf(app, 'p-lamp')).toBe(5);
    expect(await salesReport(app)).toEqual({ orders: 1, revenuePaise: 50000 });
  });

  // "An order that is not `placed` gives `409 not_cancellable`, whatever its age."
  it('refuses an admin cancelling a refunded order without restoring its stock a second time', async () => {
    const app = createApp();
    const first = await placeOrder(app, 'token-alice', [['p-tea', 4]]);
    await placeOrder(app, 'token-bob', [['p-tea', 1]]);
    const refund = await send(app, 'POST', `/orders/${first}/refund`, 'token-alice');
    expect(refund.status).toBe(200);

    const reply = await cancel<ErrorBody>(app, first, 'token-admin');

    expect(reply.status).toBe(409);
    expect(reply.body.error.code).toBe('not_cancellable');
    expect(await stockOf(app, 'p-tea')).toBe(39);
    expect(await statusOf(app, first, 'token-alice')).toBe('refunded');
  });

  // "Visibility is the same as `GET /orders/:id`: own order, or any order for an admin; otherwise `404 not_found`."
  it('lets an admin cancel an order the admin placed', async () => {
    const app = createApp();
    const id = await placeOrder(app, 'token-admin', [['p-soap', 4]]);

    const reply = await cancel(app, id, 'token-admin');

    expect(reply.status).toBe(200);
    expect(reply.body.status).toBe('cancelled');
    expect(await stockOf(app, 'p-soap')).toBe(100);
  });

  // "A cancelled order cannot be refunded (`409 already_refunded` stays only for refunded orders; a cancelled one gives `409 not_cancellable` on refund too)."
  it('refuses the owner a refund of an order that an admin cancelled', async () => {
    const app = createApp();
    const id = await placeOrder(app, 'token-bob', [['p-book', 6]]);
    const cancelled = await cancel(app, id, 'token-admin');
    expect(cancelled.status).toBe(200);

    const reply = await send<ErrorBody>(app, 'POST', `/orders/${id}/refund`, 'token-bob');

    expect(reply.status).toBe(409);
    expect(reply.body.error.code).toBe('not_cancellable');
    expect(await statusOf(app, id, 'token-bob')).toBe('cancelled');
    expect(await stockOf(app, 'p-book')).toBe(60);
  });

  // "Cancelled orders do not count in the sales report."
  it('reports no orders and no revenue once every order has been cancelled', async () => {
    const app = createApp();
    const first = await placeOrder(app, 'token-alice', [['p-rice', 2]]);
    const second = await placeOrder(app, 'token-bob', [['p-soap', 3]]);
    expect(await salesReport(app)).toEqual({ orders: 2, revenuePaise: 49500 });

    await cancel(app, first, 'token-alice');
    await cancel(app, second, 'token-bob');

    expect(await salesReport(app)).toEqual({ orders: 0, revenuePaise: 0 });
  });
});
