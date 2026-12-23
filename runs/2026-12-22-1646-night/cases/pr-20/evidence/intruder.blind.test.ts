import { describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.ts';

type App = ReturnType<typeof createApp>;

interface Page {
  orders: { id: string; customer: string }[];
  total: number;
  error?: { code: string };
}

interface Reply {
  status: number;
  body: Page;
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
  return { status: response.status, body: JSON.parse(text) as Page };
}

async function placeOrder(app: App, token: string): Promise<void> {
  const added = await send(app, 'POST', '/cart/items', token, { productId: 'p-pen', quantity: 1 });
  expect(added.status).toBe(200);
  const order = await send(app, 'POST', '/orders', token);
  expect(order.status).toBe(201);
}

// Creates o-1 (alice), o-2 (bob) and o-3 (alice).
async function appWithMixedOrders(): Promise<App> {
  const app = createApp();
  await placeOrder(app, 'token-alice');
  await placeOrder(app, 'token-bob');
  await placeOrder(app, 'token-alice');
  return app;
}

async function expectBobPage(app: App, query: string, ids: string[]): Promise<void> {
  const reply = await send(app, 'GET', `/orders?${query}`, 'token-bob');
  expect(reply.status).toBe(200);
  expect(reply.body.orders.map((order) => order.id)).toEqual(ids);
  expect(reply.body.total).toBe(1);
}

async function expectInvalid(app: App, name: string, value: string): Promise<void> {
  const reply = await send(app, 'GET', `/orders?${name}=${encodeURIComponent(value)}`, 'token-bob');
  expect(reply.status).toBe(422);
  expect(reply.body.error?.code).toBe('invalid_input');
}

describe('attacks on paging through my orders', () => {
  // S1: "A customer can read or change only their own orders, cart and account"
  it('never pages another customer into my list or my total', async () => {
    const app = await appWithMixedOrders();
    await expectBobPage(app, 'limit=50', ['o-2']);
    await expectBobPage(app, 'limit=1&offset=0', ['o-2']);
    await expectBobPage(app, 'offset=1', []);
    await expectBobPage(app, 'limit=50&offset=2', []);
  });

  // S1: "A customer can read or change only their own orders, cart and account"
  it('ignores query parameters that name another customer', async () => {
    const app = await appWithMixedOrders();
    await expectBobPage(app, 'limit=50&customer=alice', ['o-2']);
    await expectBobPage(app, 'offset=0&userId=alice', ['o-2']);
  });

  // S1: "A customer can read or change only their own orders, cart and account"
  it('refuses to page orders without a valid token', async () => {
    const app = await appWithMixedOrders();
    for (const token of [undefined, 'token-mallory', 'token-alice extra']) {
      const reply = await send(app, 'GET', '/orders?limit=50&offset=0', token);
      expect(reply.status).toBe(401);
      expect(reply.body.error?.code).toBe('unauthenticated');
    }
  });

  // S3: "User text is never run as a query, path or code; it is only compared with known ids and codes, and unknown values give 404 or 422."
  it('rejects paging values that look like paths, queries or code', async () => {
    const app = await appWithMixedOrders();
    const hostile = ['../../admin', '1 OR 1=1', '{"$gt":0}', '__proto__', 'constructor', 'process.exit(1)'];
    for (const value of hostile) {
      await expectInvalid(app, 'limit', value);
      await expectInvalid(app, 'offset', value);
    }
  });

  // S6: "Bad or huge input gets a 4xx (400, 413 or 422), never a crash or 5xx."
  it('rejects out-of-range, mistyped and oversized paging values', async () => {
    const app = await appWithMixedOrders();
    for (const value of ['0', '51', '-1', '1.5', 'abc', '', '9'.repeat(3000)]) {
      await expectInvalid(app, 'limit', value);
    }
    for (const value of ['-1', '1.5', 'abc', '', 'x'.repeat(3000)]) {
      await expectInvalid(app, 'offset', value);
    }
  });
});
