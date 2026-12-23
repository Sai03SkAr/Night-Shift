import { describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.ts';

type App = ReturnType<typeof createApp>;

interface Reply {
  status: number;
  body: unknown;
}

interface IdBody {
  id: string;
}

interface ErrorBody {
  error: { code: string };
}

interface ProductBody {
  stock: number;
}

interface CartBody {
  lines: { productId: string; quantity: number }[];
  totalPaise: number;
}

async function send(app: App, method: string, path: string, token?: string, body?: unknown): Promise<Reply> {
  const headers: Record<string, string> = {};
  if (token !== undefined) headers['Authorization'] = `Bearer ${token}`;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const response = await app.request(path, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  return { status: response.status, body: JSON.parse(text) as unknown };
}

function shopWithClock() {
  let current = new Date('2026-01-15T12:00:00.000Z');
  const app = createApp({ now: () => current });

  async function placeOrder(at: string, token: string, productId: string, quantity: number): Promise<string> {
    current = new Date(at);
    const added = await send(app, 'POST', '/cart/items', token, { productId, quantity });
    expect(added.status).toBe(200);
    const order = await send(app, 'POST', '/orders', token);
    expect(order.status).toBe(201);
    return (order.body as IdBody).id;
  }

  return { app, placeOrder };
}

// One order each side of both edges of January 2026: 25000, 18000, 4500 and 9900 paise.
async function shopAroundJanuary(): Promise<App> {
  const { app, placeOrder } = shopWithClock();
  await placeOrder('2025-12-31T23:59:59.999Z', 'token-alice', 'p-tea', 1);
  await placeOrder('2026-01-01T00:00:00.000Z', 'token-bob', 'p-rice', 1);
  await placeOrder('2026-01-31T23:59:59.999Z', 'token-alice', 'p-soap', 1);
  await placeOrder('2026-02-01T00:00:00.000Z', 'token-bob', 'p-book', 1);
  return app;
}

function sales(app: App, query: string, token?: string): Promise<Reply> {
  return send(app, 'GET', `/admin/reports/sales${query}`, token);
}

async function expectSales(app: App, query: string, orders: number, revenuePaise: number): Promise<void> {
  const reply = await sales(app, query, 'token-admin');
  expect(reply.status).toBe(200);
  expect(reply.body).toEqual({ orders, revenuePaise });
}

async function expectRefused(app: App, query: string, status: number, code: string, token?: string): Promise<void> {
  const reply = await sales(app, query, token);
  expect(reply.status, query).toBe(status);
  expect((reply.body as ErrorBody).error.code, query).toBe(code);
}

async function expectInvalidDates(app: App, queries: string[]): Promise<void> {
  for (const query of queries) {
    await expectRefused(app, query, 422, 'invalid_input', 'token-admin');
  }
}

describe('date range for the sales report', () => {
  // "`GET /admin/reports/sales?from=2026-01-01&to=2026-01-31` counts only orders created on those days, in UTC, including both the first and the last day in full."
  it('counts the first and last millisecond of the range and nothing outside it', async () => {
    const app = await shopAroundJanuary();
    await expectSales(app, '?from=2026-01-01&to=2026-01-31', 2, 22500);
    await expectSales(app, '?from=2026-01-02&to=2026-01-30', 0, 0);
  });

  // "Either may be used alone."
  it('counts everything from the start of the given day when only from is sent', async () => {
    const app = await shopAroundJanuary();
    await expectSales(app, '?from=2026-01-01', 3, 32400);
    await expectSales(app, '?from=2026-02-01', 1, 9900);
  });

  // "Either may be used alone."
  it('counts everything up to the end of the given day when only to is sent', async () => {
    const app = await shopAroundJanuary();
    await expectSales(app, '?to=2026-01-31', 3, 47500);
    await expectSales(app, '?to=2025-12-31', 1, 25000);
  });

  // "Dates must be real calendar dates in the form `YYYY-MM-DD`; `2026-02-30` or `2026-1-5` gives `422 invalid_input`."
  it('refuses impossible or badly written dates in either parameter', async () => {
    const values = ['2026-02-30', '2026-02-29', '2026-04-31', '2026-13-01', '2026-01-00', '2026-1-5', '20260105', '05-01-2026', '2026-01-05T00:00:00Z'];
    const queries = values.flatMap((value) => [`?from=${value}`, `?to=${value}`]);
    await expectInvalidDates(createApp(), queries);
  });

  // "Dates must be real calendar dates in the form `YYYY-MM-DD`; `2026-02-30` or `2026-1-5` gives `422 invalid_input`."
  it('accepts real dates at month ends including a leap day', async () => {
    const app = createApp();
    await expectSales(app, '?from=2026-02-28&to=2026-04-30', 0, 0);
    await expectSales(app, '?from=2028-02-29&to=2028-02-29', 0, 0);
  });

  // "`from` later than `to` gives `422 invalid_input`."
  it('refuses a range that starts after it ends', async () => {
    await expectInvalidDates(createApp(), ['?from=2026-01-02&to=2026-01-01', '?from=2027-01-01&to=2026-12-31']);
  });

  // "The same day is allowed."
  it('counts the whole of a single day when from and to are equal', async () => {
    const { app, placeOrder } = shopWithClock();
    await placeOrder('2025-12-31T23:59:59.999Z', 'token-alice', 'p-tea', 1);
    await placeOrder('2026-01-01T00:00:00.000Z', 'token-bob', 'p-rice', 1);
    await placeOrder('2026-01-01T23:59:59.999Z', 'token-alice', 'p-soap', 1);
    await placeOrder('2026-01-02T00:00:00.000Z', 'token-bob', 'p-book', 1);
    await expectSales(app, '?from=2026-01-01&to=2026-01-01', 2, 22500);
  });

  // "Without dates the report is unchanged, and refunded and cancelled orders are still left out."
  it('leaves refunded and cancelled orders out and changes no stock or cart', async () => {
    const { app, placeOrder } = shopWithClock();
    const at = '2026-01-15T12:00:00.000Z';
    await placeOrder(at, 'token-alice', 'p-tea', 1);
    const refundedId = await placeOrder(at, 'token-alice', 'p-rice', 1);
    const cancelledId = await placeOrder(at, 'token-bob', 'p-soap', 1);
    await placeOrder(at, 'token-bob', 'p-book', 2);
    expect((await send(app, 'POST', `/orders/${refundedId}/refund`, 'token-alice')).status).toBe(200);
    expect((await send(app, 'POST', `/orders/${cancelledId}/cancel`, 'token-bob')).status).toBe(200);
    expect((await send(app, 'POST', '/cart/items', 'token-alice', { productId: 'p-pen', quantity: 3 })).status).toBe(200);

    await expectSales(app, '', 2, 44800);
    await expectSales(app, '?from=2026-01-15&to=2026-01-15', 2, 44800);

    const tea = await send(app, 'GET', '/products/p-tea');
    expect((tea.body as ProductBody).stock).toBe(39);
    const book = await send(app, 'GET', '/products/p-book');
    expect((book.body as ProductBody).stock).toBe(58);
    const cart = (await send(app, 'GET', '/cart', 'token-alice')).body as CartBody;
    expect(cart.lines).toMatchObject([{ productId: 'p-pen', quantity: 3 }]);
    expect(cart.totalPaise).toBe(6000);
  });

  // "Without dates the report is unchanged, and refunded and cancelled orders are still left out."
  it('still shows the report to admins only', async () => {
    const app = createApp();
    await expectSales(app, '', 0, 0);
    await expectRefused(app, '', 403, 'forbidden', 'token-alice');
    await expectRefused(app, '', 401, 'unauthenticated');
  });
});
