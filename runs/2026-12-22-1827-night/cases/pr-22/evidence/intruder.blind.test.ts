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
}

interface InvoiceBody {
  totalPaise: number;
  taxablePaise: number;
  gstPaise: number;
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

async function placeOrder(app: App, token: string, orderBody?: unknown): Promise<string> {
  await send(app, 'POST', '/cart/items', token, { productId: 'p-tea', quantity: 2 });
  await send(app, 'POST', '/cart/coupon', token, { code: 'WELCOME10' });
  const order = await send<OrderBody>(app, 'POST', '/orders', token, orderBody);
  expect(order.status).toBe(201);
  return order.body.id;
}

async function expectInvoiceError(app: App, id: string, token: string | undefined, status: number, code: string): Promise<void> {
  const reply = await send<ErrorBody>(app, 'GET', `/orders/${id}/invoice`, token);
  expect(reply.status).toBe(status);
  expect(reply.body.error.code).toBe(code);
}

async function readMoney(app: App, path: string, token: string): Promise<InvoiceBody> {
  const reply = await send<InvoiceBody>(app, 'GET', path, token);
  expect(reply.status).toBe(200);
  const { totalPaise, taxablePaise, gstPaise } = reply.body;
  return { totalPaise, taxablePaise, gstPaise };
}

describe('attacks on the order invoice route', () => {
  // S1: "A customer can read or change only their own orders, cart and account; other customers' orders answer 404, never 403."
  it('hides the invoice of an order from another customer', async () => {
    const app = createApp();
    const id = await placeOrder(app, 'token-alice');
    await expectInvoiceError(app, id, 'token-bob', 404, 'not_found');
  });

  // S1: "A customer can read or change only their own orders, cart and account; other customers' orders answer 404, never 403."
  it('does not tell another customer that an order was refunded', async () => {
    const app = createApp();
    const id = await placeOrder(app, 'token-alice');
    const refund = await send<OrderBody>(app, 'POST', `/orders/${id}/refund`, 'token-alice');
    expect(refund.status).toBe(200);
    await expectInvoiceError(app, id, 'token-bob', 404, 'not_found');
  });

  // S1: "A customer can read or change only their own orders, cart and account; other customers' orders answer 404, never 403."
  it('refuses an invoice to callers with a missing, malformed or made-up token', async () => {
    const app = createApp();
    const id = await placeOrder(app, 'token-alice');
    const badTokens = [undefined, '', ' token-alice', 'token-alice token-admin', 'token-mallory', '__proto__', 'constructor'];
    for (const token of badTokens) {
      await expectInvoiceError(app, id, token, 401, 'unauthenticated');
    }
  });

  // S2: "Prices, totals and discounts are never taken from the client; they are recomputed on the server from seeded product prices and coupons."
  it('ignores money values the client sends when building an invoice', async () => {
    const app = createApp();
    const honestId = await placeOrder(app, 'token-alice');
    const forged = { totalPaise: 1, subtotalPaise: 1, discountPaise: 49999, taxablePaise: 1, gstPaise: 0 };
    const forgedId = await placeOrder(app, 'token-bob', forged);
    const honest = await readMoney(app, `/orders/${honestId}/invoice`, 'token-alice');
    const query = 'totalPaise=1&taxablePaise=1&gstPaise=0&discountPaise=49999';
    const attacked = await readMoney(app, `/orders/${forgedId}/invoice?${query}`, 'token-bob');
    expect(attacked).toEqual(honest);
    expect(attacked.totalPaise).toBe(45000);
  });

  // S3: "User text is never run as a query, path or code; it is only compared with known ids and codes, and unknown values give 404 or 422."
  it('treats order ids shaped like paths, queries or object keys as unknown', async () => {
    const app = createApp();
    await placeOrder(app, 'token-alice');
    const hostileIds = ['..%2Fo-1', 'o-1%27%20OR%20%271%27%3D%271', 'o-1%00', '*', '__proto__', 'constructor', 'toString'];
    for (const id of hostileIds) {
      await expectInvoiceError(app, id, 'token-alice', 404, 'not_found');
    }
  });

  // S6: "Bad or huge input gets a 4xx (400, 413 or 422), never a crash or 5xx."
  it('answers a huge or badly encoded order id with a client error', async () => {
    const app = createApp();
    for (const id of ['o-'.concat('9'.repeat(4000)), '%E0%A4%A', '%ZZ']) {
      await expectInvoiceError(app, id, 'token-alice', 404, 'not_found');
    }
  });
});
