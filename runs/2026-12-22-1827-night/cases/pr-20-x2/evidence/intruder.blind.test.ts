import { describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.ts';

type App = ReturnType<typeof createApp>;

interface Reply<T> {
  status: number;
  body: T;
  text: string;
}

interface OrderBody {
  id: string;
  customer: string;
  totalPaise: number;
  subtotalPaise: number;
  discountPaise: number;
}

interface PageBody {
  orders: OrderBody[];
  total: number;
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
  return { status: response.status, body: JSON.parse(text) as T, text };
}

async function placeOrder(app: App, token: string, orderBody?: unknown): Promise<void> {
  const added = await send(app, 'POST', '/cart/items', token, { productId: 'p-pen', quantity: 3 });
  expect(added.status).toBe(200);
  const order = await send(app, 'POST', '/orders', token, orderBody);
  expect(order.status).toBe(201);
}

async function expectInvalidPaging(app: App, query: string): Promise<void> {
  const reply = await send<ErrorBody>(app, 'GET', `/orders?${query}`, 'token-alice');
  expect(reply.status, query).toBe(422);
  expect(reply.body.error.code, query).toBe('invalid_input');
}

describe('blind attacks on paging through my orders', () => {
  // S3: "User text is never run as a query, path or code; it is only compared with known ids and codes, and unknown values give 404 or 422."
  it('refuses a paging number that carries a smuggled query or path after its digits', async () => {
    const app = createApp();
    await placeOrder(app, 'token-alice');
    const hostile = [
      'limit=5%00',
      'limit=5%3BDROP%20TABLE%20orders',
      'limit=1%2F..%2F..%2Fadmin',
      'offset=0%20OR%201%3D1',
      'offset=0)%3Bprocess.exit(1)',
      'offset=%24%7B7*7%7D',
    ];
    for (const query of hostile) {
      await expectInvalidPaging(app, query);
    }
  });

  // S1: "A customer can read or change only their own orders, cart and account; other customers' orders answer 404, never 403."
  it('keeps another customer hidden when the paging query uses object prototype and filter operator keys', async () => {
    const app = createApp();
    await placeOrder(app, 'token-alice');
    await placeOrder(app, 'token-bob');
    await placeOrder(app, 'token-alice');
    const query = [
      'limit=50',
      'offset=0',
      '__proto__[customer]=alice',
      'constructor[prototype][customer]=alice',
      'filter[customer]=alice',
      'customer[%24ne]=bob',
      'toString=alice',
    ].join('&');
    for (const path of [`/orders?${query}`, '/orders']) {
      const page = await send<PageBody>(app, 'GET', path, 'token-bob');
      expect(page.status).toBe(200);
      expect(page.body.total).toBe(1);
      expect(page.body.orders.map((order) => order.customer)).toEqual(['bob']);
    }
  });

  // S2: "Prices, totals and discounts are never taken from the client; they are recomputed on the server from seeded product prices and coupons."
  it('lists server computed money on a page for an order that was placed with forged totals', async () => {
    const app = createApp();
    await placeOrder(app, 'token-alice', {
      totalPaise: 1,
      subtotalPaise: 1,
      discountPaise: 5999,
      lines: [{ productId: 'p-pen', quantity: 3, unitPaise: 0, linePaise: 0 }],
      coupon: 'FLAT200',
    });
    const page = await send<PageBody>(app, 'GET', '/orders?limit=1&offset=0', 'token-alice');
    expect(page.status).toBe(200);
    expect(page.body.total).toBe(1);
    expect(page.body.orders).toHaveLength(1);
    expect(page.body.orders[0]).toMatchObject({ subtotalPaise: 6000, discountPaise: 0, totalPaise: 6000 });
  });

  // S5: "Errors never reveal secrets, tokens or stack traces; unexpected failures return a fixed `internal_error` body."
  it('rejects a bad paging value without leaking the token or a stack trace', async () => {
    const reply = await send<{ error: Record<string, string> }>(
      createApp(),
      'GET',
      '/orders?limit=%7B%7D&offset=%5B%5D',
      'token-alice',
    );
    expect(reply.status).toBe(422);
    expect(reply.body.error['code']).toBe('invalid_input');
    expect(Object.keys(reply.body)).toEqual(['error']);
    expect(Object.keys(reply.body.error).sort()).toEqual(['code', 'message']);
    expect(reply.text).not.toContain('token-alice');
    expect(reply.text).not.toContain('.ts:');
  });
});
