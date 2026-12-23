import { describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.ts';

type App = ReturnType<typeof createApp>;

interface PageBody {
  orders: { id: string; customer: string }[];
  total: number;
}

interface ErrorBody {
  error: { code: string };
}

async function send<T>(app: App, method: string, path: string, token: string, body?: unknown): Promise<{ status: number; body: T }> {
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

/** A fresh app whose clock moves one second forward each time it is read, so "oldest" is unambiguous. */
function newApp(): App {
  const start = Date.parse('2026-03-04T05:00:00.000Z');
  let ticks = 0;
  return createApp({ now: () => new Date(start + 1000 * ticks++) });
}

/** Places one single-pen order per token, in the given order, so the ids are o-1, o-2, ... */
async function appWithOrders(tokens: string[]): Promise<App> {
  const app = newApp();
  for (const token of tokens) {
    const added = await send(app, 'POST', '/cart/items', token, { productId: 'p-pen', quantity: 1 });
    expect(added.status).toBe(200);
    const placed = await send(app, 'POST', '/orders', token);
    expect(placed.status).toBe(201);
  }
  return app;
}

function appWithAliceOrders(count: number): Promise<App> {
  return appWithOrders(Array.from({ length: count }, () => 'token-alice'));
}

/** The order ids o-first to o-last, both included. */
function idRange(first: number, last: number): string[] {
  return Array.from({ length: last - first + 1 }, (_, index) => `o-${first + index}`);
}

async function expectPage(app: App, path: string, ids: string[], total: number, token = 'token-alice'): Promise<void> {
  const reply = await send<PageBody>(app, 'GET', path, token);
  expect(reply.status, path).toBe(200);
  expect(reply.body.orders.map((order) => order.id), path).toEqual(ids);
  expect(reply.body.total, path).toBe(total);
}

async function expectInvalid(app: App, queries: string[]): Promise<void> {
  for (const query of queries) {
    const reply = await send<ErrorBody>(app, 'GET', `/orders?${query}`, 'token-alice');
    expect(reply.status, query).toBe(422);
    expect(reply.body.error.code, query).toBe('invalid_input');
  }
}

describe('paging through my orders', () => {
  // "`GET /orders?limit=n&offset=m` returns part of the caller's orders, oldest first, as `200 { "orders": [...], "total": t }`."
  it('returns the requested slice of only the caller\'s orders, oldest first', async () => {
    const app = await appWithOrders(['token-alice', 'token-bob', 'token-alice', 'token-alice', 'token-alice']);
    await expectPage(app, '/orders?limit=2&offset=1', ['o-3', 'o-4'], 4);
    await expectPage(app, '/orders?limit=50&offset=0', ['o-2'], 1, 'token-bob');
  });

  // "`total` is the number of all the caller's orders, not the number on the page."
  it('counts every order of the caller in total, however small the page is', async () => {
    const app = await appWithOrders(['token-alice', 'token-bob', 'token-alice', 'token-bob', 'token-alice']);
    await expectPage(app, '/orders?limit=1', ['o-1'], 3);
    await expectPage(app, '/orders?limit=1&offset=1', ['o-4'], 2, 'token-bob');
  });

  // "It is included with or without paging."
  it('includes total when no paging is asked for, also for a caller with no orders', async () => {
    const app = await appWithOrders(['token-alice', 'token-bob', 'token-alice']);
    await expectPage(app, '/orders', ['o-1', 'o-3'], 2);
    await expectPage(app, '/orders', [], 0, 'token-admin');
  });

  // "`limit` is an integer from 1 to 50 and `offset` an integer of 0 or more."
  it('accepts the smallest and largest limit and an offset of zero', async () => {
    const app = await appWithAliceOrders(51);
    await expectPage(app, '/orders?limit=1&offset=0', ['o-1'], 51);
    await expectPage(app, '/orders?limit=50&offset=0', idRange(1, 50), 51);
  });

  // "Otherwise `422 invalid_input`."
  it('rejects a limit that is not an integer from 1 to 50', async () => {
    const app = await appWithAliceOrders(1);
    await expectInvalid(app, ['limit=0', 'limit=51', 'limit=-1', 'limit=1.5', 'limit=abc']);
  });

  // "Otherwise `422 invalid_input`."
  it('rejects an offset that is not an integer of zero or more', async () => {
    const app = await appWithAliceOrders(1);
    await expectInvalid(app, ['offset=-1', 'offset=1.5', 'offset=abc', 'limit=10&offset=-1']);
  });

  // "Either may be left out: no `limit` means all remaining orders, no `offset` means 0."
  it('returns everything remaining without a limit and starts at the oldest without an offset', async () => {
    const app = await appWithAliceOrders(52);
    await expectPage(app, '/orders?offset=0', idRange(1, 52), 52);
    await expectPage(app, '/orders?offset=1', idRange(2, 52), 52);
    await expectPage(app, '/orders?limit=2', ['o-1', 'o-2'], 52);
  });

  // "An offset past the end gives an empty list with the correct `total`."
  it('gives an empty page with the right total once the offset passes the last order', async () => {
    const app = await appWithOrders(['token-alice', 'token-alice', 'token-bob', 'token-alice']);
    await expectPage(app, '/orders?offset=2', ['o-4'], 3);
    await expectPage(app, '/orders?offset=3', [], 3);
    await expectPage(app, '/orders?offset=4', [], 3);
    await expectPage(app, '/orders?limit=50&offset=1000', [], 3);
  });
});
