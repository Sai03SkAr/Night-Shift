import { describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.ts';

type App = ReturnType<typeof createApp>;

interface Reply<T> {
  status: number;
  body: T;
}

interface PageBody {
  orders: { id: string; status: string }[];
  total: number;
}

interface ErrorBody {
  error: { code: string };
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

async function placeOrders(app: App, count: number): Promise<void> {
  for (let placed = 0; placed < count; placed += 1) {
    await send(app, 'POST', '/cart/items', 'token-alice', { productId: 'p-pen', quantity: 1 });
    const order = await send(app, 'POST', '/orders', 'token-alice');
    expect(order.status).toBe(201);
  }
}

async function expectPage(app: App, query: string, ids: string[], total: number): Promise<void> {
  const page = await send<PageBody>(app, 'GET', `/orders${query}`, 'token-alice');
  expect(page.status).toBe(200);
  expect(page.body.orders.map((order) => order.id)).toEqual(ids);
  expect(page.body.total).toBe(total);
}

function orderIds(count: number): string[] {
  return Array.from({ length: count }, (_, index) => `o-${index + 1}`);
}

describe('paging through my orders, further boundaries', () => {
  // "`limit` is an integer from 1 to 50 and `offset` an integer of 0 or more."
  it('accepts an offset above the largest limit and reaches the orders beyond the fiftieth', async () => {
    const app = createApp();
    await placeOrders(app, 52);
    await expectPage(app, '?offset=51', ['o-52'], 52);
    await expectPage(app, '?limit=50&offset=50', ['o-51', 'o-52'], 52);
  });

  // "An offset past the end gives an empty list with the correct `total`."
  it('leaves nothing for a second page when there are exactly as many orders as the largest limit', async () => {
    const app = createApp();
    await placeOrders(app, 50);
    await expectPage(app, '?limit=50', orderIds(50), 50);
    await expectPage(app, '?limit=50&offset=50', [], 50);
  });

  // "Either may be left out: no `limit` means all remaining orders, no `offset` means 0."
  it('returns only the last order one step before the end and none at the end when no limit is given', async () => {
    const app = createApp();
    await placeOrders(app, 3);
    await expectPage(app, '?offset=2', ['o-3'], 3);
    await expectPage(app, '?offset=3', [], 3);
  });

  // "`GET /orders?limit=n&offset=m` returns part of the caller's orders, oldest first, as `200 { "orders": [...], "total": t }`."
  it('returns just what remains when the limit reaches beyond the last order', async () => {
    const app = createApp();
    await placeOrders(app, 4);
    await expectPage(app, '?limit=3&offset=2', ['o-3', 'o-4'], 4);
    await expectPage(app, '?limit=50&offset=3', ['o-4'], 4);
  });

  // "`GET /orders?limit=n&offset=m` returns part of the caller's orders, oldest first, as `200 { "orders": [...], "total": t }`."
  it('keeps the first page the same when a newer order is placed', async () => {
    const app = createApp();
    await placeOrders(app, 3);
    await expectPage(app, '?limit=2', ['o-1', 'o-2'], 3);
    await placeOrders(app, 1);
    await expectPage(app, '?limit=2', ['o-1', 'o-2'], 4);
  });

  // "`total` is the number of all the caller's orders, not the number on the page."
  it('still counts and pages an order of the caller after an admin refunds it', async () => {
    const app = createApp();
    await placeOrders(app, 2);
    const refund = await send(app, 'POST', '/orders/o-1/refund', 'token-admin');
    expect(refund.status).toBe(200);
    const page = await send<PageBody>(app, 'GET', '/orders?limit=1', 'token-alice');
    expect(page.status).toBe(200);
    expect(page.body.orders.map((order) => [order.id, order.status])).toEqual([['o-1', 'refunded']]);
    expect(page.body.total).toBe(2);
  });

  // "Otherwise `422 invalid_input`."
  it('rejects bad paging values even for a customer who has no orders', async () => {
    const app = createApp();
    for (const query of ['limit=51', 'limit=0&offset=-1']) {
      const reply = await send<ErrorBody>(app, 'GET', `/orders?${query}`, 'token-bob');
      expect(reply.status).toBe(422);
      expect(reply.body.error.code).toBe('invalid_input');
    }
  });
});
