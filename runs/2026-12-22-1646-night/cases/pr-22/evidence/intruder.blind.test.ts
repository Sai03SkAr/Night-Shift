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

interface InvoiceBody {
  orderId: string;
  totalPaise: number;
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

// Alice buys one Gel Pen (2000 paise), which becomes order o-1 in a fresh app.
async function appWithAliceOrder(): Promise<App> {
  const app = createApp();
  const added = await send(app, 'POST', '/cart/items', 'token-alice', { productId: 'p-pen', quantity: 1 });
  expect(added.status).toBe(200);
  const order = await send(app, 'POST', '/orders', 'token-alice');
  expect(order.status).toBe(201);
  return app;
}

async function expectRefusal(app: App, path: string, token: string | undefined, status: number, code: string): Promise<void> {
  const reply = await send<ErrorBody>(app, 'GET', path, token);
  expect(reply.status).toBe(status);
  expect(reply.body.error.code).toBe(code);
}

describe('attacks on the order invoice route', () => {
  // S1: "A customer can read or change only their own orders, cart and account; other customers' orders answer 404, never 403."
  it('hides the invoice of another customer order', async () => {
    const app = await appWithAliceOrder();
    await expectRefusal(app, '/orders/o-1/invoice', 'token-bob', 404, 'not_found');
  });

  // S1: "A customer can read or change only their own orders, cart and account; other customers' orders answer 404, never 403."
  it('does not reveal that another customer order was refunded through its invoice', async () => {
    const app = await appWithAliceOrder();
    const refunded = await send(app, 'POST', '/orders/o-1/refund', 'token-alice');
    expect(refunded.status).toBe(200);
    await expectRefusal(app, '/orders/o-1/invoice', 'token-bob', 404, 'not_found');
  });

  // S1: "A customer can read or change only their own orders, cart and account"
  it('refuses the invoice to callers with a missing or unknown token', async () => {
    const app = await appWithAliceOrder();
    for (const token of [undefined, '', 'token-mallory', 'token-alice extra']) {
      await expectRefusal(app, '/orders/o-1/invoice', token, 401, 'unauthenticated');
    }
  });

  // S2: "Prices, totals and discounts are never taken from the client; they are recomputed on the server from seeded product prices and coupons."
  it('ignores money values that the client puts in the invoice query', async () => {
    const app = await appWithAliceOrder();
    const reply = await send<InvoiceBody>(
      app,
      'GET',
      '/orders/o-1/invoice?totalPaise=1&taxablePaise=1&gstPaise=0&discountPaise=1999',
      'token-alice',
    );
    expect(reply.status).toBe(200);
    expect(reply.body.orderId).toBe('o-1');
    expect(reply.body.totalPaise).toBe(2000);
  });

  // S3: "User text is never run as a query, path or code; it is only compared with known ids and codes, and unknown values give 404 or 422."
  it('treats path-like, query-like and huge invoice order ids as unknown', async () => {
    const app = await appWithAliceOrder();
    const ids = ['..%2Fo-1', 'o-1%00', "o-1'%20OR%20'1'='1", '__proto__', 'constructor', 'o-'.concat('9'.repeat(4000))];
    for (const id of ids) {
      await expectRefusal(app, `/orders/${id}/invoice`, 'token-alice', 404, 'not_found');
    }
  });
});
