import { describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.ts';

type App = ReturnType<typeof createApp>;

interface ReplyBody {
  id?: string;
  status?: string;
  orders?: number;
  revenuePaise?: number;
  error?: { code: string };
}

interface Reply {
  status: number;
  body: ReplyBody;
}

interface RequestOptions {
  token?: string;
  headers?: Record<string, string>;
  raw?: string;
}

async function send(app: App, method: string, path: string, options: RequestOptions = {}): Promise<Reply> {
  const headers: Record<string, string> = { ...options.headers };
  if (options.token !== undefined) headers['Authorization'] = `Bearer ${options.token}`;
  if (options.raw !== undefined) headers['Content-Type'] = 'application/json';
  const response = await app.request(path, { method, headers, body: options.raw });
  const text = await response.text();
  return { status: response.status, body: JSON.parse(text) as ReplyBody };
}

async function placeOrder(app: App, token: string, productId: string, coupon?: string): Promise<string> {
  const item = JSON.stringify({ productId, quantity: 1 });
  const added = await send(app, 'POST', '/cart/items', { token, raw: item });
  expect(added.status).toBe(200);
  if (coupon !== undefined) {
    const applied = await send(app, 'POST', '/cart/coupon', { token, raw: JSON.stringify({ code: coupon }) });
    expect(applied.status).toBe(200);
  }
  const order = await send(app, 'POST', '/orders', { token });
  expect(order.status).toBe(201);
  return String(order.body.id);
}

function expectError(reply: Reply, status: number, code: string): void {
  expect(reply.status).toBe(status);
  expect(reply.body.error?.code).toBe(code);
}

async function expectOrderStatus(app: App, id: string, status: string): Promise<void> {
  const order = await send(app, 'GET', `/orders/${id}`, { token: 'token-alice' });
  expect(order.status).toBe(200);
  expect(order.body.status).toBe(status);
}

describe('blind attacks on order cancellation', () => {
  // S1: "A customer can read or change only their own orders, cart and account; other customers' orders answer 404, never 403."
  it('does not reveal to another customer that an order has outlived its cancel window', async () => {
    let clock = new Date('2026-03-04T05:00:00.000Z');
    const app = createApp({ now: () => clock });
    const id = await placeOrder(app, 'token-alice', 'p-pen');
    clock = new Date('2026-03-05T05:00:00.000Z');

    const stranger = await send(app, 'POST', `/orders/${id}/cancel`, { token: 'token-bob' });
    expectError(stranger, 404, 'not_found');
    const owner = await send(app, 'POST', `/orders/${id}/cancel`, { token: 'token-alice' });
    expectError(owner, 409, 'cancel_window_closed');
    await expectOrderStatus(app, id, 'placed');
  });

  // S1: "A customer can read or change only their own orders, cart and account; other customers' orders answer 404, never 403."
  it('ignores a forged identity or role sent with a cancel or refund of a stranger order', async () => {
    const app = createApp();
    const id = await placeOrder(app, 'token-alice', 'p-lamp');
    const forged: RequestOptions = {
      token: 'token-bob',
      headers: { 'X-User-Id': 'alice', 'X-Role': 'admin' },
      raw: JSON.stringify({ customer: 'bob', userId: 'alice', role: 'admin' }),
    };

    for (const action of ['cancel', 'refund']) {
      const reply = await send(app, 'POST', `/orders/${id}/${action}?userId=alice&role=admin`, forged);
      expectError(reply, 404, 'not_found');
    }
    await expectOrderStatus(app, id, 'placed');
  });

  // S3: "User text is never run as a query, path or code; it is only compared with known ids and codes, and unknown values give 404 or 422."
  it('does not normalise near miss order ids into a real order on cancel or refund', async () => {
    const app = createApp();
    const id = await placeOrder(app, 'token-alice', 'p-book');

    for (const nearMiss of ['O-1', 'o-01', 'o-1%20', '%20o-1', 'o-1.0', 'o-1%00']) {
      for (const action of ['cancel', 'refund']) {
        const reply = await send(app, 'POST', `/orders/${nearMiss}/${action}`, { token: 'token-alice' });
        expectError(reply, 404, 'not_found');
      }
    }
    await expectOrderStatus(app, id, 'placed');
  });

  // S6: "Bad or huge input gets a 4xx (400, 413 or 422), never a crash or 5xx."
  it('answers broken ids and junk bodies on refund with a client error and keeps the order cancelled', async () => {
    const app = createApp();
    const id = await placeOrder(app, 'token-alice', 'p-soap');
    const cancelled = await send(app, 'POST', `/orders/${id}/cancel`, { token: 'token-alice' });
    expect(cancelled.status).toBe(200);

    for (const badId of ['%', '%E0%A4%A', '9'.repeat(3000)]) {
      const reply = await send(app, 'POST', `/orders/${badId}/refund`, { token: 'token-alice' });
      expectError(reply, 404, 'not_found');
    }
    for (const raw of ['{"status":', 'null', '[[[[', 'x'.repeat(5000)]) {
      const reply = await send(app, 'POST', `/orders/${id}/refund`, { token: 'token-alice', raw });
      expect(reply.status).toBeGreaterThanOrEqual(400);
      expect(reply.status).toBeLessThan(500);
    }
    await expectOrderStatus(app, id, 'cancelled');
  });

  // S2: "Prices, totals and discounts are never taken from the client; they are recomputed on the server from seeded product prices and coupons."
  it('keeps discounted sales revenue server computed when forged figures follow a cancellation', async () => {
    const app = createApp();
    const cancelledId = await placeOrder(app, 'token-alice', 'p-tea', 'WELCOME10');
    await placeOrder(app, 'token-bob', 'p-lamp', 'FLAT200');
    const cancelled = await send(app, 'POST', `/orders/${cancelledId}/cancel`, { token: 'token-alice' });
    expect(cancelled.status).toBe(200);

    const raw = JSON.stringify({ status: 'placed', totalPaise: 9999999, discountPaise: 0 });
    const refund = await send(app, 'POST', `/orders/${cancelledId}/refund`, { token: 'token-admin', raw });
    expectError(refund, 409, 'not_cancellable');

    const report = await send(app, 'GET', '/admin/reports/sales?orders=99&revenuePaise=1&status=cancelled', {
      token: 'token-admin',
    });
    expect(report.status).toBe(200);
    expect(report.body).toEqual({ orders: 1, revenuePaise: 109900 });
  });
});
