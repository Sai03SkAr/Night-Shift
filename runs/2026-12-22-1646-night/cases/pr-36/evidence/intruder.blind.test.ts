import { describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.ts';

type App = ReturnType<typeof createApp>;

interface ProductsBody {
  products?: { id: string; pricePaise: number }[];
  error?: { code: string };
}

async function getProducts(app: App, query: string): Promise<{ status: number; body: ProductsBody }> {
  const response = await app.request('/products?' + query);
  const text = await response.text();
  return { status: response.status, body: JSON.parse(text) as ProductsBody };
}

async function expectAllInvalid(app: App, queries: string[]): Promise<void> {
  for (const query of queries) {
    const reply = await getProducts(app, query);
    expect(reply.status, query).toBe(422);
    expect(reply.body.error?.code, query).toBe('invalid_input');
  }
}

function bothBounds(values: string[]): string[] {
  return values.flatMap((value) => {
    const encoded = encodeURIComponent(value);
    return ['minPaise=' + encoded, 'maxPaise=' + encoded];
  });
}

describe('attacks on the product price range filter', () => {
  // S3: "User text is never run as a query, path or code; it is only compared with known ids and codes, and unknown values give 404 or 422."
  it('refuses query, path and code shaped price bounds', async () => {
    const values = ['1 OR 1=1', "0'; DROP TABLE products;--", '{"$gt":0}', '../../etc/passwd', '__proto__', 'process.exit(1)', '1+1'];
    await expectAllInvalid(createApp(), bothBounds(values));
  });

  // S6: "Bad or huge input gets a 4xx (400, 413 or 422), never a crash or 5xx."
  it('refuses price bounds that are not plain digits', async () => {
    const values = ['', '-1', '+5', '1.5', '1e3', '0x10', 'Infinity', 'NaN', ' 5', '5\n', '1,000'];
    const malformedEncodings = ['minPaise=%', 'maxPaise=%zz', 'minPaise=%E0%A4%A', 'minPaise', 'category=home&q=a&sort=price_asc&maxPaise=abc'];
    await expectAllInvalid(createApp(), [...bothBounds(values), ...malformedEncodings]);
  });

  // S6: "Bad or huge input gets a 4xx (400, 413 or 422), never a crash or 5xx."
  it('survives price bounds thousands of characters long', async () => {
    const app = createApp();
    const digits = '9'.repeat(4000);
    await expectAllInvalid(app, bothBounds([digits + 'x']));
    for (const query of bothBounds([digits])) {
      const reply = await getProducts(app, query);
      expect(reply.status, query.slice(0, 20)).toBeLessThan(500);
    }
  });

  // S6: "Bad or huge input gets a 4xx (400, 413 or 422), never a crash or 5xx."
  it('refuses a huge minimum above a huge maximum despite number rounding', async () => {
    const zeros = '0'.repeat(400);
    await expectAllInvalid(createApp(), [
      'minPaise=9007199254740993&maxPaise=9007199254740992',
      'minPaise=2' + zeros + '&maxPaise=1' + zeros,
    ]);
  });

  // S2: "Prices, totals and discounts are never taken from the client; they are recomputed on the server from seeded product prices and coupons."
  it('keeps seeded prices when the price filter request carries a client price', async () => {
    const app = createApp();
    const filtered = await getProducts(app, 'minPaise=1&maxPaise=2000&pricePaise=1');
    expect(filtered.status).toBe(200);
    expect(filtered.body.products?.map((product) => [product.id, product.pricePaise])).toEqual([['p-pen', 2000]]);
    const all = await getProducts(app, '');
    expect(all.body.products?.map((product) => product.pricePaise)).toEqual([25000, 18000, 4500, 129900, 9900, 2000]);
  });
});
