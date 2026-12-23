import { describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.ts';

type App = ReturnType<typeof createApp>;

interface Reply<T> {
  status: number;
  body: T;
}

interface InvoiceBody {
  invoiceNumber: string;
  orderId: string;
  totalPaise: number;
  taxablePaise: number;
  gstPaise: number;
}

interface ErrorBody {
  error: { code: string };
}

interface OrderBody {
  id: string;
  totalPaise: number;
}

const ALICE = 'token-alice';
const BOB = 'token-bob';
const ADMIN = 'token-admin';
const MID_2026 = '2026-06-15T12:00:00.000Z';

function newApp(): App {
  return createApp({ now: () => new Date(MID_2026) });
}

async function send<T>(app: App, method: string, path: string, token: string, body?: unknown): Promise<Reply<T>> {
  const headers: Record<string, string> = { Authorization: `Bearer ${token}` };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const response = await app.request(path, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: response.status, body: JSON.parse(await response.text()) as T };
}

async function addToCart(app: App, token: string, productId: string, quantity: number): Promise<void> {
  const added = await send<unknown>(app, 'POST', '/cart/items', token, { productId, quantity });
  expect(added.status).toBe(200);
}

async function checkout(app: App, token: string): Promise<OrderBody> {
  const order = await send<OrderBody>(app, 'POST', '/orders', token);
  expect(order.status).toBe(201);
  return order.body;
}

async function placeOrder(app: App, token: string, productId: string, quantity: number): Promise<OrderBody> {
  await addToCart(app, token, productId, quantity);
  return checkout(app, token);
}

async function refund(app: App, token: string, orderId: string): Promise<void> {
  const refunded = await send<unknown>(app, 'POST', `/orders/${orderId}/refund`, token);
  expect(refunded.status).toBe(200);
}

function readInvoice(app: App, token: string, orderId: string): Promise<Reply<InvoiceBody>> {
  return send<InvoiceBody>(app, 'GET', `/orders/${orderId}/invoice`, token);
}

async function expectRefusal(app: App, method: string, path: string, token: string, status: number, code: string): Promise<void> {
  const reply = await send<ErrorBody>(app, method, path, token);
  expect(reply.status).toBe(status);
  expect(reply.body.error.code).toBe(code);
}

describe('GST invoice, cross-examination', () => {
  // "Prices include 18% GST."
  it('takes GST out of the reduced total when a flat coupon applies at exactly its minimum subtotal', async () => {
    const app = newApp();
    await addToCart(app, ALICE, 'p-tea', 4);
    const coupon = await send<unknown>(app, 'POST', '/cart/coupon', ALICE, { code: 'FLAT200' });
    expect(coupon.status).toBe(200);
    await checkout(app, ALICE);

    const invoice = await readInvoice(app, ALICE, 'o-1');

    expect(invoice.status).toBe(200);
    expect(invoice.body).toMatchObject({ totalPaise: 80000, taxablePaise: 67797, gstPaise: 12203 });
  });

  // "Prices include 18% GST."
  it('does not add GST on top of a price that changed while the item was waiting in the cart', async () => {
    const app = newApp();
    await addToCart(app, BOB, 'p-tea', 1);
    const repriced = await send<unknown>(app, 'PATCH', '/admin/products/p-tea/price', ADMIN, { pricePaise: 11800 });
    expect(repriced.status).toBe(200);
    await checkout(app, BOB);

    const invoice = await readInvoice(app, BOB, 'o-1');

    expect(invoice.status).toBe(200);
    expect(invoice.body).toMatchObject({ totalPaise: 11800, taxablePaise: 10000, gstPaise: 1800 });
  });

  // "`invoiceNumber` is `INV-<year>-<number>`, using the UTC year of the order's `createdAt` and the order's number padded to 6 digits."
  it('keeps counting order numbers into the next year instead of restarting them', async () => {
    let clock = '2026-12-31T23:59:59.999Z';
    const app = createApp({ now: () => new Date(clock) });
    await placeOrder(app, ALICE, 'p-pen', 1);
    clock = '2027-01-01T00:00:00.000Z';
    await placeOrder(app, ALICE, 'p-pen', 1);

    const newer = await readInvoice(app, ALICE, 'o-2');
    const older = await readInvoice(app, ALICE, 'o-1');

    expect(newer.body.invoiceNumber).toBe('INV-2027-000002');
    expect(older.body.invoiceNumber).toBe('INV-2026-000001');
  });

  // "`invoiceNumber` is `INV-<year>-<number>`, using the UTC year of the order's `createdAt` and the order's number padded to 6 digits."
  it('pads the thousandth order number with two zeros', async () => {
    const app = newApp();
    for (let count = 1; count < 1000; count += 1) {
      const earlier = await placeOrder(app, ALICE, 'p-pen', 1);
      await refund(app, ALICE, earlier.id);
    }
    await placeOrder(app, ALICE, 'p-pen', 1);

    const invoice = await readInvoice(app, ALICE, 'o-1000');

    expect(invoice.status).toBe(200);
    expect(invoice.body.invoiceNumber).toBe('INV-2026-001000');
  });

  // "A refunded order gives `409 no_invoice`."
  it('refuses the owner an invoice for an order that an admin refunded', async () => {
    const app = newApp();
    await placeOrder(app, ALICE, 'p-book', 1);
    await refund(app, ADMIN, 'o-1');

    await expectRefusal(app, 'GET', '/orders/o-1/invoice', ALICE, 409, 'no_invoice');
  });

  // "A refunded order gives `409 no_invoice`."
  it('still refuses an invoice after a second refund and a cancel are turned down on a refunded order', async () => {
    const app = newApp();
    await placeOrder(app, ALICE, 'p-lamp', 1);
    await refund(app, ALICE, 'o-1');
    await expectRefusal(app, 'POST', '/orders/o-1/refund', ALICE, 409, 'already_refunded');
    await expectRefusal(app, 'POST', '/orders/o-1/cancel', ALICE, 409, 'not_cancellable');

    await expectRefusal(app, 'GET', '/orders/o-1/invoice', ALICE, 409, 'no_invoice');
  });

  // "`GET /orders/:id/invoice` returns `200 { "invoiceNumber", "orderId", "totalPaise", "taxablePaise", "gstPaise" }`."
  it('still serves the invoice after another customer has been refused a refund of the order', async () => {
    const app = newApp();
    await placeOrder(app, ALICE, 'p-pen', 1);
    await expectRefusal(app, 'POST', '/orders/o-1/refund', BOB, 404, 'not_found');

    const invoice = await readInvoice(app, ALICE, 'o-1');

    expect(invoice.status).toBe(200);
    expect(invoice.body).toEqual({
      invoiceNumber: 'INV-2026-000001',
      orderId: 'o-1',
      totalPaise: 2000,
      taxablePaise: 1695,
      gstPaise: 305,
    });
  });

  // "`GET /orders/:id/invoice` returns `200 { "invoiceNumber", "orderId", "totalPaise", "taxablePaise", "gstPaise" }`."
  it('leaves the sales report unchanged after invoices are served and refused', async () => {
    const app = newApp();
    await placeOrder(app, ALICE, 'p-pen', 1);
    await placeOrder(app, BOB, 'p-soap', 1);
    await refund(app, ALICE, 'o-1');

    const served = await readInvoice(app, BOB, 'o-2');
    await expectRefusal(app, 'GET', '/orders/o-1/invoice', ALICE, 409, 'no_invoice');
    await expectRefusal(app, 'GET', '/orders/o-2/invoice', ALICE, 404, 'not_found');
    const report = await send<unknown>(app, 'GET', '/admin/reports/sales', ADMIN);

    expect(served.status).toBe(200);
    expect(report.status).toBe(200);
    expect(report.body).toEqual({ orders: 1, revenuePaise: 4500 });
  });
});
