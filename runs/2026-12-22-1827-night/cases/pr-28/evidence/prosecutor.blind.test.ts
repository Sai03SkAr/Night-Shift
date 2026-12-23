import { describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.ts';

type App = ReturnType<typeof createApp>;

interface Product {
  id: string;
  name: string;
  category: string;
  pricePaise: number;
  stock: number;
}

interface SearchBody {
  products: Product[];
  error?: { code: string };
}

interface CartBody {
  lines: { productId: string; quantity: number }[];
  totalPaise: number;
}

async function search(app: App, q: string, rest = ''): Promise<{ status: number; body: SearchBody }> {
  const response = await app.request(`/products?q=${encodeURIComponent(q)}${rest}`);
  return { status: response.status, body: (await response.json()) as SearchBody };
}

async function expectIds(app: App, q: string, ids: string[], rest = ''): Promise<void> {
  const reply = await search(app, q, rest);
  expect(reply.status).toBe(200);
  expect(reply.body.products.map((product) => product.id)).toEqual(ids);
}

async function expectInvalid(app: App, q: string, rest = ''): Promise<void> {
  const reply = await search(app, q, rest);
  expect(reply.status).toBe(422);
  expect(reply.body.error?.code).toBe('invalid_input');
}

async function readCart(app: App): Promise<CartBody> {
  const response = await app.request('/cart', { headers: { Authorization: 'Bearer token-alice' } });
  return (await response.json()) as CartBody;
}

describe('search products by name', () => {
  // "`GET /products?q=tea` returns products whose name contains the text, ignoring upper and lower case, in the usual order."
  it('finds a name containing the text whatever the letter case of either', async () => {
    const app = createApp();
    const reply = await search(app, 'tea');
    expect(reply.status).toBe(200);
    expect(reply.body.products).toEqual([
      { id: 'p-tea', name: 'Assam Tea', category: 'grocery', pricePaise: 25000, stock: 40 },
    ]);
    await expectIds(app, 'TEA', ['p-tea']);
    await expectIds(app, 'aSsAm', ['p-tea']);
    await expectIds(app, 'oO', ['p-book']);
  });

  // "`GET /products?q=tea` returns products whose name contains the text, ignoring upper and lower case, in the usual order."
  it('lists several matches in seed order', async () => {
    const app = createApp();
    await expectIds(app, 'e', ['p-tea', 'p-rice', 'p-soap', 'p-lamp', 'p-book', 'p-pen']);
    await expectIds(app, 'a', ['p-tea', 'p-rice', 'p-soap', 'p-lamp']);
  });

  // "`GET /products?q=tea` returns products whose name contains the text, ignoring upper and lower case, in the usual order."
  it('leaves the cart and the stock as they were after a search', async () => {
    const app = createApp();
    await app.request('/cart/items', {
      method: 'POST',
      headers: { Authorization: 'Bearer token-alice', 'Content-Type': 'application/json' },
      body: JSON.stringify({ productId: 'p-tea', quantity: 2 }),
    });
    const before = await readCart(app);
    const reply = await search(app, 'tea');
    expect(reply.status).toBe(200);
    expect(reply.body.products.map((product) => product.stock)).toEqual([40]);
    const after = await readCart(app);
    expect(after).toEqual(before);
    expect(after.totalPaise).toBe(50000);
  });

  // "The text is trimmed, then must be 1 to 50 characters."
  it('trims surrounding spaces before matching and before counting the length', async () => {
    const app = createApp();
    await expectIds(app, '   tea   ', ['p-tea']);
    await expectIds(app, '  gel pen  ', ['p-pen']);
    await expectIds(app, `  ${'x'.repeat(50)}  `, []);
  });

  // "The text is trimmed, then must be 1 to 50 characters."
  it('accepts search text of exactly one and exactly fifty characters', async () => {
    const app = createApp();
    await expectIds(app, 'k', ['p-lamp', 'p-book']);
    await expectIds(app, 'x'.repeat(50), []);
  });

  // "Otherwise `422 invalid_input`."
  it('rejects search text that is empty, blank or fifty-one characters long', async () => {
    const app = createApp();
    await expectInvalid(app, '');
    await expectInvalid(app, '     ');
    await expectInvalid(app, 'x'.repeat(51));
    await expectInvalid(app, '', '&category=grocery&sort=price_asc');
  });

  // "The text is matched literally: `.` and `*` have no special meaning."
  it('treats a dot and an asterisk as ordinary characters', async () => {
    const app = createApp();
    await expectIds(app, '.', []);
    await expectIds(app, '*', []);
    await expectIds(app, 't.a', []);
    await expectIds(app, 'te*', []);
    await expectIds(app, '.*', []);
  });

  // "It combines with `category` and `sort`: a product must match every filter given."
  it('applies the name search together with the category and the sort', async () => {
    const app = createApp();
    await expectIds(app, 'a', ['p-soap', 'p-lamp'], '&category=home');
    await expectIds(app, 'a', ['p-soap', 'p-rice', 'p-tea', 'p-lamp'], '&sort=price_asc');
    await expectIds(app, 'a', ['p-lamp', 'p-tea', 'p-rice', 'p-soap'], '&sort=price_desc');
    await expectIds(app, 'a', ['p-rice', 'p-tea'], '&category=grocery&sort=price_asc');
  });

  // "No match gives `200` with an empty list."
  it('answers success with an empty list when nothing matches', async () => {
    const app = createApp();
    const reply = await search(app, 'coffee');
    expect(reply.status).toBe(200);
    expect(reply.body).toEqual({ products: [] });
    await expectIds(app, 'tea', [], '&category=stationery');
  });
});
