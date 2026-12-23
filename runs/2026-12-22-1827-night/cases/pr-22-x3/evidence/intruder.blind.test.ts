import { describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.ts';

type App = ReturnType<typeof createApp>;

interface Body {
  id?: string;
  orderId?: string;
  invoiceNumber?: string;
  totalPaise?: number;
  taxablePaise?: number;
  gstPaise?: number;
  error?: { code: string };
}

interface Reply {
  status: number;
  text: string;
  body: Body;
}

const CLOCK = { now: () => new Date('2026-03-04T05:06:07.000Z') };

async function send(app: App, method: string, path: string, token?: string, rawBody?: string): Promise<Reply> {
  const headers: Record<string, string> = {};
  if (token !== undefined) headers['Authorization'] = `Bearer ${token}`;
  if (rawBody !== undefined) headers['Content-Type'] = 'application/json';
  const response = await app.request(path, { method, headers, body: rawBody });
  const text = await response.text();
  return { status: response.status, text, body: JSON.parse(text) as Body };
}

async function placeOrder(app: App, token: string, productId: string): Promise<string> {
  const added = await send(app, 'POST', '/cart/items', token, JSON.stringify({ productId, quantity: 1 }));
  expect(added.status).toBe(200);
  const order = await send(app, 'POST', '/orders', token);
  expect(order.status).toBe(201);
  return String(order.body.id);
}

function expectError(reply: Reply, status: number, code: string): void {
  expect(reply.status).toBe(status);
  expect(reply.body.error?.code).toBe(code);
}

describe('blind attacks on the order invoice route', () => {
  // S1: "A customer can read or change only their own orders, cart and account; other customers' orders answer 404, never 403."
  it('keeps a caller on their own invoice when query parameters name another order', async () => {
    const app = createApp(CLOCK);
    const aliceOrder = await placeOrder(app, 'token-alice', 'p-lamp');
    const bobOrder = await placeOrder(app, 'token-bob', 'p-pen');

    const query = `?id=${aliceOrder}&orderId=${aliceOrder}&order=${aliceOrder}`;
    const reply = await send(app, 'GET', `/orders/${bobOrder}/invoice${query}`, 'token-bob');

    expect(reply.status).toBe(200);
    expect(reply.body.orderId).toBe(bobOrder);
    expect(reply.body.totalPaise).toBe(2000);
  });

  // S3: "User text is never run as a query, path or code; it is only compared with known ids and codes, and unknown values give 404 or 422."
  it('does not accept an invoice number in place of an order id', async () => {
    const app = createApp(CLOCK);
    const orderId = await placeOrder(app, 'token-alice', 'p-tea');
    const invoice = await send(app, 'GET', `/orders/${orderId}/invoice`, 'token-alice');
    expect(invoice.status).toBe(200);
    const path = `/orders/${String(invoice.body.invoiceNumber)}/invoice`;

    for (const token of ['token-alice', 'token-bob', 'token-admin']) {
      expectError(await send(app, 'GET', path, token), 404, 'not_found');
    }
  });

  // S2: "Prices, totals and discounts are never taken from the client; they are recomputed on the server from seeded product prices and coupons."
  it('keeps the seeded price on an invoice after a customer tries to reprice the product and the order', async () => {
    const app = createApp(CLOCK);
    const reprice = await send(app, 'PATCH', '/admin/products/p-tea/price', 'token-alice', JSON.stringify({ pricePaise: 1 }));
    expectError(reprice, 403, 'forbidden');
    const forged = JSON.stringify({ productId: 'p-tea', quantity: 1, pricePaise: 1, unitPaise: 1 });
    expect((await send(app, 'POST', '/cart/items', 'token-alice', forged)).status).toBe(200);
    const money = JSON.stringify({ totalPaise: 1, taxablePaise: 1, gstPaise: 0, discountPaise: 24999 });
    const order = await send(app, 'POST', '/orders', 'token-alice', money);
    expect(order.status).toBe(201);

    const invoice = await send(app, 'GET', `/orders/${String(order.body.id)}/invoice`, 'token-alice');

    expect(invoice.status).toBe(200);
    expect(invoice.body).toMatchObject({ totalPaise: 25000, taxablePaise: 21186, gstPaise: 3814 });
  });

  // S5: "Errors never reveal secrets, tokens or stack traces; unexpected failures return a fixed `internal_error` body."
  it('does not echo any token back in an invoice error', async () => {
    const app = createApp(CLOCK);
    const orderId = await placeOrder(app, 'token-alice', 'p-book');
    const path = `/orders/${orderId}/invoice`;

    const madeUp = await send(app, 'GET', path, 'made-up-secret-value');
    expectError(madeUp, 401, 'unauthenticated');
    expect(madeUp.text).not.toContain('made-up-secret-value');

    const stranger = await send(app, 'GET', path, 'token-bob');
    expectError(stranger, 404, 'not_found');
    expect(stranger.text).not.toContain('token-');

    expect((await send(app, 'POST', `/orders/${orderId}/refund`, 'token-alice')).status).toBe(200);
    const refunded = await send(app, 'GET', path, 'token-alice');
    expectError(refunded, 409, 'no_invoice');
    expect(refunded.text).not.toContain('token-');
  });

  // S6: "Bad or huge input gets a 4xx (400, 413 or 422), never a crash or 5xx."
  it('answers a broken or oversized body sent to the invoice address with a client error', async () => {
    const app = createApp(CLOCK);
    const orderId = await placeOrder(app, 'token-alice', 'p-soap');
    const path = `/orders/${orderId}/invoice`;

    for (const rawBody of ['{"totalPaise":', JSON.stringify({ note: 'x'.repeat(12000) })]) {
      const reply = await send(app, 'POST', path, 'token-alice', rawBody);
      expect(reply.status).toBeGreaterThanOrEqual(400);
      expect(reply.status).toBeLessThan(500);
      expect(['not_found', 'bad_json', 'payload_too_large']).toContain(reply.body.error?.code);
    }

    const after = await send(app, 'GET', path, 'token-alice');
    expect(after.status).toBe(200);
    expect(after.body.totalPaise).toBe(4500);
  });
});
