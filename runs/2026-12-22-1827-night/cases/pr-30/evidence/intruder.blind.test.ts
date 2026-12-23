import { describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.ts';

type App = ReturnType<typeof createApp>;

interface OrderBody {
  id: string;
  customer: string;
  status: string;
  note: string | null;
  lines: { productId: string; quantity: number; unitPaise: number; linePaise: number }[];
  subtotalPaise: number;
  discountPaise: number;
  totalPaise: number;
}

interface OrderListBody {
  orders: OrderBody[];
  total: number;
}

interface CartBody {
  lines: { productId: string; quantity: number }[];
}

interface ErrorBody {
  error: { code: string };
}

interface Reply<T> {
  status: number;
  body: T;
}

async function sendRaw<T>(app: App, method: string, path: string, token?: string, raw?: string): Promise<Reply<T>> {
  const headers: Record<string, string> = {};
  if (token !== undefined) headers['Authorization'] = `Bearer ${token}`;
  if (raw !== undefined) headers['Content-Type'] = 'application/json';
  const response = await app.request(path, { method, headers, body: raw });
  const text = await response.text();
  return { status: response.status, body: JSON.parse(text) as T };
}

function send<T>(app: App, method: string, path: string, token?: string, body?: unknown): Promise<Reply<T>> {
  return sendRaw<T>(app, method, path, token, body === undefined ? undefined : JSON.stringify(body));
}

async function appWithPensInCart(token: string): Promise<App> {
  const app = createApp();
  const added = await send<CartBody>(app, 'POST', '/cart/items', token, { productId: 'p-pen', quantity: 3 });
  expect(added.status).toBe(200);
  return app;
}

function expectError(reply: Reply<ErrorBody>, status: number, code: string): void {
  expect(reply.status).toBe(status);
  expect(reply.body.error.code).toBe(code);
}

async function expectNothingOrdered(app: App, token: string): Promise<void> {
  const list = await send<OrderListBody>(app, 'GET', '/orders', token);
  expect(list.body.total).toBe(0);
  const cart = await send<CartBody>(app, 'GET', '/cart', token);
  expect(cart.body.lines).toMatchObject([{ productId: 'p-pen', quantity: 3 }]);
}

describe('blind attacks on the order delivery note', () => {
  // S1: "A customer can read or change only their own orders, cart and account; other customers' orders answer 404, never 403."
  it('keeps another customer from reading an order and its delivery note', async () => {
    const app = await appWithPensInCart('token-alice');
    const placed = await send<OrderBody>(app, 'POST', '/orders', 'token-alice', { note: 'Gate code 4821' });
    expect(placed.status).toBe(201);

    const stolen = await send<ErrorBody>(app, 'GET', `/orders/${placed.body.id}`, 'token-bob');
    expectError(stolen, 404, 'not_found');

    const list = await send<OrderListBody>(app, 'GET', '/orders', 'token-bob');
    expect(list.status).toBe(200);
    expect(list.body.orders).toEqual([]);
    expect(list.body.total).toBe(0);
  });

  // S1: "A customer can read or change only their own orders, cart and account; other customers' orders answer 404, never 403."
  it('ignores a customer id smuggled beside the note to order from another cart', async () => {
    const app = await appWithPensInCart('token-alice');
    const forged = await send<ErrorBody>(app, 'POST', '/orders', 'token-bob', {
      note: 'mine now',
      customer: 'alice',
      userId: 'alice',
    });
    expectError(forged, 409, 'empty_cart');
    await expectNothingOrdered(app, 'token-alice');
  });

  // S2: "Prices, totals and discounts are never taken from the client; they are recomputed on the server from seeded product prices and coupons."
  it('recomputes order money when forged prices travel with the note', async () => {
    const app = await appWithPensInCart('token-alice');
    const placed = await send<OrderBody>(app, 'POST', '/orders', 'token-alice', {
      note: 'leave at the door',
      lines: [{ productId: 'p-pen', quantity: 3, unitPaise: 1, linePaise: 3 }],
      subtotalPaise: 3,
      discountPaise: 6000,
      totalPaise: 0,
      coupon: 'FLAT200',
    });
    expect(placed.status).toBe(201);

    const stored = await send<OrderBody>(app, 'GET', `/orders/${placed.body.id}`, 'token-alice');
    expect(stored.status).toBe(200);
    for (const order of [placed.body, stored.body]) {
      expect(order.lines).toMatchObject([{ productId: 'p-pen', quantity: 3, unitPaise: 2000, linePaise: 6000 }]);
      expect(order).toMatchObject({ subtotalPaise: 6000, discountPaise: 0, totalPaise: 6000 });
    }
  });

  // S3: "User text is never run as a query, path or code; it is only compared with known ids and codes, and unknown values give 404 or 422."
  it('treats code-like notes as plain text and path-like order ids as unknown', async () => {
    const app = await appWithPensInCart('token-alice');
    const note = "../../admin'; DROP TABLE orders; -- $(cat /etc/passwd) {{7*7}}";
    const placed = await send<OrderBody>(app, 'POST', '/orders', 'token-alice', { note });
    expect(placed.status).toBe(201);
    expect(placed.body.note).toBe(note);

    const ids = ['__proto__', 'constructor', '..%2F..%2Fadmin', 'o-1%27%20OR%20%271%27%3D%271'];
    for (const id of ids) {
      const reply = await send<ErrorBody>(app, 'GET', `/orders/${id}`, 'token-alice');
      expectError(reply, 404, 'not_found');
    }
  });

  // S6: "Bad or huge input gets a 4xx (400, 413 or 422), never a crash or 5xx."
  it('refuses a huge or wrongly typed note without placing an order', async () => {
    const app = await appWithPensInCart('token-alice');
    const notes: unknown[] = ['x'.repeat(5000), 12345, true, ['a'], { toString: 'a' }];
    for (const note of notes) {
      const reply = await send<ErrorBody>(app, 'POST', '/orders', 'token-alice', { note });
      expectError(reply, 422, 'invalid_input');
    }
    await expectNothingOrdered(app, 'token-alice');
  });

  // S6: "Bad or huge input gets a 4xx (400, 413 or 422), never a crash or 5xx."
  it('refuses broken or non-object order bodies with a client error', async () => {
    const app = await appWithPensInCart('token-alice');
    for (const raw of ['null', '[]', '"note"', '42']) {
      const reply = await sendRaw<ErrorBody>(app, 'POST', '/orders', 'token-alice', raw);
      expectError(reply, 422, 'invalid_input');
    }
    const broken = await sendRaw<ErrorBody>(app, 'POST', '/orders', 'token-alice', '{"note":');
    expectError(broken, 400, 'bad_json');
    await expectNothingOrdered(app, 'token-alice');
  });
});
