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

const SEEDED_PRICES: Record<string, number> = {
  'p-tea': 25000,
  'p-rice': 18000,
  'p-soap': 4500,
  'p-lamp': 129900,
  'p-book': 9900,
  'p-pen': 2000,
};

async function list(app: App, query: string): Promise<Reply> {
  const response = await app.request('/products?' + query);
  const text = await response.text();
  return { status: response.status, body: JSON.parse(text) as ListingBody };
}

async function expectInvalidSort(app: App, rawValue: string): Promise<void> {
  const reply = await list(app, 'sort=' + rawValue);
  expect(reply.status, rawValue.slice(0, 40)).toBe(422);
  expect(reply.body.error?.code).toBe('invalid_input');
}

async function expectAllInvalidSorts(values: string[]): Promise<void> {
  const app = createApp();
  for (const value of values) {
    await expectInvalidSort(app, encodeURIComponent(value));
  }
}

describe('blind attacks on sorting the product listing', () => {
  // S3: "User text is never run as a query, path or code; it is only compared with known ids and codes, and unknown values give 404 or 422."
  it('rejects built-in object property names used as a sort order', async () => {
    await expectAllInvalidSorts(['__proto__', 'constructor', 'toString', 'valueOf', 'hasOwnProperty']);
  });

  // S3: "User text is never run as a query, path or code; it is only compared with known ids and codes, and unknown values give 404 or 422."
  it('rejects sort values shaped like code, paths, queries or near misses', async () => {
    await expectAllInvalidSorts([
      '',
      'pricePaise',
      'PRICE_ASC',
      'price_asc ',
      'price_asc\u0000',
      '../price_asc',
      'price_asc;process.exit(1)',
      "price_asc' OR '1'='1",
    ]);
  });

  // S6: "Bad or huge input gets a 4xx (400, 413 or 422), never a crash or 5xx."
  it('answers a sort value of several thousand characters with invalid input', async () => {
    await expectInvalidSort(createApp(), 'price_asc'.repeat(450));
  });

  // S6: "Bad or huge input gets a 4xx (400, 413 or 422), never a crash or 5xx."
  it('answers a broken percent escape in the sort value with invalid input', async () => {
    const app = createApp();
    await expectInvalidSort(app, '%E0%A4%A');
    await expectInvalidSort(app, '%zz');
  });

  // S2: "Prices, totals and discounts are never taken from the client; they are recomputed on the server from seeded product prices and coupons."
  it('keeps seeded prices when a sorted listing request carries client prices', async () => {
    const reply = await list(createApp(), 'sort=price_asc&pricePaise=1&price=1&p-lamp=1');

    expect(reply.status).toBe(200);
    const listed = (reply.body.products ?? []).map((product) => [product.id, product.pricePaise]);
    expect(Object.fromEntries(listed)).toEqual(SEEDED_PRICES);
  });

  // S3: "User text is never run as a query, path or code; it is only compared with known ids and codes, and unknown values give 404 or 422."
  it('matches no product when a sorted listing gets a category shaped like a path or property', async () => {
    const app = createApp();
    for (const category of ['__proto__', 'constructor', '../home', 'home|grocery', '.*']) {
      const reply = await list(app, 'sort=price_desc&category=' + encodeURIComponent(category));

      expect(reply.status, category).toBe(200);
      expect(reply.body.products).toEqual([]);
    }
  });
});
