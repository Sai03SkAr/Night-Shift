import { describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.ts';

type App = ReturnType<typeof createApp>;

interface Reply<T> {
  status: number;
  body: T;
}

interface Totals {
  subtotalPaise: number;
  discountPaise: number;
  totalPaise: number;
}

interface CartBody extends Totals {
  coupon: string | null;
}

interface ErrorBody {
  error: { code: string };
}

async function send<T>(app: App, method: string, path: string, body?: unknown, token = 'token-alice'): Promise<Reply<T>> {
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

async function add(app: App, productId: string, quantity: number): Promise<void> {
  const reply = await send<CartBody>(app, 'POST', '/cart/items', { productId, quantity });
  expect(reply.status).toBe(200);
}

async function setQuantity(app: App, productId: string, quantity: number): Promise<void> {
  const reply = await send<CartBody>(app, 'PATCH', `/cart/items/${productId}`, { quantity });
  expect(reply.status).toBe(200);
}

async function applyCoupon(app: App, code: string): Promise<void> {
  const reply = await send<CartBody>(app, 'POST', '/cart/coupon', { code });
  expect(reply.status).toBe(200);
}

async function expectFlatRefused(app: App): Promise<void> {
  const reply = await send<ErrorBody>(app, 'POST', '/cart/coupon', { code: 'FLAT200' });
  expect(reply.status).toBe(409);
  expect(reply.body.error.code).toBe('coupon_minimum');
}

async function expectCart(app: App, coupon: string | null, subtotalPaise: number, discountPaise: number): Promise<void> {
  const cart = await send<CartBody>(app, 'GET', '/cart');
  expect(cart.status).toBe(200);
  expect(cart.body).toMatchObject({ coupon, subtotalPaise, discountPaise, totalPaise: subtotalPaise - discountPaise });
}

describe('FLAT200 and WELCOME10 cross-examination', () => {
  // "`FLAT200` takes 20000 paise off when the cart subtotal is at least 100000 paise."
  it('takes exactly 20000 paise off a mixed cart that is 100 paise over the minimum', async () => {
    const app = createApp();
    await add(app, 'p-rice', 3);
    await add(app, 'p-book', 4);
    await add(app, 'p-soap', 1);
    await add(app, 'p-pen', 1);
    await applyCoupon(app, 'FLAT200');
    await expectCart(app, 'FLAT200', 100100, 20000);
  });

  // "A subtotal of exactly 100000 qualifies."
  it('keeps the discount on an order placed from a single line worth exactly 100000 paise', async () => {
    const app = createApp();
    await add(app, 'p-pen', 50);
    await applyCoupon(app, 'FLAT200');
    const order = await send<Totals>(app, 'POST', '/orders');
    expect(order.status).toBe(201);
    expect(order.body).toMatchObject({ subtotalPaise: 100000, discountPaise: 20000, totalPaise: 80000 });
  });

  // "Applying it to a cart below that minimum gives `409 coupon_minimum` and leaves any coupon already on the cart in place."
  it('keeps a WELCOME10 entered on an empty cart when FLAT200 is then refused', async () => {
    const app = createApp();
    await applyCoupon(app, 'WELCOME10');
    await expectFlatRefused(app);
    await expectCart(app, 'WELCOME10', 0, 0);
  });

  // "Applying it to a cart below that minimum gives `409 coupon_minimum` and leaves any coupon already on the cart in place."
  it('refuses FLAT200 once a large WELCOME10 cart has shrunk and leaves WELCOME10 on it', async () => {
    const app = createApp();
    await add(app, 'p-lamp', 1);
    await add(app, 'p-pen', 1);
    await applyCoupon(app, 'WELCOME10');
    const removed = await send<CartBody>(app, 'DELETE', '/cart/items/p-lamp');
    expect(removed.status).toBe(200);
    await expectFlatRefused(app);
    await expectCart(app, 'WELCOME10', 2000, 200);
  });

  // "If the cart later drops below the minimum, the coupon stays on the cart but `discountPaise` is 0."
  it('zeroes the discount when a line set to quantity 0 takes the cart below the minimum', async () => {
    const app = createApp();
    await add(app, 'p-lamp', 1);
    await add(app, 'p-soap', 2);
    await applyCoupon(app, 'FLAT200');
    await setQuantity(app, 'p-lamp', 0);
    await expectCart(app, 'FLAT200', 9000, 0);
  });

  // "If the cart rises again, the discount returns."
  it('returns the discount after a refused reapply once the quantity is raised back up', async () => {
    const app = createApp();
    await add(app, 'p-tea', 4);
    await applyCoupon(app, 'FLAT200');
    await setQuantity(app, 'p-tea', 1);
    await expectFlatRefused(app);
    await setQuantity(app, 'p-tea', 5);
    await expectCart(app, 'FLAT200', 125000, 20000);
  });

  // "`WELCOME10` works exactly as before."
  it('takes ten percent rather than 20000 paise with WELCOME10 at exactly 100000 paise', async () => {
    const app = createApp();
    await add(app, 'p-tea', 4);
    await applyCoupon(app, 'WELCOME10');
    await expectCart(app, 'WELCOME10', 100000, 10000);
  });

  // "`WELCOME10` works exactly as before."
  it('reports the ten percent discounted revenue for a large WELCOME10 order', async () => {
    const app = createApp();
    await add(app, 'p-lamp', 1);
    await applyCoupon(app, 'WELCOME10');
    const order = await send<Totals>(app, 'POST', '/orders');
    expect(order.status).toBe(201);
    expect(order.body).toMatchObject({ subtotalPaise: 129900, discountPaise: 12990, totalPaise: 116910 });
    const report = await send<{ orders: number; revenuePaise: number }>(app, 'GET', '/admin/reports/sales', undefined, 'token-admin');
    expect(report.status).toBe(200);
    expect(report.body).toEqual({ orders: 1, revenuePaise: 116910 });
  });
});
