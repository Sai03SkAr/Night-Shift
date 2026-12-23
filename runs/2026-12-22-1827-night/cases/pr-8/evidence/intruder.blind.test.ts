import { describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.ts';

type App = ReturnType<typeof createApp>;

interface Reply {
  status: number;
  body: unknown;
}

interface OrderBody {
  id: string;
}

async function send(app: App, method: string, path: string, token?: string, rawBody?: string): Promise<Reply> {
  const headers: Record<string, string> = {};
  if (token !== undefined) headers['Authorization'] = token;
  if (rawBody !== undefined) headers['Content-Type'] = 'application/json';
  const response = await app.request(path, { method, headers, body: rawBody });
  const text = await response.text();
  return { status: response.status, body: JSON.parse(text) as unknown };
}

const ALICE = 'Bearer token-alice';
const BOB = 'Bearer token-bob';

async function placeTeaOrder(app: App): Promise<string> {
  const item = JSON.stringify({ productId: 'p-tea', quantity: 2 });
  const added = await send(app, 'POST', '/cart/items', ALICE, item);
  expect(added.status).toBe(200);
  const order = await send(app, 'POST', '/orders', ALICE);
  expect(order.status).toBe(201);
  return (order.body as OrderBody).id;
}

function cancel(app: App, id: string, token?: string, rawBody?: string): Promise<Reply> {
  return send(app, 'POST', `/orders/${id}/cancel`, token, rawBody);
}

function expectError(reply: Reply, status: number, code: string): void {
  expect(reply.status).toBe(status);
  expect(reply.body).toMatchObject({ error: { code } });
}

async function expectTeaOrderUntouched(app: App, id: string): Promise<void> {
  const order = await send(app, 'GET', `/orders/${id}`, ALICE);
  expect(order.body).toMatchObject({ status: 'placed' });
  const tea = await send(app, 'GET', '/products/p-tea');
  expect(tea.body).toMatchObject({ stock: 38 });
}

describe('attacks on order cancellation and the routes it touched', () => {
  // S1: "A customer can read or change only their own orders, cart and account; other customers' orders answer 404, never 403."
  it('hides another customer order from cancel and refund in every order state', async () => {
    let clock = new Date('2026-03-04T05:00:00.000Z');
    const app = createApp({ now: () => clock });
    const open = await placeTeaOrder(app);
    expectError(await cancel(app, open, BOB), 404, 'not_found');
    await expectTeaOrderUntouched(app, open);

    clock = new Date('2026-03-04T06:00:00.000Z');
    expectError(await cancel(app, open, BOB), 404, 'not_found');

    const closed = await placeTeaOrder(app);
    const own = await cancel(app, closed, ALICE);
    expect(own.status).toBe(200);
    expectError(await cancel(app, closed, BOB), 404, 'not_found');
    expectError(await send(app, 'POST', `/orders/${closed}/refund`, BOB), 404, 'not_found');
  });

  // S1: "A customer can read or change only their own orders, cart and account; other customers' orders answer 404, never 403."
  it('refuses to cancel an order for a missing, malformed or unknown token', async () => {
    const app = createApp();
    const id = await placeTeaOrder(app);
    const tokens = [undefined, 'token-alice', 'Basic token-alice', 'Bearer  token-alice', 'Bearer token-mallory'];
    for (const token of tokens) {
      expectError(await cancel(app, id, token), 401, 'unauthenticated');
    }
    await expectTeaOrderUntouched(app, id);
  });

  // S4: "Admin routes refuse non-admins with 403 (and unauthenticated callers with 401)."
  it('keeps the sales report away from customers and anonymous callers', async () => {
    const app = createApp();
    await placeTeaOrder(app);
    expectError(await send(app, 'GET', '/admin/reports/sales', ALICE), 403, 'forbidden');
    expectError(await send(app, 'GET', '/admin/reports/sales?role=admin', BOB), 403, 'forbidden');
    expectError(await send(app, 'GET', '/admin/reports/sales'), 401, 'unauthenticated');
  });

  // S2: "Prices, totals and discounts are never taken from the client; they are recomputed on the server from seeded product prices and coupons."
  it('ignores forged money and quantities sent with a cancellation', async () => {
    const app = createApp();
    const id = await placeTeaOrder(app);
    const forged = JSON.stringify({
      subtotalPaise: 9999999,
      discountPaise: -9999999,
      totalPaise: 1,
      lines: [{ productId: 'p-tea', quantity: 50, unitPaise: 1, linePaise: 50 }],
    });
    const reply = await cancel(app, id, ALICE, forged);
    expect(reply.status).toBe(200);
    expect(reply.body).toMatchObject({
      status: 'cancelled',
      subtotalPaise: 50000,
      discountPaise: 0,
      totalPaise: 50000,
      lines: [{ productId: 'p-tea', quantity: 2, unitPaise: 25000, linePaise: 50000 }],
    });
    const tea = await send(app, 'GET', '/products/p-tea');
    expect(tea.body).toMatchObject({ stock: 40 });
  });

  // S3: "User text is never run as a query, path or code; it is only compared with known ids and codes, and unknown values give 404 or 422."
  it('treats path-like, query-like and prototype order ids as unknown when cancelling', async () => {
    const app = createApp();
    const id = await placeTeaOrder(app);
    const hostile = [
      '__proto__',
      'constructor',
      'toString',
      '%2E%2E%2Fo-1',
      'x%2F..%2Fo-1',
      'o-1%00',
      'o-1%27%20OR%20%271%27%3D%271',
      '%24%7Bprocess.exit()%7D',
    ];
    for (const value of hostile) {
      expectError(await cancel(app, value, ALICE), 404, 'not_found');
    }
    await expectTeaOrderUntouched(app, id);
  });

  // S6: "Bad or huge input gets a 4xx (400, 413 or 422), never a crash or 5xx."
  it('never answers a server error to bad or huge input on the cancel route', async () => {
    const bodies = ['{not json', 'null', '[1,2,3]', '['.repeat(5000), JSON.stringify({ note: 'x'.repeat(11000) })];
    for (const body of bodies) {
      const app = createApp();
      const id = await placeTeaOrder(app);
      const reply = await cancel(app, id, ALICE, body);
      expect(reply.status).toBeLessThan(500);
    }
    for (const badId of ['a'.repeat(4000), '%E0%A4%A']) {
      const reply = await cancel(createApp(), badId, ALICE);
      expect(reply.status).toBeGreaterThanOrEqual(400);
      expect(reply.status).toBeLessThan(500);
    }
  });
});
