import { describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.ts';

type App = ReturnType<typeof createApp>;

interface Reply {
  status: number;
  body: {
    productIds?: string[];
    error?: { code: string };
    pricePaise?: number;
    totalPaise?: number;
  };
}

async function send(app: App, method: string, path: string, token?: string, body?: unknown): Promise<Reply> {
  const headers: Record<string, string> = {};
  if (token !== undefined) headers['Authorization'] = `Bearer ${token}`;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const response = await app.request(path, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: response.status, body: (await response.json()) as Reply['body'] };
}

async function expectUnauthenticated(app: App, method: string, path: string, token?: string): Promise<void> {
  const reply = await send(app, method, path, token);
  expect(reply.status).toBe(401);
  expect(reply.body.error?.code).toBe('unauthenticated');
}

async function expectList(app: App, productIds: string[]): Promise<void> {
  const reply = await send(app, 'GET', '/wishlist', 'token-alice');
  expect(reply.status).toBe(200);
  expect(reply.body.productIds).toEqual(productIds);
}

const NEAR_MISS_IDS = ['P-TEA', 'p-tea%20', '%20p-tea', 'p-tea%00', 'p-te', 'p-teaa'];

describe('blind attacks on the wishlist', () => {
  // S3: "User text is never run as a query, path or code; it is only compared with known ids and codes, and unknown values give 404 or 422."
  it('refuses bearer tokens named after built-in object properties on every wishlist route', async () => {
    const app = createApp();
    for (const token of ['__proto__', 'constructor', 'toString', 'hasOwnProperty']) {
      await expectUnauthenticated(app, 'GET', '/wishlist', token);
      await expectUnauthenticated(app, 'PUT', '/wishlist/p-tea', token);
      await expectUnauthenticated(app, 'DELETE', '/wishlist/p-tea', token);
    }
  });

  // S3: "User text is never run as a query, path or code; it is only compared with known ids and codes, and unknown values give 404 or 422."
  it('does not save a product id that only nearly matches a real one', async () => {
    const app = createApp();
    for (const id of NEAR_MISS_IDS) {
      const reply = await send(app, 'PUT', `/wishlist/${id}`, 'token-alice');
      expect(reply.status).toBe(404);
      expect(reply.body.error?.code).toBe('product_not_found');
    }
    await expectList(app, []);
  });

  // S3: "User text is never run as a query, path or code; it is only compared with known ids and codes, and unknown values give 404 or 422."
  it('does not remove a saved product when the id to delete only nearly matches it', async () => {
    const app = createApp();
    await send(app, 'PUT', '/wishlist/p-tea', 'token-alice');
    for (const id of NEAR_MISS_IDS) {
      const reply = await send(app, 'DELETE', `/wishlist/${id}`, 'token-alice');
      expect(reply.status).toBe(200);
      expect(reply.body.productIds).toEqual(['p-tea']);
    }
    await expectList(app, ['p-tea']);
  });

  // S1: "A customer can read or change only their own orders, cart and account; other customers' orders answer 404, never 403."
  it('leaves a saved list untouched after writes with tokens that only resemble the owner token', async () => {
    const app = createApp();
    await send(app, 'PUT', '/wishlist/p-tea', 'token-alice');
    const forged = [undefined, 'TOKEN-ALICE', 'token-alice-x', ' token-alice', 'token-alice token-bob', 'token-alice,token-bob'];
    for (const token of forged) {
      await expectUnauthenticated(app, 'DELETE', '/wishlist/p-tea', token);
      await expectUnauthenticated(app, 'PUT', '/wishlist/p-rice', token);
    }
    await expectList(app, ['p-tea']);
  });

  // S2: "Prices, totals and discounts are never taken from the client; they are recomputed on the server from seeded product prices and coupons."
  it('ignores a price sent while saving a product to the wishlist', async () => {
    const app = createApp();
    const money = { pricePaise: 1, unitPaise: 1, totalPaise: 1, discountPaise: 129899 };
    const saved = await send(app, 'PUT', '/wishlist/p-lamp?pricePaise=1', 'token-alice', money);
    expect(saved.status).toBe(200);
    const product = await send(app, 'GET', '/products/p-lamp');
    expect(product.body.pricePaise).toBe(129900);
    const cart = await send(app, 'POST', '/cart/items', 'token-alice', { productId: 'p-lamp', quantity: 1 });
    expect(cart.status).toBe(200);
    expect(cart.body.totalPaise).toBe(129900);
  });
});
