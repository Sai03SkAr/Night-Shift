import { describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.ts';

type App = ReturnType<typeof createApp>;

interface Reply {
  status: number;
  body: {
    products?: { id: string; pricePaise: number }[];
    error?: { code: string };
  };
}

async function get(app: App, path: string): Promise<Reply> {
  const response = await app.request(path);
  const text = await response.text();
  return { status: response.status, body: JSON.parse(text) as Reply['body'] };
}

async function expectLiteralNoMatch(app: App, texts: string[]): Promise<void> {
  for (const text of texts) {
    const reply = await get(app, `/products?q=${encodeURIComponent(text)}`);
    expect(reply.status, text).toBe(200);
    expect(reply.body.products, text).toEqual([]);
  }
}

async function expectNoServerError(app: App, queries: string[]): Promise<void> {
  for (const query of queries) {
    const response = await app.request(`/products?${query}`);
    expect(response.status, query).toBeLessThan(500);
  }
}

describe('attacks on product name search', () => {
  // S6: "Bad or huge input gets a 4xx (400, 413 or 422), never a crash or 5xx."
  it('refuses an overlong search text as invalid input', async () => {
    const app = createApp();
    for (const length of [51, 5000]) {
      const reply = await get(app, `/products?q=${'a'.repeat(length)}`);
      expect(reply.status).toBe(422);
      expect(reply.body.error?.code).toBe('invalid_input');
    }
  });

  // S6: "Bad or huge input gets a 4xx (400, 413 or 422), never a crash or 5xx."
  it('survives broken percent encoding in the search text', async () => {
    await expectNoServerError(createApp(), ['q=%', 'q=%zz', 'q=%E0%A4%A', 'q=%C0%AF', 'q=%ED%A0%80']);
  });

  // S6: "Bad or huge input gets a 4xx (400, 413 or 422), never a crash or 5xx."
  it('survives repeated and array-shaped query parameters', async () => {
    await expectNoServerError(createApp(), [
      'q=tea&q=rice',
      'q[]=tea',
      'q[name]=tea',
      'q=tea&category=home&category=grocery',
      'q=tea&sort=price_asc&sort=bogus',
    ]);
  });

  // S3: "User text is never run as a query, path or code; it is only compared with known ids and codes, and unknown values give 404 or 422."
  it('treats regular expression syntax in the search text as plain characters', async () => {
    await expectLiteralNoMatch(createApp(), ['.*', '.', 'T.a', '^Assam', 'tea|rice', '[', '(', '\\']);
  });

  // S3: "User text is never run as a query, path or code; it is only compared with known ids and codes, and unknown values give 404 or 422."
  it('treats query, path and object key lookalikes in the search text as plain characters', async () => {
    await expectLiteralNoMatch(createApp(), [
      "' OR '1'='1",
      '../admin/reports/sales',
      '__proto__',
      'constructor',
      'toString',
      '{{7*7}}',
    ]);
  });

  // S2: "Prices, totals and discounts are never taken from the client; they are recomputed on the server from seeded product prices and coupons."
  it('ignores a price supplied in the search query', async () => {
    const app = createApp();
    for (const path of ['/products?q=tea&pricePaise=1&price=1', '/products']) {
      const reply = await get(app, path);
      expect(reply.status).toBe(200);
      expect(reply.body.products?.find((product) => product.id === 'p-tea')?.pricePaise).toBe(25000);
    }
  });
});
