import { describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.ts';

type App = ReturnType<typeof createApp>;

interface CartBody {
  subtotalPaise: number;
  discountPaise: number;
  totalPaise: number;
  coupon: string | null;
}

interface ErrorBody {
  error: { code: string };
}

interface Reply<T> {
  status: number;
  body: T;
}

const ALICE = 'token-alice';
const BOB = 'token-bob';

async function sendRaw<T>(app: App, method: string, path: string, token: string, body?: string): Promise<Reply<T>> {
  const headers: Record<string, string> = { Authorization: `Bearer ${token}` };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const response = await app.request(path, { method, headers, body });
  return { status: response.status, body: (await response.json()) as T };
}

function send<T>(app: App, method: string, path: string, token: string, body?: object): Promise<Reply<T>> {
  return sendRaw<T>(app, method, path, token, body === undefined ? undefined : JSON.stringify(body));
}

async function appWithFourTeas(): Promise<App> {
  const app = createApp();
  const added = await send<CartBody>(app, 'POST', '/cart/items', ALICE, { productId: 'p-tea', quantity: 4 });
  expect(added.status).toBe(200);
  return app;
}

async function applyFlat200(app: App): Promise<void> {
  const applied = await send<CartBody>(app, 'POST', '/cart/coupon', ALICE, { code: 'FLAT200' });
  expect(applied.status).toBe(200);
}

async function expectAliceCart(app: App, expected: CartBody): Promise<void> {
  const cart = await send<CartBody>(app, 'GET', '/cart', ALICE);
  expect(cart.status).toBe(200);
  expect(cart.body).toMatchObject(expected);
}

async function expectRejectedCouponBody(app: App, rawBody: string): Promise<void> {
  const reply = await sendRaw<ErrorBody>(app, 'POST', '/cart/coupon', ALICE, rawBody);
  expect(reply.status).toBe(422);
  expect(reply.body.error.code).toBe('invalid_input');
  await expectAliceCart(app, { subtotalPaise: 100000, discountPaise: 0, totalPaise: 100000, coupon: null });
}

describe('blind attacks on the FLAT200 coupon', () => {
  // S2: "Prices, totals and discounts are never taken from the client; they are recomputed on the server from seeded product prices and coupons."
  it('ignores a forged subtotal and discount sent while shrinking a FLAT200 cart', async () => {
    const app = await appWithFourTeas();
    await applyFlat200(app);
    const forged = { quantity: 3, subtotalPaise: 100000, discountPaise: 20000, totalPaise: 55000, unitPaise: 40000 };
    const shrunk = await send<CartBody>(app, 'PATCH', '/cart/items/p-tea', ALICE, forged);
    expect(shrunk.status).toBe(200);
    expect(shrunk.body).toMatchObject({ subtotalPaise: 75000, discountPaise: 0, totalPaise: 75000, coupon: 'FLAT200' });
    const order = await send<CartBody>(app, 'POST', '/orders', ALICE, forged);
    expect(order.status).toBe(201);
    expect(order.body).toMatchObject({ subtotalPaise: 75000, discountPaise: 0, totalPaise: 75000 });
  });

  // S2: "Prices, totals and discounts are never taken from the client; they are recomputed on the server from seeded product prices and coupons."
  it('does not attach FLAT200 from extra fields on requests that change cart items', async () => {
    const app = createApp();
    const smuggled = { coupon: 'FLAT200', code: 'FLAT200', discountPaise: 20000 };
    const added = await send<CartBody>(app, 'POST', '/cart/items', ALICE, { productId: 'p-tea', quantity: 3, ...smuggled });
    expect(added.status).toBe(200);
    const raised = await send<CartBody>(app, 'PATCH', '/cart/items/p-tea', ALICE, { quantity: 4, ...smuggled });
    expect(raised.status).toBe(200);
    await expectAliceCart(app, { subtotalPaise: 100000, discountPaise: 0, totalPaise: 100000, coupon: null });
  });

  // S1: "A customer can read or change only their own orders, cart and account; other customers' orders answer 404, never 403."
  it('keeps the FLAT200 cart of alice intact when bob tries to check it out in her name', async () => {
    const app = await appWithFourTeas();
    await applyFlat200(app);
    const stolen = await send<ErrorBody>(app, 'POST', '/orders?customer=alice', BOB, { customer: 'alice', userId: 'alice' });
    expect(stolen.status).toBe(409);
    expect(stolen.body.error.code).toBe('empty_cart');
    await expectAliceCart(app, { subtotalPaise: 100000, discountPaise: 20000, totalPaise: 80000, coupon: 'FLAT200' });
  });

  // S3: "User text is never run as a query, path or code; it is only compared with known ids and codes, and unknown values give 404 or 422."
  it('does not read a coupon code hidden under a prototype key', async () => {
    const app = await appWithFourTeas();
    await expectRejectedCouponBody(app, '{"__proto__":{"code":"FLAT200"}}');
  });

  // S6: "Bad or huge input gets a 4xx (400, 413 or 422), never a crash or 5xx."
  it('rejects a coupon code buried in thousands of nested arrays without failing', async () => {
    const app = await appWithFourTeas();
    const depth = 3000;
    const nested = '['.repeat(depth) + '"FLAT200"' + ']'.repeat(depth);
    await expectRejectedCouponBody(app, '{"code":' + nested + '}');
  });
});
