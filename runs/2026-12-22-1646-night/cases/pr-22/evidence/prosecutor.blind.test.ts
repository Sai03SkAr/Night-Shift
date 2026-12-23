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
  status: string;
  totalPaise: number;
}

const MID_2026 = '2026-06-15T10:00:00.000Z';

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

function appAt(instant: string): App {
  return createApp({ now: () => new Date(instant) });
}

async function addToCart(app: App, token: string, productId: string, quantity: number): Promise<void> {
  const added = await send(app, 'POST', '/cart/items', token, { productId, quantity });
  expect(added.status).toBe(200);
}

async function checkout(app: App, token: string): Promise<string> {
  const order = await send<OrderBody>(app, 'POST', '/orders', token);
  expect(order.status).toBe(201);
  return order.body.id;
}

async function placeOrder(app: App, token: string, productId: string, quantity: number): Promise<string> {
  await addToCart(app, token, productId, quantity);
  return checkout(app, token);
}

async function setPrice(app: App, productId: string, pricePaise: number): Promise<void> {
  const changed = await send(app, 'PATCH', `/admin/products/${productId}/price`, 'token-admin', { pricePaise });
  expect(changed.status).toBe(200);
}

function invoiceOf<T = InvoiceBody>(app: App, orderId: string, token: string): Promise<Reply<T>> {
  const path = `/orders/${orderId}/invoice`;
  return send<T>(app, 'GET', path, token);
}

async function invoiceForTotal(totalPaise: number): Promise<Reply<InvoiceBody>> {
  const app = appAt(MID_2026);
  await setPrice(app, 'p-pen', totalPaise);
  const orderId = await placeOrder(app, 'token-alice', 'p-pen', 1);
  return invoiceOf(app, orderId, 'token-alice');
}

async function stockOf(app: App, productId: string): Promise<number> {
  const product = await send<{ stock: number }>(app, 'GET', `/products/${productId}`);
  return product.body.stock;
}

