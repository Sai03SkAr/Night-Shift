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

const ALICE = 'token-alice';
const ADMIN = 'token-admin';
const NOW = '2026-05-06T07:08:09.000Z';

function newShop(): App {
  return createApp({ now: () => new Date(NOW) });
}

async function send<T>(app: App, method: string, path: string, token: string, body?: unknown): Promise<Reply<T>> {
  const headers: Record<string, string> = { Authorization: `Bearer ${token}` };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const response = await app.request(path, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  return { status: response.status, body: JSON.parse(text) as T };
}

async function addToCart(app: App, token: string, productId: string, quantity: number): Promise<void> {
  const added = await send(app, 'POST', '/cart/items', token, { productId, quantity });
  expect(added.status).toBe(200);
}

async function checkout(app: App, token: string): Promise<string> {
  const order = await send<{ id: string }>(app, 'POST', '/orders', token);
  expect(order.status).toBe(201);
  return order.body.id;
}

async function placeOrder(app: App, token: string, productId: string, quantity: number): Promise<string> {
  await addToCart(app, token, productId, quantity);
  return checkout(app, token);
}

async function setPrice(app: App, productId: string, pricePaise: number): Promise<void> {
  const changed = await send(app, 'PATCH', `/admin/products/${productId}/price`, ADMIN, { pricePaise });
  expect(changed.status).toBe(200);
}

async function refund(app: App, token: string, orderId: string): Promise<void> {
  const refunded = await send(app, 'POST', `/orders/${orderId}/refund`, token);
  expect(refunded.status).toBe(200);
}

function readInvoice<T = InvoiceBody>(app: App, token: string, orderId: string): Promise<Reply<T>> {
  return send<T>(app, 'GET', `/orders/${orderId}/invoice`, token);
}

async function expectSplit(app: App, orderId: string, total: number, taxable: number, gst: number): Promise<void> {
  const invoice = await readInvoice(app, ALICE, orderId);
  expect(invoice.status).toBe(200);
  expect(invoice.body).toMatchObject({ orderId, totalPaise: total, taxablePaise: taxable, gstPaise: gst });
}

describe('blind cross-examination of the GST invoice', () => {
  // Prices include 18% GST. `taxablePaise` is `totalPaise * 100 / 118` rounded to the nearest paise (half rounds up), and `gstPaise` is `totalPaise - taxablePaise`.
  it('splits a total that divides evenly by 118 without any rounding drift', async () => {
    const app = newShop();
    await setPrice(app, 'p-pen', 11800);
    const orderId = await placeOrder(app, ALICE, 'p-pen', 1);
    await expectSplit(app, orderId, 11800, 10000, 1800);
  });

  // Prices include 18% GST. `taxablePaise` is `totalPaise * 100 / 118` rounded to the nearest paise (half rounds up), and `gstPaise` is `totalPaise - taxablePaise`.
  it('first charges one paisa of GST when a tiny total goes from three paise to four', async () => {
    const app = newShop();
    await setPrice(app, 'p-pen', 1);
    const three = await placeOrder(app, ALICE, 'p-pen', 3);
    const four = await placeOrder(app, ALICE, 'p-pen', 4);
    await expectSplit(app, three, 3, 3, 0);
    await expectSplit(app, four, 4, 3, 1);
  });

  // Prices include 18% GST. `taxablePaise` is `totalPaise * 100 / 118` rounded to the nearest paise (half rounds up), and `gstPaise` is `totalPaise - taxablePaise`.
  it('splits the full price when a flat coupon stopped applying before checkout', async () => {
    const app = newShop();
    await addToCart(app, ALICE, 'p-tea', 4);
    const coupon = await send(app, 'POST', '/cart/coupon', ALICE, { code: 'FLAT200' });
    expect(coupon.status).toBe(200);
    const lowered = await send(app, 'PATCH', '/cart/items/p-tea', ALICE, { quantity: 3 });
    expect(lowered.status).toBe(200);
    const orderId = await checkout(app, ALICE);
    await expectSplit(app, orderId, 75000, 63559, 11441);
  });

  // A refunded order gives `409 no_invoice`.
  it('stops serving an invoice that was already read once the order is refunded', async () => {
    const app = newShop();
    const orderId = await placeOrder(app, ALICE, 'p-book', 2);
    const before = await readInvoice(app, ALICE, orderId);
    expect(before.status).toBe(200);
    await refund(app, ADMIN, orderId);
    for (const token of [ALICE, ADMIN]) {
      const after = await readInvoice<ErrorBody>(app, token, orderId);
      expect(after.status).toBe(409);
      expect(after.body.error.code).toBe('no_invoice');
    }
  });

  // `invoiceNumber` is `INV-<year>-<number>`, using the UTC year of the order's `createdAt` and the order's number padded to 6 digits.
  it('does not hand the number of a refunded order to the next invoice', async () => {
    const app = newShop();
    const first = await placeOrder(app, ALICE, 'p-soap', 1);
    await refund(app, ALICE, first);
    const second = await placeOrder(app, ALICE, 'p-soap', 1);
    const invoice = await readInvoice(app, ALICE, second);
    expect(invoice.status).toBe(200);
    expect(invoice.body.invoiceNumber).toBe('INV-2026-000002');
  });

  // Visibility is the same as `GET /orders/:id`; otherwise `404 not_found`.
  it('hides the invoice of an order the admin placed from a customer but not from the admin', async () => {
    const app = newShop();
    const orderId = await placeOrder(app, ADMIN, 'p-rice', 1);
    const hidden = await readInvoice<ErrorBody>(app, ALICE, orderId);
    expect(hidden.status).toBe(404);
    expect(hidden.body.error.code).toBe('not_found');
    const own = await readInvoice(app, ADMIN, orderId);
    expect(own.status).toBe(200);
    expect(own.body.totalPaise).toBe(18000);
  });
});
