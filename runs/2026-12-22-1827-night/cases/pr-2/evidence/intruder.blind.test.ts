import { describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.ts';

interface ProductsBody {
  products?: { id: string; pricePaise: number }[];
  error?: { code: string };
}

async function getProducts(query: string): Promise<{ status: number; body: ProductsBody }> {
  const response = await createApp().request(`/products?${query}`);
  return { status: response.status, body: (await response.json()) as ProductsBody };
}

async function expectNoMatch(encodedCategory: string): Promise<void> {
  const reply = await getProducts(`category=${encodedCategory}`);
  expect(reply.status).toBe(200);
  expect(reply.body.products).toEqual([]);
}

async function expectNoMatchForEach(categories: string[]): Promise<void> {
  for (const category of categories) {
    await expectNoMatch(encodeURIComponent(category));
  }
}

describe('attacks on the category filter of GET /products', () => {
  // PROMISE.md fixes the answer for an unknown category: 200 with an empty list.
  // S3: "User text is never run as a query, path or code; it is only compared with known ids and codes, and unknown values give 404 or 422."
  it('does not treat a category as a query or pattern', async () => {
    await expectNoMatchForEach(["home' OR '1'='1", '.*', '*', 'ho%', 'home|grocery', 'home,grocery', '{"$ne":null}']);
  });

  // S3: "User text is never run as a query, path or code; it is only compared with known ids and codes, and unknown values give 404 or 422."
  it('does not treat a category as a path or an object property', async () => {
    await expectNoMatchForEach(['../home', 'home/../grocery', '/admin/reports/sales', '__proto__', 'constructor', 'toString']);
  });

  // S2: "Prices, totals and discounts are never taken from the client; they are recomputed on the server from seeded product prices and coupons."
  it('keeps seeded prices when the filter request also sends prices', async () => {
    const reply = await getProducts('category=home&pricePaise=1&discountPaise=999999');
    expect(reply.status).toBe(200);
    expect(reply.body.products?.map(({ id, pricePaise }) => ({ id, pricePaise }))).toEqual([
      { id: 'p-soap', pricePaise: 4500 },
      { id: 'p-lamp', pricePaise: 129900 },
    ]);
  });

  // S6: "Bad or huge input gets a 4xx (400, 413 or 422), never a crash or 5xx."
  it('refuses an empty category with invalid input', async () => {
    const reply = await getProducts('category=');
    expect(reply.status).toBe(422);
    expect(reply.body.error?.code).toBe('invalid_input');
  });

  // A huge category is still just one that no product has.
  // S6: "Bad or huge input gets a 4xx (400, 413 or 422), never a crash or 5xx."
  it('survives a category of several thousand characters', async () => {
    await expectNoMatch('a'.repeat(5000));
  });

  // S6: "Bad or huge input gets a 4xx (400, 413 or 422), never a crash or 5xx."
  it('survives broken percent encoding and control bytes in a category', async () => {
    for (const encoded of ['%', '%zz', '%E0%A4%A', '%FF', 'home%00']) {
      await expectNoMatch(encoded);
    }
  });
});
