import { describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.ts';

interface ProductsBody {
  products: { id: string; name: string; category: string; pricePaise: number; stock: number }[];
}

interface ErrorBody {
  error: { code: string };
}

async function getProducts(query: string): Promise<{ status: number; text: string }> {
  const response = await createApp().request('/products?' + query, { method: 'GET' });
  return { status: response.status, text: await response.text() };
}

async function expectNoMatch(category: string): Promise<void> {
  const reply = await getProducts('category=' + encodeURIComponent(category));
  expect(reply.status).toBe(200);
  expect((JSON.parse(reply.text) as ProductsBody).products).toEqual([]);
}

describe('attacks on the category filter of GET /products', () => {
  // S3: "User text is never run as a query, path or code; it is only compared with known ids and codes, and unknown values give 404 or 422."
  // PROMISE.md fixes the answer for an unknown category: 200 with an empty list.
  it('treats query, pattern and path syntax in the category as plain text', async () => {
    const payloads = ["home' OR '1'='1", '.*', 'home|grocery', '%', '*', '../products', 'home\u0000', '{"$ne":null}'];
    for (const payload of payloads) {
      await expectNoMatch(payload);
    }
  });

  // S3: "User text is never run as a query, path or code; it is only compared with known ids and codes, and unknown values give 404 or 422."
  it('does not resolve built-in object property names given as a category', async () => {
    for (const name of ['__proto__', 'constructor', 'toString', 'hasOwnProperty', 'valueOf']) {
      await expectNoMatch(name);
    }
  });

  // S6: "Bad or huge input gets a 4xx (400, 413 or 422), never a crash or 5xx."
  // A huge value is still a category no product has, so PROMISE.md requires 200 with an empty list.
  it('survives a category value several thousand characters long', async () => {
    await expectNoMatch('h'.repeat(5000));
  });

  // S6: "Bad or huge input gets a 4xx (400, 413 or 422), never a crash or 5xx."
  it('never answers 5xx to repeated, structured or badly encoded category parameters', async () => {
    const queries = [
      'category=home&category=grocery',
      'category=&category=home',
      'category[]=home',
      'category[toString]=home',
      'category=%E0%A4%A',
      'category=%',
    ];
    for (const query of queries) {
      const reply = await getProducts(query);
      expect(reply.status).toBeLessThan(500);
    }
  });

  // S6: "Bad or huge input gets a 4xx (400, 413 or 422), never a crash or 5xx."
  it('refuses an empty category value as invalid input', async () => {
    const reply = await getProducts('category=');
    expect(reply.status).toBe(422);
    expect((JSON.parse(reply.text) as ErrorBody).error.code).toBe('invalid_input');
  });

  // S2: "Prices, totals and discounts are never taken from the client; they are recomputed on the server from seeded product prices and coupons."
  it('keeps seeded prices and stock when the filter request also sends its own', async () => {
    const reply = await getProducts('category=home&pricePaise=1&stock=9999&discountPaise=100000');
    expect(reply.status).toBe(200);
    expect((JSON.parse(reply.text) as ProductsBody).products).toEqual([
      { id: 'p-soap', name: 'Neem Soap', category: 'home', pricePaise: 4500, stock: 100 },
      { id: 'p-lamp', name: 'Desk Lamp', category: 'home', pricePaise: 129900, stock: 5 },
    ]);
  });
});