describe('GST invoice for an order', () => {
  // "`GET /orders/:id/invoice` returns `200 { "invoiceNumber", "orderId", "totalPaise", "taxablePaise", "gstPaise" }`."
  it('returns the five invoice fields without changing the order, stock or cart', async () => {
    const app = appAt(MID_2026);
    const orderId = await placeOrder(app, 'token-alice', 'p-pen', 3);
    await setPrice(app, 'p-pen', 5000);
    await addToCart(app, 'token-alice', 'p-soap', 2);
    const orderBefore = await send<OrderBody>(app, 'GET', `/orders/${orderId}`, 'token-alice');
    const cartBefore = await send(app, 'GET', '/cart', 'token-alice');

    const invoice = await invoiceOf(app, orderId, 'token-alice');

    expect(invoice.status).toBe(200);
    expect(invoice.body).toEqual({
      invoiceNumber: 'INV-2026-000001',
      orderId: 'o-1',
      totalPaise: 6000,
      taxablePaise: 5085,
      gstPaise: 915,
    });
    const orderAfter = await send<OrderBody>(app, 'GET', `/orders/${orderId}`, 'token-alice');
    expect(orderAfter.body).toEqual(orderBefore.body);
    const cartAfter = await send(app, 'GET', '/cart', 'token-alice');
    expect(cartAfter.body).toEqual(cartBefore.body);
    expect(await stockOf(app, 'p-pen')).toBe(197);
    expect(await stockOf(app, 'p-soap')).toBe(100);
  });

  // "Prices include 18% GST."
  it('takes the GST out of the order total instead of adding it on top', async () => {
    const invoice = await invoiceForTotal(11800);

    expect(invoice.status).toBe(200);
    expect(invoice.body).toMatchObject({ totalPaise: 11800, taxablePaise: 10000, gstPaise: 1800 });
  });

  // "`taxablePaise` is `totalPaise * 100 / 118` rounded to the nearest paise (half rounds up), and `gstPaise` is `totalPaise - taxablePaise`."
  it('rounds the taxable amount down when the fraction is just under a half', async () => {
    // 23 * 100 / 118 = 19 + 58/118
    const invoice = await invoiceForTotal(23);

    expect(invoice.status).toBe(200);
    expect(invoice.body).toMatchObject({ totalPaise: 23, taxablePaise: 19, gstPaise: 4 });
  });

  // "`taxablePaise` is `totalPaise * 100 / 118` rounded to the nearest paise (half rounds up), and `gstPaise` is `totalPaise - taxablePaise`."
  it('rounds the taxable amount up when the fraction is just over a half', async () => {
    // 36 * 100 / 118 = 30 + 60/118
    const invoice = await invoiceForTotal(36);

    expect(invoice.status).toBe(200);
    expect(invoice.body).toMatchObject({ totalPaise: 36, taxablePaise: 31, gstPaise: 5 });
  });

  // "`taxablePaise` is `totalPaise * 100 / 118` rounded to the nearest paise (half rounds up), and `gstPaise` is `totalPaise - taxablePaise`."
  it('splits the discounted total of an order that used a coupon', async () => {
    const app = appAt(MID_2026);
    await addToCart(app, 'token-alice', 'p-tea', 4);
    const coupon = await send(app, 'POST', '/cart/coupon', 'token-alice', { code: 'FLAT200' });
    expect(coupon.status).toBe(200);
    const orderId = await checkout(app, 'token-alice');

    const invoice = await invoiceOf(app, orderId, 'token-alice');

    // 4 * 25000 - 20000 = 80000, and 80000 * 100 / 118 = 67796.61
    expect(invoice.status).toBe(200);
    expect(invoice.body).toMatchObject({ totalPaise: 80000, taxablePaise: 67797, gstPaise: 12203 });
  });

  // "`invoiceNumber` is `INV-<year>-<number>`, using the UTC year of the order's `createdAt` and the order's number padded to 6 digits."
  it('uses the UTC year in which the order was created, not the year it is read', async () => {
    let instant = '2026-12-31T23:59:59.999Z';
    const app = createApp({ now: () => new Date(instant) });
    const lastOfYear = await placeOrder(app, 'token-alice', 'p-pen', 1);
    instant = '2027-01-01T00:00:00.000Z';
    const firstOfYear = await placeOrder(app, 'token-alice', 'p-pen', 1);

    const older = await invoiceOf(app, lastOfYear, 'token-alice');
    const newer = await invoiceOf(app, firstOfYear, 'token-alice');

    expect(older.body.invoiceNumber).toBe('INV-2026-000001');
    expect(newer.body.invoiceNumber).toBe('INV-2027-000002');
  });

  // "`invoiceNumber` is `INV-<year>-<number>`, using the UTC year of the order's `createdAt` and the order's number padded to 6 digits."
  it('pads the shop-wide order number to six digits', async () => {
    const app = appAt(MID_2026);
    for (let count = 1; count <= 10; count += 1) {
      await placeOrder(app, count % 2 === 0 ? 'token-alice' : 'token-bob', 'p-pen', 1);
    }

    const seventh = await invoiceOf(app, 'o-7', 'token-bob');
    const tenth = await invoiceOf(app, 'o-10', 'token-alice');

    expect(seventh.body.invoiceNumber).toBe('INV-2026-000007');
    expect(tenth.body.invoiceNumber).toBe('INV-2026-000010');
  });

  // "Visibility is the same as `GET /orders/:id`; otherwise `404 not_found`."
  it('hides unknown orders and other customers orders, refunded or not, as not found', async () => {
    const app = appAt(MID_2026);
    const kept = await placeOrder(app, 'token-alice', 'p-pen', 1);
    const refunded = await placeOrder(app, 'token-alice', 'p-pen', 1);
    const refund = await send(app, 'POST', `/orders/${refunded}/refund`, 'token-alice');
    expect(refund.status).toBe(200);

    for (const [orderId, token] of [
      [kept, 'token-bob'],
      [refunded, 'token-bob'],
      ['o-99', 'token-alice'],
      ['o-99', 'token-admin'],
    ] as const) {
      const reply = await invoiceOf<ErrorBody>(app, orderId, token);
      expect(reply.status).toBe(404);
      expect(reply.body.error.code).toBe('not_found');
    }
  });

  // "Visibility is the same as `GET /orders/:id`; otherwise `404 not_found`."
  it('lets an admin read the invoice of a customer order', async () => {
    const app = appAt(MID_2026);
    const orderId = await placeOrder(app, 'token-bob', 'p-soap', 1);

    const invoice = await invoiceOf(app, orderId, 'token-admin');

    // 4500 * 100 / 118 = 3813.56
    expect(invoice.status).toBe(200);
    expect(invoice.body).toEqual({
      invoiceNumber: 'INV-2026-000001',
      orderId: 'o-1',
      totalPaise: 4500,
      taxablePaise: 3814,
      gstPaise: 686,
    });
  });

  // "A refunded order gives `409 no_invoice`."
  it('refuses an invoice once the order is refunded and leaves other orders alone', async () => {
    const app = appAt(MID_2026);
    const refunded = await placeOrder(app, 'token-alice', 'p-pen', 2);
    const other = await placeOrder(app, 'token-bob', 'p-pen', 3);
    const before = await invoiceOf(app, refunded, 'token-alice');
    expect(before.status).toBe(200);
    const refund = await send(app, 'POST', `/orders/${refunded}/refund`, 'token-alice');
    expect(refund.status).toBe(200);

    for (const token of ['token-alice', 'token-admin']) {
      const reply = await invoiceOf<ErrorBody>(app, refunded, token);
      expect(reply.status).toBe(409);
      expect(reply.body.error.code).toBe('no_invoice');
    }

    const untouched = await invoiceOf(app, other, 'token-bob');
    expect(untouched.status).toBe(200);
    expect(untouched.body.totalPaise).toBe(6000);
    // 200 - 2 - 3 = 195, plus the 2 restored by the refund
    expect(await stockOf(app, 'p-pen')).toBe(197);
  });
});
