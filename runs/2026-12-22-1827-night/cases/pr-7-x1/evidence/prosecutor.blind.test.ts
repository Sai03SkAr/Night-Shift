import { describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.ts';

type App = ReturnType<typeof createApp>;

interface Reply<T> {
  status: number;
  body: T;
}

interface Totals {
  coupon: string | null;
  subtotalPaise: number;
  discountPaise: number;
  totalPaise: number;
}

interface ErrorBody {
  error: { code: string };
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

/** Sends one of alice's cart requests that must succeed and returns the cart. */
async function cartCall(app: App, method: string, path: string, body?: unknown): Promise<Totals> {
  const reply = await send<Totals>(app, method, path, 'token-alice', body);
  expect(reply.status).toBe(200);
  return reply.body;
}

function add(app: App, productId: string, quantity: number): Promise<Totals> {
  return cartCall(app, 'POST', '/cart/items', { productId, quantity });
}

function setTea(app: App, quantity: number): Promise<Totals> {
  return cartCall(app, 'PATCH', '/cart/items/p-tea', { quantity });
}

function remove(app: App, productId: string): Promise<Totals> {
  return cartCall(app, 'DELETE', `/cart/items/${productId}`);
}

function applyCoupon(app: App, code: string): Promise<Totals> {
  return cartCall(app, 'POST', '/cart/coupon', { code });
}

async function expectRefused(app: App): Promise<void> {
  const reply = await send<ErrorBody>(app, 'POST', '/cart/coupon', 'token-alice', { code: 'FLAT200' });
  expect(reply.status).toBe(409);
  expect(reply.body.error.code).toBe('coupon_minimum');
}

function readCart(app: App): Promise<Totals> {
  return cartCall(app, 'GET', '/cart');
}

function totals(coupon: string | null, subtotalPaise: number, discountPaise: number, totalPaise: number): Totals {
  return { coupon, subtotalPaise, discountPaise, totalPaise };
}

/** An app where alice has four teas (exactly 100000 paise) with FLAT200 applied. */
async function appWithFlatAtMinimum(): Promise<App> {
  const app = createApp();
  await add(app, 'p-tea', 4);
  await applyCoupon(app, 'FLAT200');
  return app;
}

describe('FLAT200 cross-examination', () => {
  // "`FLAT200` takes 20000 paise off when the cart subtotal is at least 100000 paise."
  it('takes only 20000 paise off when FLAT200 follows WELCOME10 and is entered twice', async () => {
    const app = createApp();
    await add(app, 'p-lamp', 1);
    expect(await applyCoupon(app, 'WELCOME10')).toMatchObject(totals('WELCOME10', 129900, 12990, 116910));
    expect(await applyCoupon(app, 'FLAT200')).toMatchObject(totals('FLAT200', 129900, 20000, 109900));
    expect(await applyCoupon(app, 'FLAT200')).toMatchObject(totals('FLAT200', 129900, 20000, 109900));
  });

  // "`FLAT200` takes 20000 paise off when the cart subtotal is at least 100000 paise."
  it('counts a FLAT200 order at its discounted total in the admin sales report', async () => {
    const app = await appWithFlatAtMinimum();
    const order = await send<Totals>(app, 'POST', '/orders', 'token-alice');
    expect(order.status).toBe(201);
    const report = await send<{ orders: number; revenuePaise: number }>(app, 'GET', '/admin/reports/sales', 'token-admin');
    expect(report.status).toBe(200);
    expect(report.body).toEqual({ orders: 1, revenuePaise: 80000 });
  });

  // "Applying it to a cart below that minimum gives `409 coupon_minimum` and leaves any coupon already on the cart in place."
  it('refuses to reapply FLAT200 to a shrunken cart and leaves the earlier FLAT200 on it', async () => {
    const app = await appWithFlatAtMinimum();
    await setTea(app, 3);
    await expectRefused(app);
    expect(await readCart(app)).toMatchObject(totals('FLAT200', 75000, 0, 75000));
  });

  // "Applying it to a cart below that minimum gives `409 coupon_minimum` and leaves any coupon already on the cart in place."
  it('does not remember a refused FLAT200 once the cart later reaches the minimum', async () => {
    const app = createApp();
    await add(app, 'p-tea', 3);
    await expectRefused(app);
    expect(await add(app, 'p-tea', 1)).toMatchObject(totals(null, 100000, 0, 100000));
  });

  // "If the cart later drops below the minimum, the coupon stays on the cart but `discountPaise` is 0."
  it('keeps FLAT200 on a completely emptied cart with a zero total rather than a negative one', async () => {
    const app = await appWithFlatAtMinimum();
    expect(await remove(app, 'p-tea')).toMatchObject(totals('FLAT200', 0, 0, 0));
    expect(await readCart(app)).toMatchObject(totals('FLAT200', 0, 0, 0));
  });

  // "If the cart rises again, the discount returns."
  it('brings the FLAT200 discount back after each of two separate falls below the minimum', async () => {
    const app = createApp();
    await add(app, 'p-lamp', 1);
    await applyCoupon(app, 'FLAT200');
    expect(await remove(app, 'p-lamp')).toMatchObject(totals('FLAT200', 0, 0, 0));
    expect(await add(app, 'p-tea', 4)).toMatchObject(totals('FLAT200', 100000, 20000, 80000));
    expect(await setTea(app, 3)).toMatchObject(totals('FLAT200', 75000, 0, 75000));
    expect(await add(app, 'p-tea', 2)).toMatchObject(totals('FLAT200', 125000, 20000, 105000));
  });

  // "If the cart rises again, the discount returns."
  it('charges the discounted price when ordering a cart that fell and then rose again', async () => {
    const app = await appWithFlatAtMinimum();
    await setTea(app, 3);
    await setTea(app, 4);
    const order = await send<Totals>(app, 'POST', '/orders', 'token-alice');
    expect(order.status).toBe(201);
    expect(order.body).toMatchObject({ subtotalPaise: 100000, discountPaise: 20000, totalPaise: 80000 });
  });

  // "`WELCOME10` works exactly as before."
  it('lets WELCOME10 replace a dormant FLAT200 and stay at ten percent when the cart rises', async () => {
    const app = await appWithFlatAtMinimum();
    await setTea(app, 2);
    expect(await applyCoupon(app, 'WELCOME10')).toMatchObject(totals('WELCOME10', 50000, 5000, 45000));
    expect(await setTea(app, 4)).toMatchObject(totals('WELCOME10', 100000, 10000, 90000));
  });
});
