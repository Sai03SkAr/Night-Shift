import { describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.ts';

type App = ReturnType<typeof createApp>;

interface Reply<T> {
  status: number;
  body: T;
}

interface PageBody {
  orders: { id: string; customer: string }[];
  total: number;
}

interface ErrorBody {
  error: { code: string };
}

interface Options {
  headers?: Record<string, string>;
  body?: unknown;
}

async function send<T>(app: App, method: string, path: string, options: Options = {}): Promise<Reply<T>> {
  const { headers = {}, body } = options;
  const response = await app.request(path, {
    method,
    headers: body === undefined ? headers : { ...headers, 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  return { status: response.status, body: JSON.parse(text) as T };
}

function bearer(token: string): Record<string, string> {
  return { Authorization: `Bearer ${token}` };
}

async function placeOrder(app: App, token: string, body?: unknown): Promise<void> {
  const headers = bearer(token);
  const added = await send(app, 'POST', '/cart/items', { headers, body: { productId: 'p-pen', quantity: 1 } });
  expect(added.status).toBe(200);
  const placed = await send(app, 'POST', '/orders', { headers, body });
  expect(placed.status).toBe(201);
}

// Alice gets o-1 and o-2, then Bob gets o-3.
async function shopWithOrders(): Promise<App> {
  const app = createApp();
  await placeOrder(app, 'token-alice');
  await placeOrder(app, 'token-alice');
  await placeOrder(app, 'token-bob');
  return app;
}

async function expectPage(app: App, path: string, headers: Record<string, string>, ids: string[], total: number): Promise<void> {
  const reply = await send<PageBody>(app, 'GET', path, { headers });
  expect(reply.status).toBe(200);
  expect(reply.body.orders.map((order) => order.id)).toEqual(ids);
  expect(reply.body.total).toBe(total);
}

async function expectError(app: App, path: string, headers: Record<string, string>, status: number, code: string): Promise<void> {
  const reply = await send<ErrorBody>(app, 'GET', path, { headers });
  expect(reply.status).toBe(status);
  expect(reply.body.error.code).toBe(code);
}

describe('blind attacks on paging through orders', () => {
  // S1: "A customer can read or change only their own orders, cart and account; other customers' orders answer 404, never 403."
  it('ignores identity headers that claim the paged list belongs to another customer', async () => {
    const app = await shopWithOrders();
    const spoofed = {
      ...bearer('token-bob'),
      'X-User-Id': 'alice',
      'X-User': 'alice',
      'X-Customer-Id': 'alice',
      'X-Role': 'admin',
      Cookie: 'token=token-alice; user=alice',
    };
    await expectPage(app, '/orders?limit=50&offset=0', spoofed, ['o-3'], 1);
  });

  // S1: "A customer can read or change only their own orders, cart and account; other customers' orders answer 404, never 403."
  it('does not hand one customer the page just served to another for the same query', async () => {
    const app = await shopWithOrders();
    const path = '/orders?limit=1&offset=0';
    await expectPage(app, path, bearer('token-alice'), ['o-1'], 2);
    await expectPage(app, path, bearer('token-bob'), ['o-3'], 1);
    await expectPage(app, path, bearer('token-alice'), ['o-1'], 2);
    await expectError(app, path, {}, 401, 'unauthenticated');
  });

  // S1: "A customer can read or change only their own orders, cart and account; other customers' orders answer 404, never 403."
  it('does not accept a token sent in a cookie in place of the header when paging', async () => {
    const app = await shopWithOrders();
    const cookie = { Cookie: 'token=token-alice; Authorization=Bearer token-alice' };
    await expectError(app, '/orders?limit=1&offset=1', cookie, 401, 'unauthenticated');
  });

  // S1: "A customer can read or change only their own orders, cart and account; other customers' orders answer 404, never 403."
  it('keeps another customer order hidden when its address carries paging values', async () => {
    const app = await shopWithOrders();
    for (const path of ['/orders/o-1?limit=1&offset=0', '/orders/o-2?offset=1', '/orders/o-1?limit=50&customer=alice']) {
      await expectError(app, path, bearer('token-bob'), 404, 'not_found');
    }
  });

  // S1: "A customer can read or change only their own orders, cart and account; other customers' orders answer 404, never 403."
  it('keeps an order with a forged owner out of the other customer pages and count', async () => {
    const app = await shopWithOrders();
    await placeOrder(app, 'token-bob', { customer: 'alice', userId: 'alice', id: 'o-1' });
    await expectPage(app, '/orders?limit=50&offset=0', bearer('token-alice'), ['o-1', 'o-2'], 2);
    await expectPage(app, '/orders?limit=50&offset=0', bearer('token-bob'), ['o-3', 'o-4'], 2);
  });

  // S6: "Bad or huge input gets a 4xx (400, 413 or 422), never a crash or 5xx."
  it('rejects foreign digits and invisible or null characters in paging values', async () => {
    const app = await shopWithOrders();
    const lookalikes = ['%EF%BC%91', '%D9%A1', '%C2%B9', '1%00', '%001', '1%E2%80%8B'];
    for (const value of lookalikes) {
      for (const name of ['limit', 'offset']) {
        await expectError(app, `/orders?${name}=${value}`, bearer('token-alice'), 422, 'invalid_input');
      }
    }
  });
});
