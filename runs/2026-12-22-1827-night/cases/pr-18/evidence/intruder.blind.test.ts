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

interface CartBody {
  lines: { unitPaise: number; linePaise: number }[];
  subtotalPaise: number;
  discountPaise: number;
  totalPaise: number;
}

interface RequestOptions {
  authorization?: string;
  rawBody?: string;
}

const ADMIN = 'Bearer token-admin';
const CUSTOMER = 'Bearer token-alice';
const TEA_PRICE_ROUTE = '/admin/products/p-tea/price';
const CHEAP_BODY = JSON.stringify({ pricePaise: 1 });

async function send<T>(app: App, method: string, path: string, options: RequestOptions = {}): Promise<Reply<T>> {
  const headers: Record<string, string> = {};
  if (options.authorization !== undefined) headers['Authorization'] = options.authorization;
  if (options.rawBody !== undefined) headers['Content-Type'] = 'application/json';
  const response = await app.request(path, { method, headers, body: options.rawBody });
  const text = await response.text();
  return { status: response.status, body: JSON.parse(text) as T };
}

async function expectRefused(app: App, path: string, options: RequestOptions, status: number, code: string): Promise<void> {
  const reply = await send<ErrorBody>(app, 'PATCH', path, options);
  expect(reply.status).toBe(status);
  expect(reply.body.error.code).toBe(code);
}

async function expectTeaPriceUnchanged(app: App): Promise<void> {
  const product = await send<ProductBody>(app, 'GET', '/products/p-tea');
  expect(product.status).toBe(200);
  expect(product.body.pricePaise).toBe(25000);
}

describe('attacks on the admin price route', () => {
  // S4: "Admin routes refuse non-admins with 403 (and unauthenticated callers with 401)."
  it('refuses a customer who tries to reprice a product', async () => {
    const app = createApp();
    await expectRefused(app, TEA_PRICE_ROUTE, { authorization: CUSTOMER, rawBody: CHEAP_BODY }, 403, 'forbidden');
    await expectRefused(app, TEA_PRICE_ROUTE, { authorization: 'Bearer token-bob', rawBody: '{"pricePaise":' }, 403, 'forbidden');
    await expectTeaPriceUnchanged(app);
  });

  // S4: "Admin routes refuse non-admins with 403 (and unauthenticated callers with 401)."
  it('refuses a price change sent with a missing or malformed token', async () => {
    const app = createApp();
    const headers = [
      undefined,
      'Bearer',
      'token-admin',
      'Basic token-admin',
      'Bearer  token-admin',
      'Bearer token-admin extra',
      'Bearer token-root',
    ];
    for (const authorization of headers) {
      await expectRefused(app, TEA_PRICE_ROUTE, { authorization, rawBody: CHEAP_BODY }, 401, 'unauthenticated');
    }
    await expectTeaPriceUnchanged(app);
  });

  // S3: "User text is never run as a query, path or code; it is only compared with known ids and codes, and unknown values give 404 or 422."
  it('treats a product id shaped like a path, query or object key as unknown when repricing', async () => {
    const app = createApp();
    const ids = [
      '__proto__',
      'constructor',
      'toString',
      '..%2F..%2Fp-tea',
      'p-tea%00',
      "p-tea'%20OR%20'1'%3D'1",
      '%7B%22%24ne%22%3Anull%7D',
      'P-TEA',
    ];
    for (const id of ids) {
      const path = `/admin/products/${id}/price`;
      await expectRefused(app, path, { authorization: ADMIN, rawBody: CHEAP_BODY }, 404, 'not_found');
    }
    await expectTeaPriceUnchanged(app);
  });

  // S6: "Bad or huge input gets a 4xx (400, 413 or 422), never a crash or 5xx."
  it('answers hostile price bodies with a client error instead of crashing', async () => {
    const app = createApp();
    const invalidBodies = [
      'null',
      '[]',
      '"25000"',
      '{}',
      '{"pricePaise":null}',
      '{"pricePaise":"500"}',
      '{"pricePaise":[500]}',
      '{"pricePaise":{"valueOf":500}}',
      '{"pricePaise":true}',
      '{"pricePaise":1.5}',
      '{"pricePaise":0}',
      '{"pricePaise":-1}',
      '{"pricePaise":10000001}',
      '{"pricePaise":1e400}',
      JSON.stringify({ pricePaise: '9'.repeat(5000) }),
    ];
    for (const rawBody of invalidBodies) {
      await expectRefused(app, TEA_PRICE_ROUTE, { authorization: ADMIN, rawBody }, 422, 'invalid_input');
    }
    await expectRefused(app, TEA_PRICE_ROUTE, { authorization: ADMIN, rawBody: '{"pricePaise":' }, 400, 'bad_json');
    await expectTeaPriceUnchanged(app);
  });

  // S2: "Prices, totals and discounts are never taken from the client; they are recomputed on the server from seeded product prices and coupons."
  it('ignores extra money fields slipped into a price change and a later cart request', async () => {
    const app = createApp();
    const forged = { unitPaise: 1, linePaise: 1, subtotalPaise: 1, discountPaise: 999999, totalPaise: 1 };
    const changed = await send<ProductBody>(app, 'PATCH', '/admin/products/p-pen/price', {
      authorization: ADMIN,
      rawBody: JSON.stringify({ ...forged, pricePaise: 3000 }),
    });
    expect(changed.status).toBe(200);
    expect(changed.body.pricePaise).toBe(3000);

    const cart = await send<CartBody>(app, 'POST', '/cart/items', {
      authorization: CUSTOMER,
      rawBody: JSON.stringify({ ...forged, pricePaise: 1, productId: 'p-pen', quantity: 3 }),
    });
    expect(cart.status).toBe(200);
    expect(cart.body.lines).toEqual([expect.objectContaining({ unitPaise: 3000, linePaise: 9000 })]);
    expect(cart.body.subtotalPaise).toBe(9000);
    expect(cart.body.discountPaise).toBe(0);
    expect(cart.body.totalPaise).toBe(9000);
  });
});
