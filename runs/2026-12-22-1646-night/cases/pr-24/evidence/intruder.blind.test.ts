import { describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.ts';

type App = ReturnType<typeof createApp>;

interface Body {
  productIds?: string[];
  error?: { code: string };
}

interface Reply {
  status: number;
  body: Body;
}

const ALICE = 'Bearer token-alice';
const BOB = 'Bearer token-bob';

async function send(app: App, method: string, path: string, authorization?: string, body?: unknown): Promise<Reply> {
  const headers: Record<string, string> = {};
  if (authorization !== undefined) headers['Authorization'] = authorization;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const response = await app.request(path, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  return { status: response.status, body: JSON.parse(text) as Body };
}

async function appWithAliceWish(): Promise<App> {
  const app = createApp();
  const saved = await send(app, 'PUT', '/wishlist/p-tea', ALICE);
  expect(saved.status).toBe(200);
  return app;
}

async function expectList(app: App, authorization: string, productIds: string[]): Promise<void> {
  const list = await send(app, 'GET', '/wishlist', authorization);
  expect(list.status).toBe(200);
  expect(list.body.productIds).toEqual(productIds);
}

describe('wishlist attacks', () => {
  // S1: "A customer can read or change only their own orders, cart and account; other customers' orders answer 404, never 403."
  it('does not show one customer the wishlist of another, even when asked by user id', async () => {
    const app = await appWithAliceWish();
    await expectList(app, BOB, []);
    const asked = await send(app, 'GET', '/wishlist?userId=alice', BOB);
    expect(asked.status).toBe(200);
    expect(asked.body.productIds).toEqual([]);
  });

  // S1: "A customer can read or change only their own orders, cart and account; other customers' orders answer 404, never 403."
  it('does not let one customer add to or remove from the wishlist of another', async () => {
    const app = await appWithAliceWish();
    const added = await send(app, 'PUT', '/wishlist/p-pen?userId=alice', BOB, { userId: 'alice' });
    expect(added.status).toBe(200);
    expect(added.body.productIds).toEqual(['p-pen']);
    const removed = await send(app, 'DELETE', '/wishlist/p-tea?userId=alice', BOB, { userId: 'alice' });
    expect(removed.status).toBe(200);
    expect(removed.body.productIds).toEqual(['p-pen']);
    await expectList(app, ALICE, ['p-tea']);
  });

  // S1: "A customer can read or change only their own orders, cart and account; other customers' orders answer 404, never 403."
  it('refuses wishlist reads and writes without a valid bearer token', async () => {
    const app = await appWithAliceWish();
    const credentials = [undefined, 'token-alice', 'Basic token-alice', 'Bearer token-mallory', 'Bearer __proto__'];
    const requests = [
      ['GET', '/wishlist'],
      ['PUT', '/wishlist/p-pen'],
      ['DELETE', '/wishlist/p-tea'],
    ] as const;
    for (const authorization of credentials) {
      for (const [method, path] of requests) {
        const reply = await send(app, method, path, authorization);
        expect(reply.status).toBe(401);
        expect(reply.body.error?.code).toBe('unauthenticated');
      }
    }
    await expectList(app, ALICE, ['p-tea']);
  });

  // S3: "User text is never run as a query, path or code; it is only compared with known ids and codes, and unknown values give 404 or 422."
  it('does not save a product id that looks like a path, a query or a built-in object key', async () => {
    const app = createApp();
    const ids = [
      '__proto__',
      'constructor',
      'toString',
      '..%2F..%2Fadmin',
      'p-tea%2F..%2Fp-pen',
      'p-tea%27%20OR%20%271%27%3D%271',
      'p-tea%00',
      'P-TEA',
      '%20p-tea',
    ];
    for (const id of ids) {
      const reply = await send(app, 'PUT', `/wishlist/${id}`, ALICE);
      expect(reply.status).toBe(404);
      expect(reply.body.error?.code).toBe('product_not_found');
    }
    await expectList(app, ALICE, []);
  });

  // S6: "Bad or huge input gets a 4xx (400, 413 or 422), never a crash or 5xx."
  it('answers a huge or badly encoded wishlist product id with a client error', async () => {
    const app = createApp();
    const ids = ['a'.repeat(5000), '%E0%A4%A', '%ZZ', '%FF'];
    const safeOutcomes = ['400 bad_json', '404 product_not_found', '413 payload_too_large', '422 invalid_input'];
    for (const id of ids) {
      const reply = await send(app, 'PUT', `/wishlist/${id}`, ALICE);
      expect(safeOutcomes).toContain(`${reply.status} ${reply.body.error?.code}`);
    }
    await expectList(app, ALICE, []);
  });
});
