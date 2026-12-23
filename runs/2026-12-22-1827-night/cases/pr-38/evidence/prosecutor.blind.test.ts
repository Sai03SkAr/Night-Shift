import { describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.ts';

type App = ReturnType<typeof createApp>;

interface ReportBody {
  orders: number;
  revenuePaise: number;
}

interface ErrorBody {
  error: { code: string };
}

interface Reply<T> {
  status: number;
  body: T;
}

interface Shop {
  app: App;
  place: (createdAt: string, token: string, productId: string) => Promise<string>;
}

const SALES = '/admin/reports/sales';

async function send<T>(app: App, method: string, path: string, token: string, body?: unknown): Promise<Reply<T>> {
  const headers: Record<string, string> = { Authorization: `Bearer ${token}` };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const response = await app.request(path, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: response.status, body: (await response.json()) as T };
}

function openShop(): Shop {
  let clock = '2026-01-01T00:00:00.000Z';
  const app = createApp({ now: () => new Date(clock) });
  const place = async (createdAt: string, token: string, productId: string): Promise<string> => {
    clock = createdAt;
    const added = await send(app, 'POST', '/cart/items', token, { productId, quantity: 1 });
    expect(added.status).toBe(200);
    const order = await send<{ id: string }>(app, 'POST', '/orders', token);
    expect(order.status).toBe(201);
    return order.body.id;
  };
  return { app, place };
}

// One order just before January, one at its first instant, one at its last instant, one just after it.
async function shopAroundJanuary(): Promise<Shop> {
  const shop = openShop();
  await shop.place('2025-12-31T23:59:59.999Z', 'token-alice', 'p-pen'); // 2000
  await shop.place('2026-01-01T00:00:00.000Z', 'token-alice', 'p-soap'); // 4500
  await shop.place('2026-01-31T23:59:59.999Z', 'token-bob', 'p-book'); // 9900
  await shop.place('2026-02-01T00:00:00.000Z', 'token-bob', 'p-tea'); // 25000
  return shop;
}

// The same four placed orders, plus a cancelled and a refunded order in the middle of January.
async function shopWithWithdrawnOrders(): Promise<App> {
  const { app, place } = await shopAroundJanuary();
  const cancelled = await place('2026-01-15T12:00:00.000Z', 'token-alice', 'p-rice');
  const cancel = await send(app, 'POST', `/orders/${cancelled}/cancel`, 'token-alice');
  expect(cancel.status).toBe(200);
  const refunded = await place('2026-01-15T13:00:00.000Z', 'token-bob', 'p-tea');
  const refund = await send(app, 'POST', `/orders/${refunded}/refund`, 'token-bob');
  expect(refund.status).toBe(200);
  return app;
}

async function expectReport(app: App, query: string, orders: number, revenuePaise: number): Promise<void> {
  const reply = await send<ReportBody>(app, 'GET', `${SALES}${query}`, 'token-admin');
  expect(reply.status).toBe(200);
  expect(reply.body).toEqual({ orders, revenuePaise });
}

async function expectInvalid(app: App, query: string): Promise<void> {
  const reply = await send<ErrorBody>(app, 'GET', `${SALES}${query}`, 'token-admin');
  expect(reply.status, query).toBe(422);
  expect(reply.body.error.code, query).toBe('invalid_input');
}

async function stockOf(app: App, productId: string): Promise<number> {
  const reply = await send<{ stock: number }>(app, 'GET', `/products/${productId}`, 'token-admin');
  return reply.body.stock;
}

describe('date range for the sales report', () => {
  // "`GET /admin/reports/sales?from=2026-01-01&to=2026-01-31` counts only orders created on those days, in UTC, including both the first and the last day in full."
  it('counts the first and last instants of the range and nothing a millisecond outside it', async () => {
    const { app } = await shopAroundJanuary();
    await expectReport(app, '?from=2026-01-01&to=2026-01-31', 2, 14400);
  });

  // "`GET /admin/reports/sales?from=2026-01-01&to=2026-01-31` counts only orders created on those days, in UTC, including both the first and the last day in full."
  it('only counts orders and leaves stock, carts and order history as they were', async () => {
    const { app } = await shopAroundJanuary();
    await send(app, 'POST', '/cart/items', 'token-alice', { productId: 'p-pen', quantity: 3 });
    await expectReport(app, '?from=2026-01-01&to=2026-01-31', 2, 14400);
    const cart = await send<{ totalPaise: number }>(app, 'GET', '/cart', 'token-alice');
    expect(cart.body.totalPaise).toBe(6000);
    expect(await stockOf(app, 'p-pen')).toBe(199);
    expect(await stockOf(app, 'p-tea')).toBe(39);
    const bobOrders = await send<{ total: number }>(app, 'GET', '/orders', 'token-bob');
    expect(bobOrders.body.total).toBe(2);
  });

  // "Either may be used alone."
  it('counts everything from the start of the given day when only from is sent', async () => {
    const { app } = await shopAroundJanuary();
    await expectReport(app, '?from=2026-01-01', 3, 39400);
  });

  // "Either may be used alone."
  it('counts everything up to the end of the given day when only to is sent', async () => {
    const { app } = await shopAroundJanuary();
    await expectReport(app, '?to=2026-01-31', 3, 16400);
  });

  // "Dates must be real calendar dates in the form `YYYY-MM-DD`; `2026-02-30` or `2026-1-5` gives `422 invalid_input`."
  it('rejects impossible or wrongly written dates in either parameter', async () => {
    const app = createApp();
    const bad = ['2026-02-30', '2026-1-5', '2025-02-29', '2026-04-31', '2026-13-01', '2026-01-00', '20260101', '2026-01-01T00:00:00Z'];
    for (const value of bad) {
      await expectInvalid(app, `?from=${value}`);
      await expectInvalid(app, `?to=${value}`);
    }
  });

  // "Dates must be real calendar dates in the form `YYYY-MM-DD`; `2026-02-30` or `2026-1-5` gives `422 invalid_input`."
  it('accepts the twenty-ninth of February in a leap year', async () => {
    await expectReport(createApp(), '?from=2028-02-29&to=2028-02-29', 0, 0);
  });

  // "`from` later than `to` gives `422 invalid_input`."
  it('rejects a range whose start is after its end, even by one day', async () => {
    const app = createApp();
    await expectInvalid(app, '?from=2026-01-02&to=2026-01-01');
    await expectInvalid(app, '?from=2026-01-01&to=2025-12-31');
  });

  // "The same day is allowed."
  it('reports the whole of a single day when from and to are equal', async () => {
    const { app } = await shopAroundJanuary();
    await expectReport(app, '?from=2026-01-01&to=2026-01-01', 1, 4500);
    await expectReport(app, '?from=2026-01-31&to=2026-01-31', 1, 9900);
  });

  // "Without dates the report is unchanged, and refunded and cancelled orders are still left out."
  it('counts every placed order but no cancelled or refunded one when no dates are sent', async () => {
    const app = await shopWithWithdrawnOrders();
    await expectReport(app, '', 4, 41400);
  });

  // "Without dates the report is unchanged, and refunded and cancelled orders are still left out."
  it('also leaves cancelled and refunded orders out of a date range', async () => {
    const app = await shopWithWithdrawnOrders();
    await expectReport(app, '?from=2026-01-01&to=2026-01-31', 2, 14400);
  });
});
