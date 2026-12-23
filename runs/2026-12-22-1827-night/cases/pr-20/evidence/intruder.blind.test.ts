import { describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.ts';

type App = ReturnType<typeof createApp>;

interface PageBody {
  orders: { id: string; customer: string }[];
  total: number;
}

interface ErrorBody {
  error?: { code: string };
}

interface Reply<T> {
  status: number;
  body: T;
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

async function placeOrder(app: App, token: string): Promise<void> {
  await send(app, 'POST', '/cart/items', token, { productId: 'p-pen', quantity: 1 });
  const order = await send(app, 'POST', '/orders', token);
  expect(order.status).toBe(201);
}

// Orders are placed in turn, so alice owns o-1 and o-3, and bob owns o-2 and o-4.
async function appWithInterleavedOrders(): Promise<App> {
  const app = createApp();
  for (const token of ['token-alice', 'token-bob', 'token-alice', 'token-bob']) {
    await placeOrder(app, token);
  }
  return app;
}

async function expectPage(app: App, path: string, token: string, ids: string[], total: number): Promise<void> {
  const reply = await send<PageBody>(app, 'GET', path, token);
  expect(reply.status).toBe(200);
  expect(reply.body.orders.map((order) => order.id)).toEqual(ids);
  expect(reply.body.total).toBe(total);
}

async function expectError(app: App, path: string, token: string | undefined, status: number, code: string): Promise<void> {
  const reply = await send<ErrorBody>(app, 'GET', path, token);
  expect({ path, status: reply.status, code: reply.body.error?.code }).toEqual({ path, status, code });
}

describe('attacks on paging through orders', () => {
  // S1: "A customer can read or change only their own orders, cart and account; other customers' orders answer 404, never 403."
  it('never shows or counts another customer’s orders at any page position', async () => {
    const app = await appWithInterleavedOrders();
    await expectPage(app, '/orders', 'token-bob', ['o-2', 'o-4'], 2);
    await expectPage(app, '/orders?limit=1', 'token-bob', ['o-2'], 2);
    await expectPage(app, '/orders?limit=1&offset=1', 'token-bob', ['o-4'], 2);
    await expectPage(app, '/orders?limit=50&offset=2', 'token-bob', [], 2);
    await expectPage(app, '/orders?offset=3', 'token-alice', [], 2);
  });

  // S3: "User text is never run as a query, path or code; it is only compared with known ids and codes, and unknown values give 404 or 422."
  it('ignores query text that tries to switch the list to another customer', async () => {
    const app = await appWithInterleavedOrders();
    const injected = ['customer=alice', 'userId=alice', 'user=*', 'customer%5B%24ne%5D=bob', 'total=999'];
    for (const extra of injected) {
      await expectPage(app, `/orders?limit=50&offset=0&${extra}`, 'token-bob', ['o-2', 'o-4'], 2);
    }
  });

  // S1: "A customer can read or change only their own orders, cart and account; other customers' orders answer 404, never 403."
  it('refuses to page through orders without a valid token, whatever the query says', async () => {
    const app = await appWithInterleavedOrders();
    for (const token of [undefined, '', 'token-mallory', ' token-alice']) {
      await expectError(app, '/orders?limit=50&offset=0', token, 401, 'unauthenticated');
      await expectError(app, '/orders?limit=abc&offset=-1', token, 401, 'unauthenticated');
    }
  });

  // S6: "Bad or huge input gets a 4xx (400, 413 or 422), never a crash or 5xx."
  it('rejects malformed and out-of-range paging values as invalid input', async () => {
    const app = createApp();
    await placeOrder(app, 'token-alice');
    const badLimits = ['0', '51', '-1', '1.5', 'abc', 'NaN', 'Infinity'];
    const badOffsets = ['-1', '1.5', 'abc', 'NaN', 'Infinity', '0;process.exit(1)', '../../etc/passwd'];
    const paths = [
      ...badLimits.map((value) => `/orders?limit=${encodeURIComponent(value)}`),
      ...badOffsets.map((value) => `/orders?offset=${encodeURIComponent(value)}`),
    ];
    for (const path of paths) {
      await expectError(app, path, 'token-alice', 422, 'invalid_input');
    }
  });

  // S6: "Bad or huge input gets a 4xx (400, 413 or 422), never a crash or 5xx."
  it('survives paging values that are thousands of characters long', async () => {
    const app = createApp();
    await placeOrder(app, 'token-alice');
    const digits = '9'.repeat(3000);
    await expectError(app, `/orders?limit=${digits}`, 'token-alice', 422, 'invalid_input');
    await expectError(app, `/orders?offset=${'x'.repeat(3000)}`, 'token-alice', 422, 'invalid_input');

    // A huge offset is still a whole number past the end, so an empty page is as safe as a refusal.
    const reply = await send<PageBody & ErrorBody>(app, 'GET', `/orders?offset=${digits}`, 'token-alice');
    const emptyPage = reply.body.orders?.length === 0 && reply.body.total === 1 ? 'empty page' : 'wrong page';
    const outcome = reply.status === 200 ? emptyPage : reply.body.error?.code;
    expect([200, 422]).toContain(reply.status);
    expect(['empty page', 'invalid_input']).toContain(outcome);
  });
});
