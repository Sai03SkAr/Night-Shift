import { describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.ts';

type App = ReturnType<typeof createApp>;

interface Reply<T> {
  status: number;
  body: T;
}

interface CartBody {
  coupon: string | null;
  subtotalPaise: number;
  discountPaise: number;
  totalPaise: number;
}

interface OrderBody {
  id: string;
  discountPaise: number;
  totalPaise: number;
}

interface ErrorBody {
  error: { code: string };
}

const ALICE = 'Bearer token-alice';
const COUPON_PATH = '/cart/coupon';

async function sendRaw<T>(app: App, method: string, path: string, authorization?: string, body?: string): Promise<Reply<T>> {
  const headers: Record<string, string> = {};
  if (authorization !== undefined) headers['Authorization'] = authorization;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const response = await app.request(path, { method, headers, body });
  const text = await response.text();
  return { status: response.status, body: JSON.parse(text) as T };
}

function asAlice<T>(app: App, method: string, path: string, body?: unknown): Promise<Reply<T>> {
  return sendRaw<T>(app, method, path, ALICE, body === undefined ? undefined : JSON.stringify(body));
}

async function addToCart(app: App, productId: string, quantity: number): Promise<void> {
  const reply = await asAlice<CartBody>(app, 'POST', '/cart/items', { productId, quantity });
  expect(reply.status).toBe(200);
}

async function applyCoupon(app: App, code: string): Promise<void> {
  const reply = await asAlice<CartBody>(app, 'POST', COUPON_PATH, { code });
  expect(reply.status).toBe(200);
}

async function expectError(pending: Promise<Reply<ErrorBody>>, status: number, code: string): Promise<void> {
  const reply = await pending;
  expect(reply.status).toBe(status);
  expect(reply.body.error.code).toBe(code);
}

async function expectAliceCart(app: App, expected: CartBody): Promise<void> {
  const cart = await asAlice<CartBody>(app, 'GET', '/cart');
  expect(cart.status).toBe(200);
  expect(cart.body).toMatchObject(expected);
}

async function placeOrder(app: App, discountPaise: number, totalPaise: number): Promise<string> {
  const order = await asAlice<OrderBody>(app, 'POST', '/orders');
  expect(order.status).toBe(201);
  expect(order.body).toMatchObject({ discountPaise, totalPaise });
  return order.body.id;
}

const fullPriceLamp: CartBody = { coupon: null, subtotalPaise: 129900, discountPaise: 0, totalPaise: 129900 };

describe('blind attacks on the FLAT200 coupon', () => {
  // S1: "A customer can read or change only their own orders, cart and account; other customers' orders answer 404, never 403."
  it('does not apply FLAT200 to a cart for a caller with a missing or malformed token', async () => {
    const app = createApp();
    await addToCart(app, 'p-lamp', 1);
    const forged = [undefined, 'Bearer', 'Bearer  token-alice', 'Basic token-alice', 'token-alice', 'Bearer token-alice-x'];
    for (const authorization of forged) {
      const attempt = sendRaw<ErrorBody>(app, 'POST', COUPON_PATH, authorization, JSON.stringify({ code: 'FLAT200' }));
      await expectError(attempt, 401, 'unauthenticated');
    }
    await expectAliceCart(app, fullPriceLamp);
  });

  // S6: "Bad or huge input gets a 4xx (400, 413 or 422), never a crash or 5xx."
  it('answers broken and non-object coupon bodies with a client error', async () => {
    const app = createApp();
    await addToCart(app, 'p-lamp', 1);
    const nested = `${'['.repeat(2000)}${']'.repeat(2000)}`;
    const cases = [
      { body: '{"code":"FLAT200"', status: 400, code: 'bad_json' },
      { body: '['.repeat(4000), status: 400, code: 'bad_json' },
      { body: 'null', status: 422, code: 'invalid_input' },
      { body: '"FLAT200"', status: 422, code: 'invalid_input' },
      { body: '[{"code":"FLAT200"}]', status: 422, code: 'invalid_input' },
      { body: nested, status: 422, code: 'invalid_input' },
      { body: `{"code":${nested}}`, status: 422, code: 'invalid_input' },
    ];
    for (const { body, status, code } of cases) {
      await expectError(sendRaw<ErrorBody>(app, 'POST', COUPON_PATH, ALICE, body), status, code);
    }
    await expectAliceCart(app, fullPriceLamp);
  });

  // S3: "User text is never run as a query, path or code; it is only compared with known ids and codes, and unknown values give 404 or 422."
  it('does not accept look-alike spellings of FLAT200', async () => {
    const app = createApp();
    await addToCart(app, 'p-lamp', 1);
    const lookAlikes = ['flat200', 'Flat200', ' FLAT200', 'FLAT200 ', 'FLAT200\u0000', 'FLAT200,WELCOME10', 'FLAT.00'];
    for (const code of lookAlikes) {
      await expectError(asAlice<ErrorBody>(app, 'POST', COUPON_PATH, { code }), 404, 'coupon_not_found');
    }
    await expectAliceCart(app, fullPriceLamp);
  });

  // S2: "Prices, totals and discounts are never taken from the client; they are recomputed on the server from seeded product prices and coupons."
  it('does not arm a refused FLAT200 to apply itself once the cart grows', async () => {
    const app = createApp();
    await addToCart(app, 'p-tea', 3);
    await expectError(asAlice<ErrorBody>(app, 'POST', COUPON_PATH, { code: 'FLAT200' }), 409, 'coupon_minimum');
    await addToCart(app, 'p-tea', 1);
    await expectAliceCart(app, { coupon: null, subtotalPaise: 100000, discountPaise: 0, totalPaise: 100000 });
    await placeOrder(app, 0, 100000);
  });

  // S2: "Prices, totals and discounts are never taken from the client; they are recomputed on the server from seeded product prices and coupons."
  it('does not stack FLAT200 with itself or with an earlier WELCOME10', async () => {
    const app = createApp();
    await addToCart(app, 'p-lamp', 1);
    for (const code of ['WELCOME10', 'FLAT200', 'FLAT200']) {
      await applyCoupon(app, code);
    }
    await expectAliceCart(app, { coupon: 'FLAT200', subtotalPaise: 129900, discountPaise: 20000, totalPaise: 109900 });
    await placeOrder(app, 20000, 109900);
  });

  // S2: "Prices, totals and discounts are never taken from the client; they are recomputed on the server from seeded product prices and coupons."
  it('does not carry a used FLAT200 into the next cart even after the order is refunded', async () => {
    const app = createApp();
    await addToCart(app, 'p-lamp', 1);
    await applyCoupon(app, 'FLAT200');
    const orderId = await placeOrder(app, 20000, 109900);
    const refund = await asAlice<OrderBody>(app, 'POST', `/orders/${orderId}/refund`);
    expect(refund.status).toBe(200);
    await addToCart(app, 'p-lamp', 1);
    await expectAliceCart(app, fullPriceLamp);
    await placeOrder(app, 0, 129900);
  });
});
