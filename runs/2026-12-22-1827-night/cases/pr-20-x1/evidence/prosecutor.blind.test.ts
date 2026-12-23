import { describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.ts';

type App = ReturnType<typeof createApp>;

interface Reply<T> {
  status: number;
  body: T;
}

interface Order {
  id: string;
  status: string;
}

interface OrdersBody {
  orders: Order[];
  total: number;
}

interface CartBody {
  lines: { productId: string; quantity: number }[];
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

/** An app whose clock moves forward one second per reading, so creation order is also age order. */
function tickingApp(): App {
  let ticks = 0;
  const start = Date.parse('2026-03-04T05:00:00.000Z');
  return createApp({ now: () => new Date(start + 1000 * ticks++) });
}

async function placeOrders(app: App, token: string, count: number): Promise<void> {
  for (let placed = 0; placed < count; placed += 1) {
    await send(app, 'POST', '/cart/items', token, { productId: 'p-pen', quantity: 1 });
    const order = await send<Order>(app, 'POST', '/orders', token);
    expect(order.status).toBe(201);
  }
}

/** Order ids `o-first` to `o-last`, both included. */
function ids(first: number, last: number): string[] {
  return Array.from({ length: last - first + 1 }, (_, index) => 'o-' + String(first + index));
}

async function expectPage(app: App, token: string, query: string, expected: string[], total: number): Promise<void> {
  const reply = await send<OrdersBody>(app, 'GET', '/orders' + query, token);
  expect(reply.status).toBe(200);
  expect(reply.body.orders.map((order) => order.id)).toEqual(expected);
  expect(reply.body.total).toBe(total);
}

async function expectInvalid(app: App, query: string): Promise<void> {
  const reply = await send<ErrorBody>(app, 'GET', '/orders' + query, 'token-alice');
  expect(reply.status).toBe(422);
  expect(reply.body.error.code).toBe('invalid_input');
}

describe('paging through my orders, cross-examination', () => {
  // "Either may be left out: no `limit` means all remaining orders, no `offset` means 0."
  it('returns more than fifty orders at once when no limit is given, skipping only the offset', async () => {
    const app = tickingApp();
    await placeOrders(app, 'token-alice', 52);
    await expectPage(app, 'token-alice', '', ids(1, 52), 52);
    await expectPage(app, 'token-alice', '?offset=1', ids(2, 52), 52);
  });

  // "`GET /orders?limit=n&offset=m` returns part of the caller's orders, oldest first, as `200 { "orders": [...], "total": t }`."
  it('fills the largest page with the fifty oldest orders and leaves the other two for the next page', async () => {
    const app = tickingApp();
    await placeOrders(app, 'token-alice', 52);
    await expectPage(app, 'token-alice', '?limit=50', ids(1, 50), 52);
    await expectPage(app, 'token-alice', '?limit=50&offset=50', ids(51, 52), 52);
  });

  // "An offset past the end gives an empty list with the correct `total`."
  it('gives the last order just inside the end and nothing just past it when a limit is also given', async () => {
    const app = tickingApp();
    await placeOrders(app, 'token-alice', 5);
    await expectPage(app, 'token-alice', '?limit=50&offset=4', ids(5, 5), 5);
    await expectPage(app, 'token-alice', '?limit=1&offset=5', [], 5);
    await expectPage(app, 'token-alice', '?limit=50&offset=6', [], 5);
  });

  // "An offset past the end gives an empty list with the correct `total`."
  it('treats an offset too large for thirty-two bits as past the end', async () => {
    const app = tickingApp();
    await placeOrders(app, 'token-alice', 3);
    await expectPage(app, 'token-alice', '?offset=4294967296', [], 3);
    await expectPage(app, 'token-alice', '?limit=1&offset=4294967297', [], 3);
  });

  // "`total` is the number of all the caller's orders, not the number on the page."
  it('keeps cancelled and refunded orders in their place on a page and in the total', async () => {
    const app = tickingApp();
    await placeOrders(app, 'token-alice', 4);
    const cancelled = await send<Order>(app, 'POST', '/orders/o-2/cancel', 'token-alice');
    expect(cancelled.status).toBe(200);
    const refunded = await send<Order>(app, 'POST', '/orders/o-3/refund', 'token-alice');
    expect(refunded.status).toBe(200);
    const page = await send<OrdersBody>(app, 'GET', '/orders?limit=2&offset=1', 'token-alice');
    expect(page.status).toBe(200);
    expect(page.body.orders).toEqual([cancelled.body, refunded.body]);
    expect(page.body.total).toBe(4);
  });

  // "`total` is the number of all the caller's orders, not the number on the page."
  it('pages an admin through only their own orders without counting customer orders', async () => {
    const app = tickingApp();
    await placeOrders(app, 'token-alice', 2);
    await placeOrders(app, 'token-admin', 2);
    await placeOrders(app, 'token-bob', 1);
    await expectPage(app, 'token-admin', '?limit=1&offset=1', ids(4, 4), 2);
    await expectPage(app, 'token-admin', '?offset=2', [], 2);
  });

  // "`limit` is an integer from 1 to 50 and `offset` an integer of 0 or more."
  it('rejects one bad paging value even when the other is valid or the offset is past the end', async () => {
    const app = tickingApp();
    await placeOrders(app, 'token-alice', 2);
    await expectInvalid(app, '?offset=10&limit=0');
    await expectInvalid(app, '?offset=10&limit=51');
    await expectInvalid(app, '?limit=50&offset=-1');
    await expectInvalid(app, '?limit=1&offset=0.5');
  });

  // "`GET /orders?limit=n&offset=m` returns part of the caller's orders, oldest first, as `200 { "orders": [...], "total": t }`."
  it('leaves stock, the cart, the sales report and the orders unchanged after paged reads', async () => {
    const app = tickingApp();
    await placeOrders(app, 'token-alice', 3);
    await send(app, 'POST', '/cart/items', 'token-alice', { productId: 'p-soap', quantity: 2 });
    await expectPage(app, 'token-alice', '?limit=1&offset=1', ids(2, 2), 3);
    await expectPage(app, 'token-alice', '?offset=3', [], 3);
    await expectPage(app, 'token-alice', '', ids(1, 3), 3);
    const pen = await send<{ stock: number }>(app, 'GET', '/products/p-pen');
    expect(pen.body.stock).toBe(197);
    const soap = await send<{ stock: number }>(app, 'GET', '/products/p-soap');
    expect(soap.body.stock).toBe(100);
    const cart = await send<CartBody>(app, 'GET', '/cart', 'token-alice');
    expect(cart.body.lines.map((line) => [line.productId, line.quantity])).toEqual([['p-soap', 2]]);
    expect(cart.body.totalPaise).toBe(9000);
    const sales = await send<{ orders: number; revenuePaise: number }>(app, 'GET', '/admin/reports/sales', 'token-admin');
    expect(sales.body).toEqual({ orders: 3, revenuePaise: 6000 });
  });
});
