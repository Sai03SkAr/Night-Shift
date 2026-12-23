import { describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.ts';

type App = ReturnType<typeof createApp>;

interface Reply<T> {
  status: number;
  body: T;
}

interface Invoice {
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
const BOB = 'token-bob';
const ADMIN = 'token-admin';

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

function appAt(instant: string): App {
  return createApp({ now: () => new Date(instant) });
}

async function addToCart(app: App, token: string, productId: string, quantity: number): Promise<void> {
  const added = await send<unknown>(app, 'POST', '/cart/items', token, { productId, quantity });
  expect(added.status).toBe(200);
}

async function checkout(app: App, token: string): Promise<string> {
  const order = await send<{ id: string }>(app, 'POST', '/orders', token);
  expect(order.status).toBe(201);
  return order.body.id;
}

async function buy(app: App, token: string, productId: string, quantity = 1): Promise<string> {
  await addToCart(app, token, productId, quantity);
  return checkout(app, token);
}

async function setPrice(app: App, productId: string, pricePaise: number): Promise<void> {
  const patched = await send<unknown>(app, 'PATCH', `/admin/products/${productId}/price`, ADMIN, { pricePaise });
  expect(patched.status).toBe(200);
}

async function refund(app: App, token: string, orderId: string): Promise<void> {
  const refunded = await send<unknown>(app, 'POST', `/orders/${orderId}/refund`, token);
  expect(refunded.status).toBe(200);
}

function getInvoice<T = Invoice>(app: App, token: string, orderId: string): Promise<Reply<T>> {
  return send<T>(app, 'GET', `/orders/${orderId}/invoice`, token);
}

async function expectRefusal(app: App, token: string, orderId: string, status: number, code: string): Promise<void> {
  const reply = await getInvoice<ErrorBody>(app, token, orderId);
  expect(reply.status).toBe(status);
  expect(reply.body.error.code).toBe(code);
}

async function snapshot(app: App): Promise<unknown[]> {
  const paths = ['/products', '/cart', '/orders'];
  const replies = await Promise.all(paths.map((path) => send<unknown>(app, 'GET', path, ALICE)));
  return replies.map((reply) => reply.body);
}

describe('GST invoice for an order', () => {
  // "`GET /orders/:id/invoice` returns `200 { "invoiceNumber", "orderId", "totalPaise", "taxablePaise", "gstPaise" }`."
  it('returns the five invoice fields for a placed order', async () => {
    const app = appAt('2026-05-06T07:08:09.000Z');
    await addToCart(app, ALICE, 'p-pen', 2);
    await addToCart(app, ALICE, 'p-soap', 1);
    const orderId = await checkout(app, ALICE);

    const reply = await getInvoice(app, ALICE, orderId);

    expect(reply.status).toBe(200);
    expect(reply.body).toEqual({
      invoiceNumber: 'INV-2026-000001',
      orderId: 'o-1',
      totalPaise: 8500,
      taxablePaise: 7203,
      gstPaise: 1297,
    });
  });

  // "`taxablePaise` is `totalPaise * 100 / 118` rounded to the nearest paise (half rounds up), and `gstPaise` is `totalPaise - taxablePaise`."
  it('rounds the taxable amount to the nearest paise on both sides of a half', async () => {
    const app = createApp();
    const cases = [
      { totalPaise: 1, taxablePaise: 1, gstPaise: 0 },
      { totalPaise: 23, taxablePaise: 19, gstPaise: 4 },
      { totalPaise: 36, taxablePaise: 31, gstPaise: 5 },
      { totalPaise: 59, taxablePaise: 50, gstPaise: 9 },
      { totalPaise: 129900, taxablePaise: 110085, gstPaise: 19815 },
    ];

    for (const expected of cases) {
      await setPrice(app, 'p-pen', expected.totalPaise);
      const orderId = await buy(app, ALICE, 'p-pen');
      const reply = await getInvoice(app, ALICE, orderId);
      expect(reply.status).toBe(200);
      expect(reply.body).toMatchObject(expected);
    }
  });

  // "Prices include 18% GST."
  it('takes the GST out of the discounted order total and keeps it after a price change', async () => {
    const app = createApp();
    await addToCart(app, ALICE, 'p-tea', 1);
    const applied = await send<unknown>(app, 'POST', '/cart/coupon', ALICE, { code: 'WELCOME10' });
    expect(applied.status).toBe(200);
    const orderId = await checkout(app, ALICE);
    await setPrice(app, 'p-tea', 99000);

    const reply = await getInvoice(app, ALICE, orderId);

    expect(reply.status).toBe(200);
    expect(reply.body).toMatchObject({ totalPaise: 22500, taxablePaise: 19068, gstPaise: 3432 });
  });

  // "`invoiceNumber` is `INV-<year>-<number>`, using the UTC year of the order's `createdAt` and the order's number padded to 6 digits."
  it('takes the invoice year from the UTC creation time on both sides of new year', async () => {
    let instant = '2026-12-31T23:59:59.999Z';
    const app = createApp({ now: () => new Date(instant) });
    const before = await buy(app, ALICE, 'p-pen');
    instant = '2027-01-01T00:00:00.000Z';
    const after = await buy(app, ALICE, 'p-pen');
    instant = '2028-06-01T12:00:00.000Z';

    const first = await getInvoice(app, ALICE, before);
    const second = await getInvoice(app, ALICE, after);

    expect(first.body.invoiceNumber).toBe('INV-2026-000001');
    expect(second.body.invoiceNumber).toBe('INV-2027-000002');
  });

  // "Order `o-7` from 2026 is `INV-2026-000007`."
  it('pads the order number to six digits for one and two digit orders', async () => {
    const app = appAt('2026-02-03T04:05:06.000Z');
    for (let count = 1; count <= 10; count += 1) {
      await buy(app, count % 2 === 0 ? BOB : ALICE, 'p-pen');
    }

    const seventh = await getInvoice(app, ALICE, 'o-7');
    const tenth = await getInvoice(app, BOB, 'o-10');

    expect(seventh.body.invoiceNumber).toBe('INV-2026-000007');
    expect(tenth.body.invoiceNumber).toBe('INV-2026-000010');
  });

  // "Visibility is the same as `GET /orders/:id`; otherwise `404 not_found`."
  it('shows an invoice to its owner and an admin but hides it from another customer', async () => {
    const app = createApp();
    const orderId = await buy(app, ALICE, 'p-book');

    const owner = await getInvoice(app, ALICE, orderId);
    const admin = await getInvoice(app, ADMIN, orderId);

    expect(owner.status).toBe(200);
    expect(admin.status).toBe(200);
    expect(admin.body).toEqual(owner.body);
    await expectRefusal(app, BOB, orderId, 404, 'not_found');
    await expectRefusal(app, ALICE, 'o-2', 404, 'not_found');
    await expectRefusal(app, ADMIN, 'o-2', 404, 'not_found');
  });

  // "A refunded order gives `409 no_invoice`."
  it('refuses an invoice for a refunded order while other orders keep theirs', async () => {
    const app = createApp();
    const refundedId = await buy(app, ALICE, 'p-rice');
    const keptId = await buy(app, ALICE, 'p-rice');
    expect((await getInvoice(app, ALICE, refundedId)).status).toBe(200);
    await refund(app, ALICE, refundedId);

    await expectRefusal(app, ALICE, refundedId, 409, 'no_invoice');
    await expectRefusal(app, ADMIN, refundedId, 409, 'no_invoice');
    const kept = await getInvoice(app, ALICE, keptId);
    expect(kept.status).toBe(200);
    expect(kept.body).toMatchObject({ totalPaise: 18000, taxablePaise: 15254, gstPaise: 2746 });
  });

  // "Visibility is the same as `GET /orders/:id`; otherwise `404 not_found`."
  it('answers not found rather than no invoice for another customer’s refunded order', async () => {
    const app = createApp();
    const orderId = await buy(app, ALICE, 'p-soap');
    await refund(app, ALICE, orderId);

    await expectRefusal(app, BOB, orderId, 404, 'not_found');
  });

  // "`GET /orders/:id/invoice` returns `200 { "invoiceNumber", "orderId", "totalPaise", "taxablePaise", "gstPaise" }`."
  it('leaves stock, cart and orders unchanged when an invoice is read', async () => {
    const app = createApp();
    const orderId = await buy(app, ALICE, 'p-lamp', 2);
    await addToCart(app, ALICE, 'p-tea', 1);
    const earlier = await snapshot(app);

    expect((await getInvoice(app, ALICE, orderId)).status).toBe(200);
    expect((await getInvoice(app, ALICE, orderId)).status).toBe(200);

    expect(await snapshot(app)).toEqual(earlier);
  });
});
