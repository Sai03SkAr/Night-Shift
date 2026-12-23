import { describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.ts';

type App = ReturnType<typeof createApp>;

interface ListingBody {
  products?: { id: string; pricePaise: number }[];
  error?: { code: string };
}

interface Reply {
  status: number;
  body: ListingBody;
}

async function listProducts(app: App, query: string): Promise<Reply> {
  const response = await app.request(`/products?${query}`, { method: 'GET' });
  const text = await response.text();
  return { status: response.status, body: JSON.parse(text) as ListingBody };
}

async function expectInvalidSort(app: App, values: string[]): Promise<void> {
  for (const value of values) {
    const reply = await listProducts(app, `sort=${encodeURIComponent(value)}`);
    expect(reply.status, value.slice(0, 60)).toBe(422);
    expect(reply.body.error?.code, value.slice(0, 60)).toBe('invalid_input');
  }
}

describe('attacks on the product listing sort parameter', () => {
  // S3: "User text is never run as a query, path or code; it is only compared with known ids and codes, and unknown values give 404 or 422."
  it('rejects sort values named after built-in object properties', async () => {
    await expectInvalidSort(createApp(), ['__proto__', 'constructor', 'toString', 'hasOwnProperty', 'valueOf']);
  });

  // S3: "User text is never run as a query, path or code; it is only compared with known ids and codes, and unknown values give 404 or 422."
  it('rejects sort values that look like queries, paths or near matches', async () => {
    await expectInvalidSort(createApp(), [
      'pricePaise',
      "price_asc' OR '1'='1",
      '../price_asc',
      'price_asc,price_desc',
      'PRICE_DESC',
      ' price_asc',
      'price_asc\u0000',
    ]);
  });

  // S6: "Bad or huge input gets a 4xx (400, 413 or 422), never a crash or 5xx."
  it('rejects an empty or several thousand character sort value without crashing', async () => {
    await expectInvalidSort(createApp(), ['', 'a'.repeat(5000), `price_asc${'c'.repeat(5000)}`]);
  });

  // S6: "Bad or huge input gets a 4xx (400, 413 or 422), never a crash or 5xx."
  it('rejects a sort value with broken percent encoding without crashing', async () => {
    const reply = await listProducts(createApp(), 'sort=%E0%A4%A');
    expect(reply.status).toBe(422);
    expect(reply.body.error?.code).toBe('invalid_input');
  });

  // S2: "Prices, totals and discounts are never taken from the client; they are recomputed on the server from seeded product prices and coupons."
  it('ignores client supplied prices when sorting by price', async () => {
    const reply = await listProducts(createApp(), 'sort=price_asc&pricePaise=1&price=1&p-lamp=1&discountPaise=999999');
    expect(reply.status).toBe(200);
    expect(reply.body.products?.map((product) => [product.id, product.pricePaise])).toEqual([
      ['p-pen', 2000],
      ['p-soap', 4500],
      ['p-book', 9900],
      ['p-rice', 18000],
      ['p-tea', 25000],
      ['p-lamp', 129900],
    ]);
  });

  // S3: "User text is never run as a query, path or code; it is only compared with known ids and codes, and unknown values give 404 or 422."
  it('matches no product for a query shaped category combined with a sort', async () => {
    const app = createApp();
    for (const category of ["home' OR '1'='1", '.*', '../home', '__proto__']) {
      const reply = await listProducts(app, `category=${encodeURIComponent(category)}&sort=price_desc`);
      expect(reply.status, category).toBe(200);
      expect(reply.body.products, category).toEqual([]);
    }
  });
});
