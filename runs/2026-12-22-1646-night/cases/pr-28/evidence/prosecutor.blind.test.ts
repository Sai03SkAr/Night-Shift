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

interface ProductsBody {
  products: Product[];
}

interface CartBody {
  lines: { productId: string; quantity: number }[];
  totalPaise: number;
}

interface ErrorBody {
  error: { code: string };
}

const TEA: Product = { id: 'p-tea', name: 'Assam Tea', category: 'grocery', pricePaise: 25000, stock: 40 };

async function getJson<T>(app: App, path: string, token?: string): Promise<{ status: number; body: T }> {
  const headers: Record<string, string> = {};
  if (token !== undefined) headers['Authorization'] = `Bearer ${token}`;
  const response = await app.request(path, { headers });
  return { status: response.status, body: (await response.json()) as T };
}

function searchPath(text: string, extra = ''): string {
  return '/products?q=' + encodeURIComponent(text) + extra;
}

async function foundIds(app: App, text: string, extra = ''): Promise<string[]> {
  const reply = await getJson<ProductsBody>(app, searchPath(text, extra));
  expect(reply.status).toBe(200);
  return reply.body.products.map((product) => product.id);
}

describe('search products by name', () => {
  // "`GET /products?q=tea` returns products whose name contains the text, ignoring upper and lower case, in the usual order."
  it('finds a product by name whatever the letter case of the text', async () => {
    const app = createApp();
    const reply = await getJson<ProductsBody>(app, searchPath('tEa'));
    expect(reply.status).toBe(200);
    expect(reply.body.products).toEqual([TEA]);
    expect(await foundIds(app, 'BASMATI')).toEqual(['p-rice']);
  });

  // "`GET /products?q=tea` returns products whose name contains the text, ignoring upper and lower case, in the usual order."
  it('lists every name containing the text in seed order', async () => {
    const app = createApp();
    expect(await foundIds(app, 'a')).toEqual(['p-tea', 'p-rice', 'p-soap', 'p-lamp']);
    expect(await foundIds(app, 'M T')).toEqual(['p-tea']);
    expect(await foundIds(app, 'grocery')).toEqual([]);
  });

  // "`GET /products?q=tea` returns products whose name contains the text, ignoring upper and lower case, in the usual order."
  it('leaves the cart, the stock and the unfiltered list as they were after a search', async () => {
    const app = createApp();
    const added = await app.request('/cart/items', {
      method: 'POST',
      headers: { Authorization: 'Bearer token-alice', 'Content-Type': 'application/json' },
      body: JSON.stringify({ productId: 'p-tea', quantity: 2 }),
    });
    expect(added.status).toBe(200);
    const found = await getJson<ProductsBody>(app, searchPath('tea'));
    expect(found.body.products).toEqual([TEA]);
    const cart = await getJson<CartBody>(app, '/cart', 'token-alice');
    expect(cart.body.lines).toMatchObject([{ productId: 'p-tea', quantity: 2 }]);
    expect(cart.body.totalPaise).toBe(50000);
    const all = await getJson<ProductsBody>(app, '/products');
    expect(all.body.products.map((product) => product.id)).toEqual(['p-tea', 'p-rice', 'p-soap', 'p-lamp', 'p-book', 'p-pen']);
  });

  // "The text is trimmed, then must be 1 to 50 characters."
  it('trims the text before matching it and before measuring its length', async () => {
    const app = createApp();
    expect(await foundIds(app, '   tea   ')).toEqual(['p-tea']);
    expect(await foundIds(app, '  ' + 'x'.repeat(50) + '  ')).toEqual([]);
  });

  // "The text is trimmed, then must be 1 to 50 characters."
  it('accepts a text of one character and a text of fifty characters', async () => {
    const app = createApp();
    expect(await foundIds(app, 'k')).toEqual(['p-lamp', 'p-book']);
    expect(await foundIds(app, 'x'.repeat(50))).toEqual([]);
  });

  // "Otherwise `422 invalid_input`."
  it('rejects a text that is empty, blank or fifty-one characters long', async () => {
    const app = createApp();
    for (const text of ['', '   ', 'x'.repeat(51)]) {
      const reply = await getJson<ErrorBody>(app, searchPath(text));
      expect(reply.status).toBe(422);
      expect(reply.body.error.code).toBe('invalid_input');
    }
  });

  // "The text is matched literally: `.` and `*` have no special meaning."
  it('treats dots and stars as ordinary characters', async () => {
    const app = createApp();
    for (const text of ['.', '*', '.*', 'T.a', 'Te*']) {
      expect(await foundIds(app, text)).toEqual([]);
    }
  });

  // "It combines with `category` and `sort`: a product must match every filter given."
  it('returns only products matching both the text and the category', async () => {
    const app = createApp();
    expect(await foundIds(app, 'a', '&category=home')).toEqual(['p-soap', 'p-lamp']);
    expect(await foundIds(app, 'tea', '&category=home')).toEqual([]);
  });

  // "It combines with `category` and `sort`: a product must match every filter given."
  it('sorts the matching products by price, with or without a category', async () => {
    const app = createApp();
    expect(await foundIds(app, 'a', '&sort=price_asc')).toEqual(['p-soap', 'p-rice', 'p-tea', 'p-lamp']);
    expect(await foundIds(app, 'a', '&sort=price_desc')).toEqual(['p-lamp', 'p-tea', 'p-rice', 'p-soap']);
    expect(await foundIds(app, 'a', '&category=grocery&sort=price_asc')).toEqual(['p-rice', 'p-tea']);
  });

  // "No match gives `200` with an empty list."
  it('answers a text no name contains with an empty list', async () => {
    const reply = await getJson<ProductsBody>(createApp(), searchPath('zebra'));
    expect(reply.status).toBe(200);
    expect(reply.body).toEqual({ products: [] });
  });
});
