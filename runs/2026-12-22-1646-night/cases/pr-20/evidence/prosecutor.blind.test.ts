import { describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.ts';

type App = ReturnType<typeof createApp>;

interface Reply<T> {
  status: number;
  body: T;
}

interface PageBody {
  orders: { id: string }[];
  total: number;
}

interface ErrorBody {
  error: { code: string };
}

interface CartBody {
  lines: { productId: string; name: string; quantity: number; unitPaise: number; linePaise: number }[];
  totalPaise: number;
}

interface ProductBody {
  stock: number;
}

const ALICE = 'token-alice';
const BOB = 'token-bob';
const ADMIN = 'token-admin';

// Every reading is one second after the previous one, so "oldest" is well defined.
function newApp(): App {
  let seconds = 0;
  return createApp({ now: () => new Date(Date.UTC(2026, 0, 2, 3, 0, seconds++)) });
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

async function placeOrders(app: App, token: string, count: number): Promise<void> {
  for (let placed = 0; placed < count; placed += 1) {
    await send(app, 'POST', '/cart/items', token, { productId: 'p-pen', quantity: 1 });
    const order = await send(app, 'POST', '/orders', token);
    expect(order.status).toBe(201);
  }
}

async function page(app: App, query: string, token: string = ALICE) {
  const reply = await send<PageBody>(app, 'GET', `/orders${query}`, token);
  return { status: reply.status, ids: reply.body.orders.map((order) => order.id), total: reply.body.total };
}

function orderIds(first: number, last: number): string[] {
  return Array.from({ length: last - first + 1 }, (_, index) => `o-${first + index}`);
}

describe('paging through my orders', () => {
  // "`GET /orders?limit=n&offset=m` returns part of the caller's orders, oldest first, as `200 { "orders": [...], "total": t }`."
  it('returns the requested slice of only the caller orders, oldest first', async () => {
    const app = newApp();
    await placeOrders(app, ALICE, 1);
    await placeOrders(app, BOB, 1);
    await placeOrders(app, ALICE, 3);

    expect(await page(app, '?limit=2&offset=1')).toEqual({ status: 200, ids: ['o-3', 'o-4'], total: 4 });
    expect(await page(app, '?limit=2&offset=3')).toEqual({ status: 200, ids: ['o-5'], total: 4 });
  });

  // "`total` is the number of all the caller's orders, not the number on the page."
  it('counts every order of the caller in total and nobody else orders', async () => {
    const app = newApp();
    await placeOrders(app, ALICE, 3);
    await placeOrders(app, BOB, 2);

    expect(await page(app, '?limit=1')).toEqual({ status: 200, ids: ['o-1'], total: 3 });
    expect(await page(app, '?limit=1', BOB)).toEqual({ status: 200, ids: ['o-4'], total: 2 });
    expect(await page(app, '?limit=1', ADMIN)).toEqual({ status: 200, ids: [], total: 0 });
  });

  // "`total` is the number of all the caller's orders, not the number on the page."
  it('keeps cancelled and refunded orders in the total', async () => {
    const app = newApp();
    await placeOrders(app, ALICE, 3);
    const cancelled = await send(app, 'POST', '/orders/o-1/cancel', ALICE);
    const refunded = await send(app, 'POST', '/orders/o-2/refund', ALICE);
    expect([cancelled.status, refunded.status]).toEqual([200, 200]);

    expect(await page(app, '?limit=1&offset=2')).toEqual({ status: 200, ids: ['o-3'], total: 3 });
    expect(await page(app, '')).toEqual({ status: 200, ids: ['o-1', 'o-2', 'o-3'], total: 3 });
  });

  // "It is included with or without paging."
  it('includes the total when no paging is asked for, even with no orders', async () => {
    const app = newApp();
    await placeOrders(app, ALICE, 2);

    expect(await page(app, '')).toEqual({ status: 200, ids: ['o-1', 'o-2'], total: 2 });
    expect(await page(app, '', BOB)).toEqual({ status: 200, ids: [], total: 0 });
  });

  // "`limit` is an integer from 1 to 50 and `offset` an integer of 0 or more."
  it('accepts the smallest and largest limit and an offset of zero', async () => {
    const app = newApp();
    await placeOrders(app, ALICE, 51);

    expect(await page(app, '?limit=1&offset=0')).toEqual({ status: 200, ids: ['o-1'], total: 51 });
    expect(await page(app, '?limit=50&offset=0')).toEqual({ status: 200, ids: orderIds(1, 50), total: 51 });
  });

  // "Otherwise `422 invalid_input`."
  it('refuses a limit or offset outside the allowed integers', async () => {
    const app = newApp();
    await placeOrders(app, ALICE, 1);
    const queries = [
      'limit=0',
      'limit=51',
      'limit=-1',
      'limit=1.5',
      'limit=abc',
      'limit=',
      'offset=-1',
      'offset=1.5',
      'offset=abc',
      'offset=',
    ];

    const replies: { query: string; status: number; code: string | undefined }[] = [];
    for (const query of queries) {
      const reply = await send<Partial<ErrorBody>>(app, 'GET', `/orders?${query}`, ALICE);
      replies.push({ query, status: reply.status, code: reply.body.error?.code });
    }

    expect(replies).toEqual(queries.map((query) => ({ query, status: 422, code: 'invalid_input' })));
  });

  // "Either may be left out: no `limit` means all remaining orders, no `offset` means 0."
  it('returns all remaining orders without a limit and starts at the oldest without an offset', async () => {
    const app = newApp();
    await placeOrders(app, ALICE, 52);

    expect(await page(app, '')).toEqual({ status: 200, ids: orderIds(1, 52), total: 52 });
    expect(await page(app, '?offset=1')).toEqual({ status: 200, ids: orderIds(2, 52), total: 52 });
    expect(await page(app, '?limit=2')).toEqual({ status: 200, ids: ['o-1', 'o-2'], total: 52 });
  });

  // "An offset past the end gives an empty list with the correct `total`."
  it('gives an empty list and the full total for an offset past the end', async () => {
    const app = newApp();
    await placeOrders(app, ALICE, 3);

    expect(await page(app, '?offset=2')).toEqual({ status: 200, ids: ['o-3'], total: 3 });
    expect(await page(app, '?offset=3')).toEqual({ status: 200, ids: [], total: 3 });
    expect(await page(app, '?limit=50&offset=1000')).toEqual({ status: 200, ids: [], total: 3 });
  });

  // "`GET /orders?limit=n&offset=m` returns part of the caller's orders, oldest first, as `200 { "orders": [...], "total": t }`."
  it('leaves the cart, the stock and the orders unchanged when paging', async () => {
    const app = newApp();
    await placeOrders(app, ALICE, 2);
    await send(app, 'POST', '/cart/items', ALICE, { productId: 'p-soap', quantity: 3 });

    expect(await page(app, '?limit=1&offset=1')).toEqual({ status: 200, ids: ['o-2'], total: 2 });

    const cart = await send<CartBody>(app, 'GET', '/cart', ALICE);
    expect(cart.body.lines).toEqual([
      { productId: 'p-soap', name: 'Neem Soap', quantity: 3, unitPaise: 4500, linePaise: 13500 },
    ]);
    expect(cart.body.totalPaise).toBe(13500);
    const pen = await send<ProductBody>(app, 'GET', '/products/p-pen', ALICE);
    const soap = await send<ProductBody>(app, 'GET', '/products/p-soap', ALICE);
    expect([pen.body.stock, soap.body.stock]).toEqual([198, 100]);
    expect(await page(app, '')).toEqual({ status: 200, ids: ['o-1', 'o-2'], total: 2 });
  });
});
