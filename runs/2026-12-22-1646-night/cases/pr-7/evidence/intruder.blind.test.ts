import { describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.ts';

type App = ReturnType<typeof createApp>;

interface Reply {
  status: number;
  body: {
    coupon?: string | null;
    subtotalPaise?: number;
    discountPaise?: number;
    totalPaise?: number;
    error?: { code: string };
  };
}

async function send(app: App, method: string, path: string, token: string, body?: unknown): Promise<Reply> {
  const headers: Record<string, string> = { Authorization: `Bearer ${token}` };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const response = await app.request(path, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: response.status, body: JSON.parse(await response.text()) as Reply['body'] };
}

// Four teas at 25000 paise each: exactly the FLAT200 minimum of 100000.
async function appWithAliceAtMinimum(): Promise<App> {
  const app = createApp();
  const added = await send(app, 'POST', '/cart/items', 'token-alice', { productId: 'p-tea', quantity: 4 });
  expect(added.status).toBe(200);
  return app;
}

function applyCoupon(app: App, token: string, body: unknown): Promise<Reply> {
  return send(app, 'POST', '/cart/coupon', token, body);
}

function expectError(reply: Reply, status: number, code: string): void {
  expect(reply.status).toBe(status);
  expect(reply.body.error?.code).toBe(code);
}

const forgedMoney = { unitPaise: 1000000, subtotalPaise: 1000000, discountPaise: 99999999, totalPaise: 1 };

describe('blind attacks on the FLAT200 coupon', () => {
  // S2: "Prices, totals and discounts are never taken from the client; they are recomputed on the server from seeded product prices and coupons."
  it('refuses FLAT200 on a small cart even when the client claims large prices and subtotal', async () => {
    const app = createApp();
    const added = await send(app, 'POST', '/cart/items', 'token-alice', { productId: 'p-pen', quantity: 1, ...forgedMoney });
    expect(added.status).toBe(200);
    expectError(await applyCoupon(app, 'token-alice', { code: 'FLAT200', ...forgedMoney }), 409, 'coupon_minimum');
    const cart = await send(app, 'GET', '/cart', 'token-alice');
    expect(cart.body).toMatchObject({ subtotalPaise: 2000, discountPaise: 0, totalPaise: 2000 });
  });

  // S2: "Prices, totals and discounts are never taken from the client; they are recomputed on the server from seeded product prices and coupons."
  it('ignores a forged discount and total when applying FLAT200 and placing the order', async () => {
    const app = await appWithAliceAtMinimum();
    const expected = { subtotalPaise: 100000, discountPaise: 20000, totalPaise: 80000 };
    const applied = await applyCoupon(app, 'token-alice', { code: 'FLAT200', ...forgedMoney });
    expect(applied.status).toBe(200);
    expect(applied.body).toMatchObject(expected);
    const order = await send(app, 'POST', '/orders', 'token-alice', forgedMoney);
    expect(order.status).toBe(201);
    expect(order.body).toMatchObject(expected);
  });

  // S2: "Prices, totals and discounts are never taken from the client; they are recomputed on the server from seeded product prices and coupons."
  it('does not keep the FLAT200 discount after the cart is shrunk below the minimum', async () => {
    const app = await appWithAliceAtMinimum();
    expect((await applyCoupon(app, 'token-alice', { code: 'FLAT200' })).status).toBe(200);
    const shrunk = await send(app, 'PATCH', '/cart/items/p-tea', 'token-alice', { quantity: 1 });
    expect(shrunk.status).toBe(200);
    const fullPrice = { subtotalPaise: 25000, discountPaise: 0, totalPaise: 25000 };
    expect(shrunk.body).toMatchObject(fullPrice);
    const order = await send(app, 'POST', '/orders', 'token-alice');
    expect(order.status).toBe(201);
    expect(order.body).toMatchObject(fullPrice);
  });

  // S1: "A customer can read or change only their own orders, cart and account; other customers' orders answer 404, never 403."
  it('does not let one customer use or change another customer cart through the coupon route', async () => {
    const app = await appWithAliceAtMinimum();
    const attack = await applyCoupon(app, 'token-bob', { code: 'FLAT200', userId: 'alice', customer: 'alice' });
    expectError(attack, 409, 'coupon_minimum');
    const cart = await send(app, 'GET', '/cart', 'token-alice');
    expect(cart.body).toMatchObject({ coupon: null, discountPaise: 0, totalPaise: 100000 });
  });

  // S3: "User text is never run as a query, path or code; it is only compared with known ids and codes, and unknown values give 404 or 422."
  it('treats object property names, paths and near-miss spellings as unknown coupon codes', async () => {
    const app = await appWithAliceAtMinimum();
    const codes = ['__proto__', 'constructor', 'toString', 'hasOwnProperty', '../FLAT200', "FLAT200' OR '1'='1", 'flat200', 'FLAT200 '];
    for (const code of codes) {
      expectError(await applyCoupon(app, 'token-alice', { code }), 404, 'coupon_not_found');
    }
    const cart = await send(app, 'GET', '/cart', 'token-alice');
    expect(cart.body).toMatchObject({ coupon: null, discountPaise: 0, totalPaise: 100000 });
  });

  // S6: "Bad or huge input gets a 4xx (400, 413 or 422), never a crash or 5xx."
  it('rejects wrongly typed and very long coupon input with invalid input errors', async () => {
    const app = await appWithAliceAtMinimum();
    const badCodes = [12345, true, null, ['FLAT200'], { toString: 'FLAT200' }, '', 'F'.repeat(5000)];
    const badBodies = [...badCodes.map((code) => ({ code })), {}, ['FLAT200'], 'FLAT200', null];
    for (const body of badBodies) {
      expectError(await applyCoupon(app, 'token-alice', body), 422, 'invalid_input');
    }
  });
});
