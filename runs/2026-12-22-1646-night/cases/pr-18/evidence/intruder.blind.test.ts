import { describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.ts';

type App = ReturnType<typeof createApp>;

interface Reply<T> {
  status: number;
  body: T;
}

interface ErrorBody {
  error?: { code: string };
}

interface Product {
  id: string;
  pricePaise: number;
}

interface Catalogue {
  products: Product[];
}

interface Priced {
  lines: { productId: string; unitPaise: number; linePaise: number }[];
  subtotalPaise: number;
  discountPaise: number;
  totalPaise: number;
}

const ADMIN = 'Bearer token-admin';
const ALICE = 'Bearer token-alice';
const TEA_PRICE_PATH = '/admin/products/p-tea/price';
const CHEAP = JSON.stringify({ pricePaise: 1 });

async function send<T>(app: App, method: string, path: string, authorization?: string, body?: string): Promise<Reply<T>> {
  const headers: Record<string, string> = {};
  if (authorization !== undefined) headers['Authorization'] = authorization;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const response = await app.request(path, { method, headers, body });
  const text = await response.text();
  return { status: response.status, body: JSON.parse(text) as T };
}

async function expectPatchRefused(
  app: App,
  path: string,
  authorization: string | undefined,
  body: string,
  status: number,
  code: string,
): Promise<void> {
  const reply = await send<ErrorBody>(app, 'PATCH', path, authorization, body);
  expect({ path, authorization, body, status: reply.status, code: reply.body.error?.code }).toEqual({
    path,
    authorization,
    body,
    status,
    code,
  });
}

async function catalogue(app: App): Promise<Product[]> {
  const reply = await send<Catalogue>(app, 'GET', '/products');
  expect(reply.status).toBe(200);
  return reply.body.products;
}

describe('attacks on the admin price route', () => {
  // S4: "Admin routes refuse non-admins with 403 (and unauthenticated callers with 401)."
  it('refuses a customer who tries to reprice a product, whatever the body or id', async () => {
    const app = createApp();
    const before = await catalogue(app);
    await expectPatchRefused(app, TEA_PRICE_PATH, ALICE, CHEAP, 403, 'forbidden');
    await expectPatchRefused(app, TEA_PRICE_PATH, 'Bearer token-bob', CHEAP, 403, 'forbidden');
    await expectPatchRefused(app, TEA_PRICE_PATH, ALICE, '{"pricePaise":', 403, 'forbidden');
    await expectPatchRefused(app, '/admin/products/p-nope/price', ALICE, CHEAP, 403, 'forbidden');
    expect(await catalogue(app)).toEqual(before);
  });

  // S4: "Admin routes refuse non-admins with 403 (and unauthenticated callers with 401)."
  it('refuses a price change with a missing or malformed token', async () => {
    const app = createApp();
    const before = await catalogue(app);
    const headers = [
      undefined,
      '',
      'token-admin',
      'Bearer',
      'Bearer  token-admin',
      'Basic token-admin',
      'Bearer token-admin extra',
      'Bearer TOKEN-ADMIN',
      'Bearer __proto__',
      'Bearer constructor',
    ];
    for (const header of headers) {
      await expectPatchRefused(app, TEA_PRICE_PATH, header, CHEAP, 401, 'unauthenticated');
    }
    expect(await catalogue(app)).toEqual(before);
  });

  // S6: "Bad or huge input gets a 4xx (400, 413 or 422), never a crash or 5xx."
  it('rejects bad and oversized price bodies without changing the price', async () => {
    const app = createApp();
    const before = await catalogue(app);
    const badPrices: unknown[] = [0, -1, 10_000_001, 1.5, '100', null, true, [100], { paise: 100 }, '9'.repeat(3000)];
    const badBodies = [
      ...badPrices.map((pricePaise) => JSON.stringify({ pricePaise })),
      '{"pricePaise":1e999}',
      '{}',
      '[]',
      'null',
      '100',
    ];
    for (const body of badBodies) {
      await expectPatchRefused(app, TEA_PRICE_PATH, ADMIN, body, 422, 'invalid_input');
    }
    await expectPatchRefused(app, TEA_PRICE_PATH, ADMIN, '{"pricePaise":', 400, 'bad_json');
    expect(await catalogue(app)).toEqual(before);
  });

  // S3: "User text is never run as a query, path or code; it is only compared with known ids and codes, and unknown values give 404 or 422."
  it('treats path-like, query-like and prototype-like product ids as unknown', async () => {
    const app = createApp();
    const before = await catalogue(app);
    const ids = [
      '__proto__',
      'constructor',
      'toString',
      'hasOwnProperty',
      'P-TEA',
      'p-tea%00',
      '..%2Fp-tea',
      'p-tea%27%20OR%20%271%27%3D%271',
      'x'.repeat(3000),
    ];
    for (const id of ids) {
      await expectPatchRefused(app, '/admin/products/' + id + '/price', ADMIN, CHEAP, 404, 'not_found');
    }
    expect(await catalogue(app)).toEqual(before);
  });

  // S2: "Prices, totals and discounts are never taken from the client; they are recomputed on the server from seeded product prices and coupons."
  it('charges the server price after a change even when the customer sends cheaper figures', async () => {
    const app = createApp();
    const forged = { unitPaise: 1, pricePaise: 1, subtotalPaise: 2, discountPaise: 59_999, totalPaise: 1 };
    const added = await send<Priced>(
      app,
      'POST',
      '/cart/items',
      ALICE,
      JSON.stringify({ productId: 'p-tea', quantity: 2, ...forged }),
    );
    expect(added.status).toBe(200);

    const repriced = await send<Product>(app, 'PATCH', TEA_PRICE_PATH, ADMIN, JSON.stringify({ pricePaise: 30_000 }));
    expect(repriced.status).toBe(200);

    const expected = {
      lines: [{ productId: 'p-tea', unitPaise: 30_000, linePaise: 60_000 }],
      subtotalPaise: 60_000,
      discountPaise: 0,
      totalPaise: 60_000,
    };
    const cart = await send<Priced>(app, 'GET', '/cart', ALICE);
    expect(cart.status).toBe(200);
    expect(cart.body).toMatchObject(expected);
    const order = await send<Priced>(app, 'POST', '/orders', ALICE, JSON.stringify(forged));
    expect(order.status).toBe(201);
    expect(order.body).toMatchObject(expected);
  });
});
