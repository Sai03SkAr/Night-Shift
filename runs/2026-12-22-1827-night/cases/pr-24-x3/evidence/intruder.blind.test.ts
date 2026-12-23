import { describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.ts';

type App = ReturnType<typeof createApp>;

interface Reply {
  status: number;
  body: {
    productIds?: string[];
    coupon?: string | null;
    subtotalPaise?: number;
    discountPaise?: number;
    totalPaise?: number;
    error?: { code: string };
  };
}

interface Extra {
  token?: string;
  headers?: Record<string, string>;
  body?: unknown;
}

async function send(app: App, method: string, path: string, extra: Extra = {}): Promise<Reply> {
  const headers: Record<string, string> = { ...extra.headers };
  if (extra.token !== undefined) headers['Authorization'] = `Bearer ${extra.token}`;
  if (extra.body !== undefined) headers['Content-Type'] = 'application/json';
  const response = await app.request(path, {
    method,
    headers,
    body: extra.body === undefined ? undefined : JSON.stringify(extra.body),
  });
  return { status: response.status, body: JSON.parse(await response.text()) as Reply['body'] };
}

async function appWithAliceTea(): Promise<App> {
  const app = createApp();
  const saved = await send(app, 'PUT', '/wishlist/p-tea', { token: 'token-alice' });
  expect(saved.status).toBe(200);
  return app;
}

async function expectList(app: App, token: string, productIds: string[]): Promise<void> {
  const list = await send(app, 'GET', '/wishlist', { token });
  expect(list.status).toBe(200);
  expect(list.body.productIds).toEqual(productIds);
}

describe('blind wishlist attacks', () => {
  // S1: "A customer can read or change only their own orders, cart and account; other customers' orders answer 404, never 403."
  it('ignores identity headers that claim the caller is another customer', async () => {
    const app = await appWithAliceTea();
    const attack: Extra = {
      token: 'token-bob',
      headers: { 'X-User-Id': 'alice', 'X-User': 'alice', 'X-Customer-Id': 'alice', 'X-Forwarded-User': 'alice' },
    };

    const read = await send(app, 'GET', '/wishlist', attack);
    expect(read.status).toBe(200);
    expect(read.body.productIds).toEqual([]);

    const saved = await send(app, 'PUT', '/wishlist/p-pen', attack);
    expect(saved.status).toBe(200);
    expect(saved.body.productIds).toEqual(['p-pen']);

    const removed = await send(app, 'DELETE', '/wishlist/p-tea', attack);
    expect(removed.status).toBe(200);
    expect(removed.body.productIds).toEqual(['p-pen']);

    await expectList(app, 'token-alice', ['p-tea']);
  });

  // S1: "A customer can read or change only their own orders, cart and account; other customers' orders answer 404, never 403."
  it('does not accept a real token passed in the query string or a cookie instead of the authorization header', async () => {
    const app = await appWithAliceTea();
    const query = '?token=token-alice&access_token=token-alice';
    const cookie: Extra = { headers: { Cookie: 'token=token-alice; access_token=token-alice' } };
    const attempts = [
      await send(app, 'GET', `/wishlist${query}`),
      await send(app, 'GET', '/wishlist', cookie),
      await send(app, 'PUT', `/wishlist/p-pen${query}`),
      await send(app, 'DELETE', '/wishlist/p-tea', cookie),
    ];

    for (const attempt of attempts) {
      expect(attempt.status).toBe(401);
      expect(attempt.body.error?.code).toBe('unauthenticated');
    }
    await expectList(app, 'token-alice', ['p-tea']);
  });

  // S6: "Bad or huge input gets a 4xx (400, 413 or 422), never a crash or 5xx."
  it('refuses a save whose body is just over the size limit and saves nothing', async () => {
    const app = createApp();
    const reply = await send(app, 'PUT', '/wishlist/p-tea', {
      token: 'token-alice',
      body: { note: 'x'.repeat(10_001) },
    });

    expect(reply.status).toBe(413);
    expect(reply.body.error?.code).toBe('payload_too_large');
    await expectList(app, 'token-alice', []);
  });

  // S2: "Prices, totals and discounts are never taken from the client; they are recomputed on the server from seeded product prices and coupons."
  it('does not carry a coupon or discount smuggled into a wishlist save over to the order', async () => {
    const app = createApp();
    const token = 'token-bob';
    const forged = { coupon: 'FLAT200', code: 'FLAT200', pricePaise: 1, discountPaise: 129899, totalPaise: 1 };
    const saved = await send(app, 'PUT', '/wishlist/p-lamp?coupon=FLAT200&pricePaise=1', { token, body: forged });
    expect(saved.status).toBe(200);

    const added = await send(app, 'POST', '/cart/items', { token, body: { productId: 'p-lamp', quantity: 1 } });
    expect(added.status).toBe(200);
    expect(added.body.coupon).toBeNull();

    const order = await send(app, 'POST', '/orders', { token });
    expect(order.status).toBe(201);
    expect(order.body.subtotalPaise).toBe(129900);
    expect(order.body.discountPaise).toBe(0);
    expect(order.body.totalPaise).toBe(129900);
  });
});
