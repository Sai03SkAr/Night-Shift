import { describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.ts';

type App = ReturnType<typeof createApp>;

interface Reply {
  status: number;
  body: {
    error?: { code: string };
    status?: string;
    coupon?: string | null;
    subtotalPaise?: number;
    discountPaise?: number;
    totalPaise?: number;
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
  return { status: response.status, body: (await response.json()) as Reply['body'] };
}

async function appWithAliceCart(productId: string, quantity: number): Promise<App> {
  const app = createApp();
  const added = await send(app, 'POST', '/cart/items', 'token-alice', { productId, quantity });
  expect(added.status).toBe(200);
  return app;
}

function applyFlat(app: App, extra: Record<string, string> = {}): Promise<Reply> {
  return send(app, 'POST', '/cart/coupon', 'token-alice', { code: 'FLAT200', ...extra });
}

function expectError(reply: Reply, status: number, code: string): void {
  expect(reply.status).toBe(status);
  expect(reply.body.error?.code).toBe(code);
}

const fullPriceLamp = { coupon: null, subtotalPaise: 129900, discountPaise: 0, totalPaise: 129900 };

describe('blind attacks on the FLAT200 change', () => {
  // S2: "Prices, totals and discounts are never taken from the client; they are recomputed on the server from seeded product prices and coupons."
  it('does not let the order body smuggle in FLAT200 that was never applied to the cart', async () => {
    const app = await appWithAliceCart('p-lamp', 1);
    const order = await send(app, 'POST', '/orders', 'token-alice', {
      code: 'FLAT200',
      coupon: 'FLAT200',
      discountPaise: 20000,
      totalPaise: 109900,
    });
    expect(order.status).toBe(201);
    expect(order.body).toMatchObject({ subtotalPaise: 129900, discountPaise: 0, totalPaise: 129900 });
  });

  // S2: "Prices, totals and discounts are never taken from the client; they are recomputed on the server from seeded product prices and coupons."
  it('does not count a quantity refused for lack of stock towards the FLAT200 minimum', async () => {
    const app = await appWithAliceCart('p-tea', 3);
    const added = await send(app, 'POST', '/cart/items', 'token-alice', { productId: 'p-tea', quantity: 38 });
    expectError(added, 409, 'out_of_stock');
    const patched = await send(app, 'PATCH', '/cart/items/p-tea', 'token-alice', { quantity: 41 });
    expectError(patched, 409, 'out_of_stock');
    expectError(await applyFlat(app), 409, 'coupon_minimum');
    const cart = await send(app, 'GET', '/cart', 'token-alice');
    expect(cart.body).toMatchObject({ coupon: null, subtotalPaise: 75000, discountPaise: 0, totalPaise: 75000 });
  });

  // S1: "A customer can read or change only their own orders, cart and account; other customers' orders answer 404, never 403."
  it('hides a discounted FLAT200 order from another customer who tries to read or refund it', async () => {
    const app = await appWithAliceCart('p-lamp', 1);
    expect((await applyFlat(app)).status).toBe(200);
    expect((await send(app, 'POST', '/orders', 'token-alice')).status).toBe(201);
    expectError(await send(app, 'GET', '/orders/o-1', 'token-bob'), 404, 'not_found');
    expectError(await send(app, 'POST', '/orders/o-1/refund', 'token-bob'), 404, 'not_found');
    const own = await send(app, 'GET', '/orders/o-1', 'token-alice');
    expect(own.body).toMatchObject({ status: 'placed', discountPaise: 20000, totalPaise: 109900 });
  });

  // S6: "Bad or huge input gets a 4xx (400, 413 or 422), never a crash or 5xx."
  it('refuses an oversized FLAT200 request without applying the coupon', async () => {
    const app = await appWithAliceCart('p-lamp', 1);
    expectError(await applyFlat(app, { padding: 'x'.repeat(10_000) }), 413, 'payload_too_large');
    const cart = await send(app, 'GET', '/cart', 'token-alice');
    expect(cart.body).toMatchObject(fullPriceLamp);
  });

  // S6: "Bad or huge input gets a 4xx (400, 413 or 422), never a crash or 5xx."
  it('rejects impossible quantities on a FLAT200 cart and keeps its totals', async () => {
    const app = await appWithAliceCart('p-lamp', 1);
    expect((await applyFlat(app)).status).toBe(200);
    for (const quantity of [-1, 0.5, '0', null, 1e308]) {
      const patched = await send(app, 'PATCH', '/cart/items/p-lamp', 'token-alice', { quantity });
      expectError(patched, 422, 'invalid_input');
    }
    const cart = await send(app, 'GET', '/cart', 'token-alice');
    expect(cart.body).toMatchObject({ coupon: 'FLAT200', subtotalPaise: 129900, discountPaise: 20000, totalPaise: 109900 });
  });
});
