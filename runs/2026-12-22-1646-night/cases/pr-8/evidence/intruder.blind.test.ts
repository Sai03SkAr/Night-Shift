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
  subtotalPaise: number;
  discountPaise: number;
  totalPaise: number;
}

interface ErrorBody {
  error: { code: string };
}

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

async function placeAliceTeaOrder(app: App): Promise<string> {
  const added = await send(app, 'POST', '/cart/items', 'token-alice', { productId: 'p-tea', quantity: 2 });
  expect(added.status).toBe(200);
  const order = await send<OrderBody>(app, 'POST', '/orders', 'token-alice');
  expect(order.status).toBe(201);
  return order.body.id;
}

async function expectError(app: App, method: string, path: string, status: number, code: string, token?: string): Promise<void> {
  const reply = await send<ErrorBody>(app, method, path, token);
  expect(reply.status).toBe(status);
  expect(reply.body.error.code).toBe(code);
}

async function expectAliceOrderStatus(app: App, id: string, status: string): Promise<void> {
  const order = await send<OrderBody>(app, 'GET', `/orders/${id}`, 'token-alice');
  expect(order.body.status).toBe(status);
}

async function teaStock(app: App): Promise<number> {
  const product = await send<{ stock: number }>(app, 'GET', '/products/p-tea');
  return product.body.stock;
}

describe('attacks on order cancellation', () => {
  // S1: "A customer can read or change only their own orders, cart and account; other customers' orders answer 404, never 403."
  it('does not let another customer cancel an order', async () => {
    const app = createApp();
    const id = await placeAliceTeaOrder(app);

    await expectError(app, 'POST', `/orders/${id}/cancel`, 404, 'not_found', 'token-bob');

    await expectAliceOrderStatus(app, id, 'placed');
    expect(await teaStock(app)).toBe(38);
  });

  // S1: "other customers' orders answer 404, never 403."
  it('hides the state of an expired or cancelled order from another customer', async () => {
    let current = new Date('2026-03-04T05:00:00.000Z');
    const app = createApp({ now: () => current });
    const expired = await placeAliceTeaOrder(app);
    const cancelled = await placeAliceTeaOrder(app);
    const own = await send(app, 'POST', `/orders/${cancelled}/cancel`, 'token-alice');
    expect(own.status).toBe(200);
    current = new Date('2026-03-04T06:00:00.000Z');

    await expectError(app, 'POST', `/orders/${expired}/cancel`, 404, 'not_found', 'token-bob');
    await expectError(app, 'POST', `/orders/${cancelled}/cancel`, 404, 'not_found', 'token-bob');
    await expectError(app, 'POST', `/orders/${cancelled}/refund`, 404, 'not_found', 'token-bob');
  });

  // S1: "A customer can read or change only their own orders, cart and account"
  it('refuses to cancel an order for a missing, unknown or malformed token', async () => {
    const app = createApp();
    const id = await placeAliceTeaOrder(app);

    for (const token of [undefined, 'token-mallory', 'token-alice extra']) {
      await expectError(app, 'POST', `/orders/${id}/cancel`, 401, 'unauthenticated', token);
    }

    await expectAliceOrderStatus(app, id, 'placed');
    expect(await teaStock(app)).toBe(38);
  });

  // S2: "Prices, totals and discounts are never taken from the client; they are recomputed on the server from seeded product prices and coupons."
  it('ignores forged money fields and quantities sent with a cancellation', async () => {
    const app = createApp();
    const id = await placeAliceTeaOrder(app);

    const reply = await send<OrderBody>(app, 'POST', `/orders/${id}/cancel`, 'token-alice', {
      subtotalPaise: 9999999,
      discountPaise: 9999999,
      totalPaise: -9999999,
      lines: [{ productId: 'p-tea', quantity: 50, unitPaise: 1, linePaise: 50 }],
    });

    expect(reply.status).toBe(200);
    expect(reply.body).toMatchObject({ subtotalPaise: 50000, discountPaise: 0, totalPaise: 50000, status: 'cancelled' });
    expect(await teaStock(app)).toBe(40);
  });

  // S3: "User text is never run as a query, path or code; it is only compared with known ids and codes, and unknown values give 404 or 422."
  it('treats path, query and code shaped order ids as unknown on cancel', async () => {
    const app = createApp();
    const id = await placeAliceTeaOrder(app);
    const hostileIds = [
      '__proto__',
      'constructor',
      'toString',
      `..%2Forders%2F${id}`,
      `${id}%27%20OR%20%271%27%3D%271`,
      `${id}%00`,
      'x'.repeat(4000),
    ];

    for (const hostileId of hostileIds) {
      await expectError(app, 'POST', `/orders/${hostileId}/cancel`, 404, 'not_found', 'token-admin');
    }

    await expectAliceOrderStatus(app, id, 'placed');
  });

  // S4: "Admin routes refuse non-admins with 403 (and unauthenticated callers with 401)."
  it('keeps the sales report closed to customers and anonymous callers after a cancellation', async () => {
    const app = createApp();
    const id = await placeAliceTeaOrder(app);
    const own = await send(app, 'POST', `/orders/${id}/cancel`, 'token-alice');
    expect(own.status).toBe(200);

    await expectError(app, 'GET', '/admin/reports/sales', 403, 'forbidden', 'token-alice');
    await expectError(app, 'GET', '/admin/reports/sales', 401, 'unauthenticated');
  });
});
