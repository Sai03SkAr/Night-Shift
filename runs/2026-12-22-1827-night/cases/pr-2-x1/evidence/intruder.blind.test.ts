import { describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.ts';

interface Product {
  id: string;
  category: string;
  pricePaise: number;
}

interface Body {
  products?: Product[];
  error?: { code: string };
}

interface Reply {
  status: number;
  text: string;
  body: Body;
}

async function get(path: string, token?: string): Promise<Reply> {
  const headers: Record<string, string> = {};
  if (token !== undefined) headers['Authorization'] = `Bearer ${token}`;
  const response = await createApp().request(path, { method: 'GET', headers });
  const text = await response.text();
  return { status: response.status, text, body: JSON.parse(text) as Body };
}

const SEED_PRICES: Record<string, number> = {
  'p-tea': 25000,
  'p-rice': 18000,
  'p-soap': 4500,
  'p-lamp': 129900,
  'p-book': 9900,
  'p-pen': 2000,
};

function expectFilteredOrRefused(reply: Reply, allowed: string[]): void {
  expect([200, 400, 422]).toContain(reply.status);
  if (reply.status !== 200) {
    expect(['invalid_input', 'bad_json']).toContain(reply.body.error?.code);
    return;
  }
  for (const product of reply.body.products ?? []) {
    expect(allowed).toContain(product.category);
    expect(product.pricePaise).toBe(SEED_PRICES[product.id]);
  }
}

describe('blind attacks on the category filter', () => {
  // S6: "Bad or huge input gets a 4xx (400, 413 or 422), never a crash or 5xx."
  it('copes with the category parameter being sent many times over', async () => {
    const mixed = await get('/products?category=home&category=grocery');
    expectFilteredOrRefused(mixed, ['home', 'grocery']);

    const emptyFirst = await get('/products?category=&category=home');
    expectFilteredOrRefused(emptyFirst, ['home']);

    const flood = await get('/products?' + 'category=home&'.repeat(300));
    expectFilteredOrRefused(flood, ['home']);
  });

  // S6: "Bad or huge input gets a 4xx (400, 413 or 422), never a crash or 5xx."
  it('refuses a bare category parameter that has no equals sign', async () => {
    const reply = await get('/products?category');
    expect(reply.status).toBe(422);
    expect(reply.body.error?.code).toBe('invalid_input');
  });

  // S5: "Errors never reveal secrets, tokens or stack traces; unexpected failures return a fixed `internal_error` body."
  it('does not echo the caller token or a stack trace when refusing an empty category', async () => {
    const reply = await get('/products?category=', 'token-admin');
    expect(reply.status).toBe(422);
    expect(reply.body.error?.code).toBe('invalid_input');
    expect(reply.text).not.toContain('token-admin');
    expect(reply.text).not.toContain('stack');
    expect(reply.text).not.toContain('.ts:');
  });

  // S3: "User text is never run as a query, path or code; it is only compared with known ids and codes, and unknown values give 404 or 422."
  it('does not read operator or bracket parameter names as a category filter', async () => {
    const paths = [
      '/products?category%5B%24ne%5D=home',
      '/products?category%5B__proto__%5D=home',
      '/products?category.toString=home',
    ];
    for (const path of paths) {
      const reply = await get(path);
      expect(reply.status).toBe(200);
      expect(reply.body.products?.map((product) => product.id)).toEqual(Object.keys(SEED_PRICES));
    }
  });
});
