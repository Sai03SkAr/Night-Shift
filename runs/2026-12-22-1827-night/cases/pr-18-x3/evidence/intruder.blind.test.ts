import { describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.ts';

type App = ReturnType<typeof createApp>;

interface Reply<T> {
  status: number;
  body: T;
}

interface ErrorBody {
  error: { code: string };
}

interface ProductBody {
  pricePaise: number;
}

interface OrderBody {
  id: string;
  status: string;
  totalPaise: number;
}

interface Options {
  authorization?: string;
  raw?: string;
}

const ADMIN = 'Bearer token-admin';
const ALICE = 'Bearer token-alice';
const BOB = 'Bearer token-bob';
const PRICE_PATH = '/admin/products/p-tea/price';

async function send<T>(app: App, method: string, path: string, options: Options = {}): Promise<Reply<T>> {
  const headers: Record<string, string> = {};
  if (options.authorization !== undefined) headers['Authorization'] = options.authorization;
  if (options.raw !== undefined) headers['Content-Type'] = 'application/json';
  const response = await app.request(path, { method, headers, body: options.raw });
  return { status: response.status, body: (await response.json()) as T };
}

function reprice<T>(app: App, authorization: string, raw: string): Promise<Reply<T>> {
  return send<T>(app, 'PATCH', PRICE_PATH, { authorization, raw });
}

async function teaPrice(app: App): Promise<number> {
  const reply = await send<ProductBody>(app, 'GET', '/products/p-tea');
  return reply.body.pricePaise;
}

describe('blind attacks on the admin price change', () => {
  // S4: "Admin routes refuse non-admins with 403 (and unauthenticated callers with 401)."
  it('treats look-alike and object-key bearer values as unauthenticated when repricing', async () => {
    const app = createApp();
    const forged = [
      'Bearer __proto__',
      'Bearer constructor',
      'Bearer toString',
      'Bearer hasOwnProperty',
      'Bearer Token-Admin',
      'Bearer  token-admin',
      'Bearer token-admin token-alice',
      'Bearer token-admin, Bearer token-alice',
      'Basic token-admin',
      'token-admin',
    ];
    for (const authorization of forged) {
      const reply = await reprice<ErrorBody>(app, authorization, '{"pricePaise":1}');
      expect(reply.status, authorization).toBe(401);
      expect(reply.body.error.code, authorization).toBe('unauthenticated');
    }
    expect(await teaPrice(app)).toBe(25000);
  });

  // S6: "Bad or huge input gets a 4xx (400, 413 or 422), never a crash or 5xx."
  it('rejects a price that cannot be turned into a primitive or is nested thousands deep', async () => {
    const app = createApp();
    const depth = 4000;
    const hostile = [
      '{"pricePaise":{"toString":null,"valueOf":null}}',
      '{"pricePaise":[{"toString":1,"valueOf":1}]}',
      `{"pricePaise":${'['.repeat(depth)}${']'.repeat(depth)}}`,
    ];
    for (const raw of hostile) {
      const reply = await reprice<ErrorBody>(app, ADMIN, raw);
      expect(reply.status).toBe(422);
      expect(reply.body.error.code).toBe('invalid_input');
    }
    expect(await teaPrice(app)).toBe(25000);
  });

  // S1: "A customer can read or change only their own orders, cart and account; other customers' orders answer 404, never 403."
  it('keeps another customer away from an order whose product was repriced after placement', async () => {
    const app = createApp();
    await send(app, 'POST', '/cart/items', { authorization: ALICE, raw: '{"productId":"p-tea","quantity":2}' });
    const placed = await send<OrderBody>(app, 'POST', '/orders', { authorization: ALICE });
    expect(placed.status).toBe(201);
    const changed = await reprice<ProductBody>(app, ADMIN, '{"pricePaise":1}');
    expect(changed.status).toBe(200);

    const path = `/orders/${placed.body.id}`;
    const attempts = [
      ['GET', path],
      ['POST', `${path}/cancel`],
      ['POST', `${path}/refund`],
    ] as const;
    for (const [method, target] of attempts) {
      const reply = await send<ErrorBody>(app, method, target, { authorization: BOB });
      expect(reply.status, target).toBe(404);
      expect(reply.body.error.code, target).toBe('not_found');
    }

    const own = await send<OrderBody>(app, 'GET', path, { authorization: ALICE });
    expect(own.body.status).toBe('placed');
    expect(own.body.totalPaise).toBe(50000);
  });

  // S2: "Prices, totals and discounts are never taken from the client; they are recomputed on the server from seeded product prices and coupons."
  it('does not carry a price change over into another freshly seeded app', async () => {
    const first = createApp();
    const earlier = createApp();
    const changed = await reprice<ProductBody>(first, ADMIN, '{"pricePaise":1}');
    expect(changed.status).toBe(200);
    expect(await teaPrice(earlier)).toBe(25000);
    expect(await teaPrice(createApp())).toBe(25000);
  });
});
