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
  const response = await app.request(`/products?${query}`);
  const body = (await response.json()) as ProductsBody;
  return { status: response.status, body };
}

async function expectAllInvalid(queries: string[]): Promise<void> {
  const app = createApp();
  for (const query of queries) {
    const reply = await getProducts(app, query);
    expect(reply.status, query.slice(0, 80)).toBe(422);
    expect(reply.body.error?.code, query.slice(0, 80)).toBe('invalid_input');
  }
}

function onBothBounds(values: string[]): string[] {
  return values.flatMap((value) => {
    const encoded = encodeURIComponent(value);
    return [`minPaise=${encoded}`, `maxPaise=${encoded}`];
  });
}

describe('attacks on the price range filter of GET /products', () => {
  // S3: "User text is never run as a query, path or code; it is only compared with known ids and codes, and unknown values give 404 or 422."
  it('refuses code, query and path text given as a price bound', async () => {
    await expectAllInvalid(
      onBothBounds(['1 OR 1=1', '0);process.exit(1)//', '../../admin/reports/sales', '__proto__', '100*100', '1e9', '0x10', 'Infinity']),
    );
  });

  // S6: "Bad or huge input gets a 4xx (400, 413 or 422), never a crash or 5xx."
  it('refuses empty, signed, padded, oversized and badly encoded price bounds', async () => {
    await expectAllInvalid([
      ...onBothBounds(['', '-1', '+5', '1.5', ' 5', '5\n', '9'.repeat(4000) + 'x', 'a'.repeat(4000)]),
      'minPaise=%',
      'maxPaise=%E0%A4%A',
    ]);
  });

  // S6: "Bad or huge input gets a 4xx (400, 413 or 422), never a crash or 5xx."
  it('refuses an inverted range made of numbers too large to hold exactly', async () => {
    await expectAllInvalid([
      `minPaise=${'9'.repeat(401)}&maxPaise=${'9'.repeat(400)}`,
      'minPaise=9007199254740993&maxPaise=9007199254740992',
    ]);
  });

  // S2: "Prices, totals and discounts are never taken from the client; they are recomputed on the server from seeded product prices and coupons."
  it('ignores prices supplied by the client alongside a price range', async () => {
    const reply = await getProducts(createApp(), 'minPaise=100000&pricePaise=1&price=1&p-lamp=1');
    expect(reply.status).toBe(200);
    expect(reply.body.products?.map(({ id, pricePaise }) => ({ id, pricePaise }))).toEqual([{ id: 'p-lamp', pricePaise: 129900 }]);
  });
});
