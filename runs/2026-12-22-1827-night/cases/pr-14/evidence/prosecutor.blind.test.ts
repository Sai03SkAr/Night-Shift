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

interface Body {
  products?: Product[];
  error?: { code: string };
  lines?: { productId: string; quantity: number }[];
  totalPaise?: number;
}

const TEA: Product = { id: 'p-tea', name: 'Assam Tea', category: 'grocery', pricePaise: 25000, stock: 40 };
const RICE: Product = { id: 'p-rice', name: 'Basmati Rice', category: 'grocery', pricePaise: 18000, stock: 25 };
const SOAP: Product = { id: 'p-soap', name: 'Neem Soap', category: 'home', pricePaise: 4500, stock: 100 };
const LAMP: Product = { id: 'p-lamp', name: 'Desk Lamp', category: 'home', pricePaise: 129900, stock: 5 };
const BOOK: Product = { id: 'p-book', name: 'Notebook', category: 'stationery', pricePaise: 9900, stock: 60 };
const PEN: Product = { id: 'p-pen', name: 'Gel Pen', category: 'stationery', pricePaise: 2000, stock: 200 };

const SEED_ORDER = [TEA, RICE, SOAP, LAMP, BOOK, PEN];

async function get(app: App, path: string, token?: string): Promise<{ status: number; body: Body }> {
  const headers: Record<string, string> = {};
  if (token !== undefined) headers['Authorization'] = `Bearer ${token}`;
  const response = await app.request(path, { headers });
  return { status: response.status, body: (await response.json()) as Body };
}

async function listed(app: App, path: string): Promise<Product[] | undefined> {
  const reply = await get(app, path);
  expect(reply.status).toBe(200);
  return reply.body.products;
}

// The seed data has no two products with the same price and the API cannot add products,
// so the promise about equal prices cannot be exercised from here.
describe('sorting products by price', () => {
  // "`GET /products?sort=price_asc` lists cheapest first and `?sort=price_desc` lists most expensive first."
  it('lists every product from cheapest to most expensive for price_asc', async () => {
    expect(await listed(createApp(), '/products?sort=price_asc')).toEqual([PEN, SOAP, BOOK, RICE, TEA, LAMP]);
  });

  // "`GET /products?sort=price_asc` lists cheapest first and `?sort=price_desc` lists most expensive first."
  it('lists every product from most expensive to cheapest for price_desc', async () => {
    expect(await listed(createApp(), '/products?sort=price_desc')).toEqual([LAMP, TEA, RICE, BOOK, SOAP, PEN]);
  });

  // "Any other value gives `422 invalid_input`."
  it('refuses every sort value other than the two supported ones, with or without a category', async () => {
    const app = createApp();
    const queries = [
      'sort=',
      'sort=price',
      'sort=price_as',
      'sort=price_ascc',
      'sort=price_asc%20',
      'sort=PRICE_ASC',
      'sort=Price_Desc',
      'sort=name_asc',
      'category=home&sort=cheapest',
    ];
    for (const query of queries) {
      const reply = await get(app, `/products?${query}`);
      expect({ query, status: reply.status, code: reply.body.error?.code }).toEqual({
        query,
        status: 422,
        code: 'invalid_input',
      });
    }
  });

  // "It combines with the `category` filter: filter first, then sort."
  it('sorts only the products of the chosen category from cheapest to most expensive', async () => {
    const app = createApp();
    expect(await listed(app, '/products?category=grocery&sort=price_asc')).toEqual([RICE, TEA]);
    expect(await listed(app, '/products?category=stationery&sort=price_asc')).toEqual([PEN, BOOK]);
  });

  // "It combines with the `category` filter: filter first, then sort."
  it('sorts only the products of the chosen category from most expensive to cheapest', async () => {
    const app = createApp();
    expect(await listed(app, '/products?category=home&sort=price_desc')).toEqual([LAMP, SOAP]);
    expect(await listed(app, '/products?sort=price_desc&category=grocery')).toEqual([TEA, RICE]);
  });

  // "It combines with the `category` filter: filter first, then sort."
  it('returns an empty list when sorting a category that no product has', async () => {
    const app = createApp();
    expect(await listed(app, '/products?category=toys&sort=price_asc')).toEqual([]);
    expect(await listed(app, '/products?category=Home&sort=price_desc')).toEqual([]);
  });

  // "Without `sort` the order is unchanged."
  it('keeps the seed order when no sort is given, with or without a category', async () => {
    const app = createApp();
    expect(await listed(app, '/products')).toEqual(SEED_ORDER);
    expect(await listed(app, '/products?category=grocery')).toEqual([TEA, RICE]);
    expect(await listed(app, '/products?category=stationery')).toEqual([BOOK, PEN]);
  });

  // "Without `sort` the order is unchanged."
  it('leaves the seed order, stock and cart untouched after sorted requests', async () => {
    const app = createApp();
    const added = await app.request('/cart/items', {
      method: 'POST',
      headers: { Authorization: 'Bearer token-alice', 'Content-Type': 'application/json' },
      body: JSON.stringify({ productId: 'p-pen', quantity: 3 }),
    });
    expect(added.status).toBe(200);

    await listed(app, '/products?sort=price_asc');
    await listed(app, '/products?sort=price_desc');

    expect(await listed(app, '/products')).toEqual(SEED_ORDER);
    const cart = await get(app, '/cart', 'token-alice');
    expect(cart.body.lines?.map((line) => [line.productId, line.quantity])).toEqual([['p-pen', 3]]);
    expect(cart.body.totalPaise).toBe(6000);
  });
});
