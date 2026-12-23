import { describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.ts';

type App = ReturnType<typeof createApp>;

interface Reply<T> {
  status: number;
  text: string;
  body: T;
}

interface OrderBody {
  id: string;
  customer: string;
  status: string;
  totalPaise: number;
}

interface ErrorBody {
  error: { code: string };
}

interface StockBody {
  stock: number;
}

interface SalesBody {
  orders: number;
  revenuePaise: number;
}

const ALICE = 'token-alice';
const BOB = 'token-bob';
const ADMIN = 'token-admin';

async function send<T>(app: App, method: string, path: string, token: string, payload?: string): Promise<Reply<T>> {
  const headers: Record<string, string> = { Authorization: `Bearer ${token}` };
  if (payload !== undefined) headers['Content-Type'] = 'application/json';
  const response = await app.request(path, { method, headers, body: payload });
  const text = await response.text();
  return { status: response.status, text, body: JSON.parse(text) as T };
}

async function placeOrder(app: App, token: string, productId: string, quantity: number): Promise<string> {
  const added = await send(app, 'POST', '/cart/items', token, JSON.stringify({ productId, quantity }));
  expect(added.status).toBe(200);
  const order = await send<OrderBody>(app, 'POST', '/orders', token);
  expect(order.status).toBe(201);
  return order.body.id;
}

async function statusOf(app: App, orderId: string): Promise<string> {
  const order = await send<OrderBody>(app, 'GET', `/orders/${orderId}`, ADMIN);
  return order.body.status;
}

async function stockOf(app: App, productId: string): Promise<number> {
  const product = await send<StockBody>(app, 'GET', `/products/${productId}`, ADMIN);
  return product.body.stock;
}

async function sales(app: App): Promise<SalesBody> {
  const report = await send<SalesBody>(app, 'GET', '/admin/reports/sales', ADMIN);
  expect(report.status).toBe(200);
  return report.body;
}

describe('blind attacks on order cancellation', () => {
  // S1: "A customer can read or change only their own orders, cart and account; other customers' orders answer 404, never 403."
  it('changes only the order in the path when the body and query name a stranger order', async () => {
    const app = createApp();
    const victim = await placeOrder(app, ALICE, 'p-lamp', 2);
    const toCancel = await placeOrder(app, BOB, 'p-tea', 1);
    const toRefund = await placeOrder(app, BOB, 'p-pen', 4);
    const forged = JSON.stringify({ id: victim, orderId: victim, customer: 'alice' });
    const query = `?id=${victim}&orderId=${victim}`;

    const cancelled = await send<OrderBody>(app, 'POST', `/orders/${toCancel}/cancel${query}`, BOB, forged);
    const refunded = await send<OrderBody>(app, 'POST', `/orders/${toRefund}/refund${query}`, BOB, forged);

    expect(cancelled.status).toBe(200);
    expect(cancelled.body).toMatchObject({ id: toCancel, customer: 'bob', status: 'cancelled' });
    expect(refunded.status).toBe(200);
    expect(refunded.body).toMatchObject({ id: toRefund, customer: 'bob', status: 'refunded' });
    expect(await statusOf(app, victim)).toBe('placed');
    expect(await stockOf(app, 'p-lamp')).toBe(3);
  });

  // S1: "A customer can read or change only their own orders, cart and account; other customers' orders answer 404, never 403."
  it('gives a stranger sending a broken body the same answer for a real order and a missing one', async () => {
    const app = createApp();
    const victim = await placeOrder(app, ALICE, 'p-book', 2);

    for (const action of ['cancel', 'refund']) {
      const real = await send<ErrorBody>(app, 'POST', `/orders/${victim}/${action}`, BOB, '{');
      const missing = await send<ErrorBody>(app, 'POST', `/orders/o-999/${action}`, BOB, '{');

      expect([400, 404]).toContain(real.status);
      expect(real.status).toBe(missing.status);
      expect(real.body.error.code).toBe(missing.body.error.code);
    }
    expect(await statusOf(app, victim)).toBe('placed');
    expect(await stockOf(app, 'p-book')).toBe(58);
  });

  // S2: "Prices, totals and discounts are never taken from the client; they are recomputed on the server from seeded product prices and coupons."
  it('restores the ordered quantities when a refund arrives with forged lines and totals', async () => {
    const app = createApp();
    const orderId = await placeOrder(app, ALICE, 'p-tea', 3);
    const forged = JSON.stringify({
      lines: [{ productId: 'p-lamp', quantity: 50, unitPaise: 1, linePaise: 50 }],
      subtotalPaise: 1,
      discountPaise: 999999,
      totalPaise: -5000,
      status: 'placed',
    });

    const refunded = await send<OrderBody>(app, 'POST', `/orders/${orderId}/refund`, ALICE, forged);

    expect(refunded.status).toBe(200);
    expect(refunded.body).toMatchObject({ status: 'refunded', totalPaise: 75000 });
    expect(await stockOf(app, 'p-tea')).toBe(40);
    expect(await stockOf(app, 'p-lamp')).toBe(5);
    expect(await sales(app)).toEqual({ orders: 0, revenuePaise: 0 });
  });

  // S2: "Prices, totals and discounts are never taken from the client; they are recomputed on the server from seeded product prices and coupons."
  it('counts a checkout in the sales report even when the client claims it is already cancelled', async () => {
    const app = createApp();
    const added = await send(app, 'POST', '/cart/items', BOB, JSON.stringify({ productId: 'p-tea', quantity: 1 }));
    expect(added.status).toBe(200);
    const forged = JSON.stringify({ status: 'cancelled', totalPaise: 0, customer: 'alice', id: 'o-99' });

    const order = await send<OrderBody>(app, 'POST', '/orders', BOB, forged);

    expect(order.status).toBe(201);
    expect(order.body).toMatchObject({ id: 'o-1', customer: 'bob', status: 'placed', totalPaise: 25000 });
    expect(await sales(app)).toEqual({ orders: 1, revenuePaise: 25000 });
  });

  // S5: "Errors never reveal secrets, tokens or stack traces; unexpected failures return a fixed `internal_error` body."
  it('leaks no token, stack trace or order data in refused cancellation replies', async () => {
    const app = createApp();
    const orderId = await placeOrder(app, ALICE, 'p-soap', 2);
    const path = `/orders/${orderId}/cancel`;

    const stranger = await send<ErrorBody>(app, 'POST', path, BOB);
    const unknown = await send<ErrorBody>(app, 'POST', path, 'token-mallory');
    expect((await send(app, 'POST', path, ALICE)).status).toBe(200);
    const repeated = await send<ErrorBody>(app, 'POST', path, ALICE);

    expect([stranger.status, stranger.body.error.code]).toEqual([404, 'not_found']);
    expect([unknown.status, unknown.body.error.code]).toEqual([401, 'unauthenticated']);
    expect([repeated.status, repeated.body.error.code]).toEqual([409, 'not_cancellable']);
    for (const reply of [stranger, unknown, repeated]) {
      expect(Object.keys(reply.body)).toEqual(['error']);
      expect(reply.text).not.toMatch(/token-|node_modules|\.ts:\d|"stack"|p-soap|alice/i);
    }
  });
});
