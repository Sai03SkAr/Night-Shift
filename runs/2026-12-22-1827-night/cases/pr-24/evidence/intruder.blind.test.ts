import { describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.ts';

type App = ReturnType<typeof createApp>;

interface Reply {
  status: number;
  body: {
    productIds?: string[];
    error?: { code: string };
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
  const text = await response.text();
  return { status: response.status, body: JSON.parse(text) as Reply['body'] };
}

async function expectList(reply: Promise<Reply>, productIds: string[]): Promise<void> {
  const { status, body } = await reply;
  expect(status).toBe(200);
  expect(body.productIds).toEqual(productIds);
}

async function expectError(reply: Promise<Reply>, status: number, code: string): Promise<void> {
  const actual = await reply;
  expect(actual.status).toBe(status);
  expect(actual.body.error?.code).toBe(code);
}

describe('wishlist attacks', () => {
  // S1: "A customer can read or change only their own orders, cart and account"
  it('keeps one customer from reading or removing the wishlist of another', async () => {
    const app = createApp();
    await expectList(send(app, 'PUT', '/wishlist/p-tea', 'token-alice'), ['p-tea']);
    await expectList(send(app, 'GET', '/wishlist', 'token-bob'), []);
    await expectList(send(app, 'DELETE', '/wishlist/p-tea', 'token-bob'), []);
    await expectList(send(app, 'GET', '/wishlist', 'token-alice'), ['p-tea']);
  });

  // S1: "A customer can read or change only their own orders, cart and account"
  it('ignores a user id that the client puts in the query or body', async () => {
    const app = createApp();
    await expectList(send(app, 'PUT', '/wishlist/p-tea', 'token-alice'), ['p-tea']);
    const spoof = { userId: 'alice', customer: 'alice', productIds: ['p-lamp'] };
    await expectList(send(app, 'PUT', '/wishlist/p-pen?userId=alice', 'token-bob', spoof), ['p-pen']);
    await expectList(send(app, 'GET', '/wishlist?userId=alice', 'token-bob'), ['p-pen']);
    await expectList(send(app, 'DELETE', '/wishlist/p-tea?userId=alice', 'token-bob', spoof), ['p-pen']);
    await expectList(send(app, 'GET', '/wishlist', 'token-alice'), ['p-tea']);
  });

  // S1: "A customer can read or change only their own orders, cart and account"
  it('refuses missing, unknown and malformed tokens on every wishlist route', async () => {
    const app = createApp();
    await expectList(send(app, 'PUT', '/wishlist/p-tea', 'token-alice'), ['p-tea']);
    const badTokens = [undefined, 'token-mallory', ' token-alice', 'token-alice extra', 'constructor', '__proto__'];
    for (const token of badTokens) {
      await expectError(send(app, 'GET', '/wishlist', token), 401, 'unauthenticated');
      await expectError(send(app, 'PUT', '/wishlist/p-pen', token), 401, 'unauthenticated');
      await expectError(send(app, 'DELETE', '/wishlist/p-tea', token), 401, 'unauthenticated');
    }
    await expectList(send(app, 'GET', '/wishlist', 'token-alice'), ['p-tea']);
  });

  // S3: "User text is never run as a query, path or code; it is only compared with known ids and codes, and unknown values give 404 or 422."
  it('rejects product ids that look like object keys, paths or queries', async () => {
    const app = createApp();
    const hostileIds = [
      '__proto__',
      'constructor',
      'toString',
      'hasOwnProperty',
      '..%2F..%2Fetc%2Fpasswd',
      'p-tea%2F..%2Fp-rice',
      'p-tea%27%20OR%20%271%27%3D%271',
      '%24%7Bprocess.env%7D',
      'p-tea%00',
      'P-TEA',
    ];
    for (const id of hostileIds) {
      await expectError(send(app, 'PUT', `/wishlist/${id}`, 'token-alice'), 404, 'product_not_found');
    }
    await expectList(send(app, 'GET', '/wishlist', 'token-alice'), []);
  });

  // S6: "Bad or huge input gets a 4xx (400, 413 or 422), never a crash or 5xx."
  it('answers a huge or badly encoded product id with a client error', async () => {
    const app = createApp();
    const badIds = ['p'.repeat(4000), '%E0%A4%A', '%FF%FE', '%ZZ'];
    for (const id of badIds) {
      await expectError(send(app, 'PUT', `/wishlist/${id}`, 'token-alice'), 404, 'product_not_found');
    }
    await expectList(send(app, 'GET', '/wishlist', 'token-alice'), []);
  });
});
