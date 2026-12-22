import { describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.ts';

type App = ReturnType<typeof createApp>;

interface ProductsBody {
  products?: { id: string; pricePaise: number }[];
  error?: { code: string };
}

interface Reply {
  status: number;
  body: ProductsBody;
}

async function getProducts(app: App, query: string): Promise<Reply> {
  const response = await app.request('/products?' + query);
  const text = await response.text();
  return { status: response.status, body: JSON.parse(text) as ProductsBody };
}

async function expectNoMatches(app: App, values: string[]): Promise<void> {
  for (const value of values) {
    const reply = await getProducts(app, 'category=' + encodeURIComponent(value));
    expect(reply.status).toBe(200);
    expect(reply.body.products).toEqual([]);
  }
}

// A 200 (unknown category) or a client-error refusal is safe; a 5xx is not.
async function expectNoServerError(app: App, query: string): Promise<void> {
  const reply = await getProducts(app, query);
  expect([200, 400, 413, 422]).toContain(reply.status);
}

describe('attacks on the product category filter', () => {
  // S3: "User text is never run as a query, path or code; it is only compared with known ids and codes, and unknown values give 404 or 422."
  it('does not treat built-in object property names as categories', async () => {
    await expectNoMatches(createApp(), ['__proto__', 'constructor', 'prototype', 'toString', 'hasOwnProperty']);
  });

  // S3: "User text is never run as a query, path or code; it is only compared with known ids and codes, and unknown values give 404 or 422."
  it('does not run the category as a pattern, query or path', async () => {
    await expectNoMatches(createApp(), ['.*', 'h.me', '^home', 'home|grocery', '*', "home' OR '1'='1", '../home', 'home,grocery']);
  });

  // S6: "Bad or huge input gets a 4xx (400, 413 or 422), never a crash or 5xx."
  it('survives broken pattern syntax and broken percent encoding in the category', async () => {
    const app = createApp();
    for (const value of ['%28', '%5B', '%5C', '%2A%2A', '%00', '%', '%ZZ', '%E0%A4%A', '%FF%FE']) {
      await expectNoServerError(app, 'category=' + value);
    }
  });

  // S6: "Bad or huge input gets a 4xx (400, 413 or 422), never a crash or 5xx."
  it('survives a huge or repeated category parameter', async () => {
    const app = createApp();
    await expectNoServerError(app, 'category=' + 'a'.repeat(5000));
    await expectNoServerError(app, 'category=home&'.repeat(300));
    await expectNoServerError(app, 'category=home&category=grocery');
  });

  // S6: "Bad or huge input gets a 4xx (400, 413 or 422), never a crash or 5xx."
  it('refuses an empty category as invalid input', async () => {
    const reply = await getProducts(createApp(), 'category=');
    expect(reply.status).toBe(422);
    expect(reply.body.error?.code).toBe('invalid_input');
  });

  // S2: "Prices, totals and discounts are never taken from the client; they are recomputed on the server from seeded product prices and coupons."
  it('ignores prices supplied by the client while filtering by category', async () => {
    const reply = await getProducts(createApp(), 'category=home&pricePaise=1&totalPaise=1&discountPaise=999999');
    expect(reply.status).toBe(200);
    expect(reply.body.products?.map((product) => [product.id, product.pricePaise])).toEqual([
      ['p-soap', 4500],
      ['p-lamp', 129900],
    ]);
  });
});
