import { describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.ts';

type App = ReturnType<typeof createApp>;

interface Reply {
  status: number;
  body: Body;
}

interface Body {
  status?: string;
  stock?: number;
  invoiceNumber?: string;
  orderId?: string;
  totalPaise?: number;
  taxablePaise?: number;
  gstPaise?: number;
  error?: { code: string };
}

type Item = [productId: string, quantity: number];

const MID_2026 = '2026-06-15T12:00:00.000Z';

function appAt(instant: string = MID_2026): App {
  return createApp({ now: () => new Date(instant) });
}

async function send(app: App, method: string, path: string, token: string, body?: unknown): Promise<Reply> {
  const headers: Record<string, string> = { Authorization: `Bearer ${token}` };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const response = await app.request(path, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: response.status, body: (await response.json()) as Body };
}

async function placeOrder(app: App, token: string, ...items: Item[]): Promise<void> {
  for (const [productId, quantity] of items) {
    const added = await send(app, 'POST', '/cart/items', token, { productId, quantity });
    expect(added.status).toBe(200);
  }
  const order = await send(app, 'POST', '/orders', token);
  expect(order.status).toBe(201);
}

async function setPrice(app: App, productId: string, pricePaise: number): Promise<void> {
  const reply = await send(app, 'PATCH', `/admin/products/${productId}/price`, 'token-admin', { pricePaise });
  expect(reply.status).toBe(200);
}

function invoice(app: App, orderId: string, token: string): Promise<Reply> {
  return send(app, 'GET', `/orders/${orderId}/invoice`, token);
}

async function expectError(app: App, orderId: string, token: string, status: number, code: string): Promise<void> {
  const reply = await invoice(app, orderId, token);
  expect(reply.status).toBe(status);
  expect(reply.body.error?.code).toBe(code);
}

describe('GST invoice boundaries and combinations', () => {
  // "`invoiceNumber` is `INV-<year>-<number>`, using the UTC year of the order's `createdAt` and the order's number padded to 6 digits."
  it('numbers each invoice by the shop-wide order number, not by customer or by which invoice is read first', async () => {
    const app = appAt();
    await placeOrder(app, 'token-alice', ['p-pen', 1]);
    await placeOrder(app, 'token-bob', ['p-pen', 1]);
    const second = await invoice(app, 'o-2', 'token-bob');
    const first = await invoice(app, 'o-1', 'token-alice');
    expect(second.body.invoiceNumber).toBe('INV-2026-000002');
    expect(first.body.invoiceNumber).toBe('INV-2026-000001');
  });

  // "`invoiceNumber` is `INV-<year>-<number>`, using the UTC year of the order's `createdAt` and the order's number padded to 6 digits."
  it('keeps the creation year on an invoice that is first read in the following year', async () => {
    let instant = '2026-12-31T23:59:59.999Z';
    const app = createApp({ now: () => new Date(instant) });
    await placeOrder(app, 'token-alice', ['p-pen', 1]);
    instant = '2027-01-01T00:00:00.000Z';
    const reply = await invoice(app, 'o-1', 'token-alice');
    expect(reply.status).toBe(200);
    expect(reply.body.invoiceNumber).toBe('INV-2026-000001');
  });

  // "`invoiceNumber` is `INV-<year>-<number>`, using the UTC year of the order's `createdAt` and the order's number padded to 6 digits."
  it('pads the hundredth order number with three zeros', async () => {
    const app = appAt();
    for (let count = 0; count < 100; count += 1) {
      await placeOrder(app, 'token-alice', ['p-pen', 1]);
    }
    const reply = await invoice(app, 'o-100', 'token-alice');
    expect(reply.status).toBe(200);
    expect(reply.body.invoiceNumber).toBe('INV-2026-000100');
  });

  // "`taxablePaise` is `totalPaise * 100 / 118` rounded to the nearest paise (half rounds up), and `gstPaise` is `totalPaise - taxablePaise`."
  it('rounds once on the order total rather than once for every line', async () => {
    const app = appAt();
    await placeOrder(app, 'token-alice', ['p-pen', 1], ['p-soap', 1]);
    const reply = await invoice(app, 'o-1', 'token-alice');
    expect(reply.status).toBe(200);
    // 650000 / 118 = 5508.47; rounding the lines apart would give 1695 + 3814 = 5509
    expect(reply.body).toMatchObject({ totalPaise: 6500, taxablePaise: 5508, gstPaise: 992 });
  });

  // "`taxablePaise` is `totalPaise * 100 / 118` rounded to the nearest paise (half rounds up), and `gstPaise` is `totalPaise - taxablePaise`."
  it('charges no GST on an order totalling a single paisa', async () => {
    const app = appAt();
    await setPrice(app, 'p-pen', 1);
    await placeOrder(app, 'token-alice', ['p-pen', 1]);
    const reply = await invoice(app, 'o-1', 'token-alice');
    expect(reply.status).toBe(200);
    // 100 / 118 = 0.85, which rounds to 1
    expect(reply.body).toMatchObject({ totalPaise: 1, taxablePaise: 1, gstPaise: 0 });
  });

  // "`taxablePaise` is `totalPaise * 100 / 118` rounded to the nearest paise (half rounds up), and `gstPaise` is `totalPaise - taxablePaise`."
  it('splits a very large order total exactly', async () => {
    const app = appAt();
    await setPrice(app, 'p-lamp', 10000000);
    await placeOrder(app, 'token-alice', ['p-lamp', 5]);
    const reply = await invoice(app, 'o-1', 'token-alice');
    expect(reply.status).toBe(200);
    // 5000000000 / 118 = 42372881.36
    expect(reply.body).toMatchObject({ totalPaise: 50000000, taxablePaise: 42372881, gstPaise: 7627119 });
  });

  // "A refunded order gives `409 no_invoice`."
  it('refuses an admin the invoice of an order the admin refunded, without touching stock or status', async () => {
    const app = appAt();
    await placeOrder(app, 'token-alice', ['p-tea', 2]);
    const refund = await send(app, 'POST', '/orders/o-1/refund', 'token-admin');
    expect(refund.status).toBe(200);
    await expectError(app, 'o-1', 'token-admin', 409, 'no_invoice');
    const tea = await send(app, 'GET', '/products/p-tea', 'token-admin');
    expect(tea.body.stock).toBe(40);
    const order = await send(app, 'GET', '/orders/o-1', 'token-alice');
    expect(order.body.status).toBe('refunded');
  });

  // "Visibility is the same as `GET /orders/:id`; otherwise `404 not_found`."
  it('answers not found to an admin and a customer asking for the next order number before it exists', async () => {
    const app = appAt();
    await placeOrder(app, 'token-alice', ['p-pen', 1]);
    await expectError(app, 'o-2', 'token-admin', 404, 'not_found');
    await expectError(app, 'o-2', 'token-alice', 404, 'not_found');
  });
});
