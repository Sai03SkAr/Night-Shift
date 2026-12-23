import { describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.ts';

type App = ReturnType<typeof createApp>;

interface Reply<T> {
  status: number;
  body: T;
}

interface OrderBody {
  id: string;
  totalPaise: number;
}

interface PageBody {
  orders: OrderBody[];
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

// Each reading of the clock is one second later than the one before, so no two orders share an age.
function newApp(): App {
  let seconds = 0;
  return createApp({ now: () => new Date(Date.UTC(2026, 0, 1, 0, 0, seconds++)) });
}

async function addItem(app: App, token: string, productId: string, quantity: number): Promise<void> {
  const added = await send(app, 'POST', '/cart/items', token, { productId, quantity });
  expect(added.status).toBe(200);
}

async function placeOrder(app: App, token: string): Promise<OrderBody> {
  await addItem(app, token, 'p-pen', 1);
  const placed = await send<OrderBody>(app, 'POST', '/orders', token);
  expect(placed.status).toBe(201);
  return placed.body;
}

async function placeOrders(app: App, token: string, count: number): Promise<void> {
  for (let placed = 0; placed < count; placed += 1) {
    await placeOrder(app, token);
  }
}

async function expectPage(app: App, token: string, query: string, ids: string[], total: number): Promise<void> {
  const page = await send<PageBody>(app, 'GET', `/orders${query}`, token);
  expect(page.status).toBe(200);
  expect(page.body.orders.map((order) => order.id)).toEqual(ids);
  expect(page.body.total).toBe(total);
}

describe('paging through my orders, boundaries and combinations', () => {
  // "`GET /orders?limit=n&offset=m` returns part of the caller's orders, oldest first, as `200 { "orders": [...], "total": t }`."
  it('walks through consecutive pages showing every order once, with a shorter last page', async () => {
    const app = newApp();
    await placeOrders(app, 'token-alice', 5);
    await expectPage(app, 'token-alice', '?limit=2&offset=0', ['o-1', 'o-2'], 5);
    await expectPage(app, 'token-alice', '?limit=2&offset=2', ['o-3', 'o-4'], 5);
    await expectPage(app, 'token-alice', '?limit=2&offset=4', ['o-5'], 5);
  });

  // "`GET /orders?limit=n&offset=m` returns part of the caller's orders, oldest first, as `200 { "orders": [...], "total": t }`."
  it('keeps age order on a page that runs from the ninth order into the double digit ids', async () => {
    const app = newApp();
    await placeOrders(app, 'token-alice', 12);
    await expectPage(app, 'token-alice', '?limit=3&offset=8', ['o-9', 'o-10', 'o-11'], 12);
  });

  // "`GET /orders?limit=n&offset=m` returns part of the caller's orders, oldest first, as `200 { "orders": [...], "total": t }`."
  it('returns a paged order with the amounts it was placed at, even after a price change', async () => {
    const app = newApp();
    await placeOrder(app, 'token-alice');
    await addItem(app, 'token-alice', 'p-lamp', 1);
    const coupon = await send(app, 'POST', '/cart/coupon', 'token-alice', { code: 'FLAT200' });
    expect(coupon.status).toBe(200);
    const placed = await send<OrderBody>(app, 'POST', '/orders', 'token-alice');
    expect(placed.status).toBe(201);
    const repriced = await send(app, 'PATCH', '/admin/products/p-lamp/price', 'token-admin', { pricePaise: 100 });
    expect(repriced.status).toBe(200);

    const page = await send<PageBody>(app, 'GET', '/orders?limit=1&offset=1', 'token-alice');
    expect(page.status).toBe(200);
    expect(page.body.orders).toEqual([placed.body]);
    expect(page.body.orders[0]?.totalPaise).toBe(109900);
    expect(page.body.total).toBe(2);
  });

  // "`total` is the number of all the caller's orders, not the number on the page."
  it('raises the total and fills a formerly empty page once another order is placed', async () => {
    const app = newApp();
    await placeOrders(app, 'token-alice', 2);
    await expectPage(app, 'token-alice', '?limit=1&offset=2', [], 2);
    await placeOrder(app, 'token-alice');
    await expectPage(app, 'token-alice', '?limit=1&offset=2', ['o-3'], 3);
  });

  // "`total` is the number of all the caller's orders, not the number on the page."
  it('does not count an order attempt that was refused for lack of stock', async () => {
    const app = newApp();
    await placeOrder(app, 'token-bob');
    await addItem(app, 'token-bob', 'p-lamp', 5);
    await addItem(app, 'token-alice', 'p-lamp', 5);
    const taken = await send(app, 'POST', '/orders', 'token-alice');
    expect(taken.status).toBe(201);
    const refused = await send<ErrorBody>(app, 'POST', '/orders', 'token-bob');
    expect(refused.status).toBe(409);
    expect(refused.body.error.code).toBe('out_of_stock');

    await expectPage(app, 'token-bob', '?limit=50&offset=0', ['o-1'], 1);
  });

  // "An offset past the end gives an empty list with the correct `total`."
  it('gives a customer without orders an empty page and a zero total while others have orders', async () => {
    const app = newApp();
    await placeOrders(app, 'token-alice', 2);
    await expectPage(app, 'token-bob', '?offset=1', [], 0);
    await expectPage(app, 'token-bob', '?limit=50&offset=1', [], 0);
  });
});
