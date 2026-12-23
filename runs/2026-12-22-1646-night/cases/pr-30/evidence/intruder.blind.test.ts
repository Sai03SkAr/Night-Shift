import { describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.ts';

type App = ReturnType<typeof createApp>;

interface Reply<T> {
  status: number;
  body: T;
}

interface ErrorBody {
  error: { code: string };
}

interface OrderBody {
  id: string;
  customer: string;
  lines: { unitPaise: number; linePaise: number }[];
  subtotalPaise: number;
  discountPaise: number;
  totalPaise: number;
}

interface OrderListBody {
  orders: OrderBody[];
  total: number;
}

const ALICE = 'Bearer token-alice';
const BOB = 'Bearer token-bob';

async function send<T>(app: App, method: string, path: string, authorization?: string, raw?: string): Promise<Reply<T>> {
  const headers: Record<string, string> = {};
  if (authorization !== undefined) headers['Authorization'] = authorization;
  if (raw !== undefined) headers['Content-Type'] = 'application/json';
  const response = await app.request(path, { method, headers, body: raw });
  const text = await response.text();
  return { status: response.status, body: JSON.parse(text) as T };
}

async function fillCart(app: App): Promise<void> {
  const item = JSON.stringify({ productId: 'p-tea', quantity: 2 });
  const added = await send(app, 'POST', '/cart/items', ALICE, item);
  expect(added.status).toBe(200);
}

async function placeOrder(app: App, body: Record<string, unknown>): Promise<OrderBody> {
  await fillCart(app);
  const placed = await send<OrderBody>(app, 'POST', '/orders', ALICE, JSON.stringify(body));
  expect(placed.status).toBe(201);
  return placed.body;
}

async function expectError(reply: Promise<Reply<ErrorBody>>, status: number, code: string): Promise<void> {
  const { status: actual, body } = await reply;
  expect(actual).toBe(status);
  expect(body.error.code).toBe(code);
}

async function expectNoOrders(app: App, authorization: string): Promise<void> {
  const list = await send<OrderListBody>(app, 'GET', '/orders', authorization);
  expect(list.status).toBe(200);
  expect(list.body.orders).toEqual([]);
  expect(list.body.total).toBe(0);
}

describe('attacks on the order note routes', () => {
  // S1: "A customer can read or change only their own orders, cart and account; other customers' orders answer 404, never 403."
  it('hides a noted order from another customer', async () => {
    const app = createApp();
    const order = await placeOrder(app, { note: 'Door code 4411, leave with neighbour' });
    await expectError(send<ErrorBody>(app, 'GET', `/orders/${order.id}`, BOB), 404, 'not_found');
    await expectNoOrders(app, BOB);
  });

  // S1: "A customer can read or change only their own orders, cart and account; other customers' orders answer 404, never 403."
  it('ignores a forged owner sent along with the delivery note', async () => {
    const app = createApp();
    const order = await placeOrder(app, { note: 'gift', customer: 'bob', userId: 'bob' });
    expect(order.customer).toBe('alice');
    await expectNoOrders(app, BOB);
  });

  // S1: "A customer can read or change only their own orders, cart and account; other customers' orders answer 404, never 403."
  it('refuses to place or list orders without a valid token', async () => {
    const app = createApp();
    await fillCart(app);
    const note = JSON.stringify({ note: 'hello' });
    const badHeaders = [undefined, 'Bearer token-mallory', 'token-alice', 'Bearer  token-alice'];
    for (const header of badHeaders) {
      await expectError(send<ErrorBody>(app, 'POST', '/orders', header, note), 401, 'unauthenticated');
      await expectError(send<ErrorBody>(app, 'GET', '/orders', header), 401, 'unauthenticated');
    }
  });

  // S2: "Prices, totals and discounts are never taken from the client; they are recomputed on the server from seeded product prices and coupons."
  it('recomputes order money when the note body carries forged prices', async () => {
    const app = createApp();
    const order = await placeOrder(app, {
      note: 'cheap please',
      lines: [{ productId: 'p-tea', quantity: 2, unitPaise: 1, linePaise: 2 }],
      subtotalPaise: 2,
      discountPaise: 1,
      totalPaise: 1,
      coupon: 'FLAT200',
    });
    const stored = await send<OrderBody>(app, 'GET', `/orders/${order.id}`, ALICE);
    expect(stored.status).toBe(200);
    for (const seen of [order, stored.body]) {
      expect(seen.lines).toMatchObject([{ unitPaise: 25000, linePaise: 50000 }]);
      expect(seen).toMatchObject({ subtotalPaise: 50000, discountPaise: 0, totalPaise: 50000 });
    }
  });

  // S3: "User text is never run as a query, path or code; it is only compared with known ids and codes, and unknown values give 404 or 422."
  it('treats path and query shaped order ids as unknown orders', async () => {
    const app = createApp();
    await placeOrder(app, { note: "'; DROP TABLE orders; --" });
    const ids = ['..%2F..%2Faccount', 'o-1%27%20OR%20%271%27%3D%271', '__proto__', 'constructor', '*'];
    for (const id of ids) {
      await expectError(send<ErrorBody>(app, 'GET', `/orders/${id}`, ALICE), 404, 'not_found');
    }
  });

  // S6: "Bad or huge input gets a 4xx (400, 413 or 422), never a crash or 5xx."
  it('rejects wrong typed, huge and broken order note bodies with a client error', async () => {
    const app = createApp();
    await fillCart(app);
    const invalid = [
      { note: 42 },
      { note: true },
      { note: ['a'] },
      { note: { $ne: '' } },
      { note: 'x'.repeat(5000) },
      ['note'],
      'note',
    ];
    for (const body of invalid) {
      const raw = JSON.stringify(body);
      await expectError(send<ErrorBody>(app, 'POST', '/orders', ALICE, raw), 422, 'invalid_input');
    }
    await expectError(send<ErrorBody>(app, 'POST', '/orders', ALICE, '{"note": '), 400, 'bad_json');
  });
});
