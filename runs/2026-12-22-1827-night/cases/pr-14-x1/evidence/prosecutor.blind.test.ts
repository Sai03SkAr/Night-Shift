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
  products: Product[];
  error: { code: string };
}

const SEED_IDS = ['p-tea', 'p-rice', 'p-soap', 'p-lamp', 'p-book', 'p-pen'];
const CHEAPEST_FIRST = ['p-pen', 'p-soap', 'p-book', 'p-rice', 'p-tea', 'p-lamp'];
const DEAREST_FIRST = ['p-lamp', 'p-tea', 'p-rice', 'p-book', 'p-soap', 'p-pen'];

async function get(app: App, path: string): Promise<{ status: number; body: Body }> {
  const response = await app.request(path);
  return { status: response.status, body: (await response.json()) as Body };
}

async function expectIds(app: App, path: string, ids: string[]): Promise<void> {
  const reply = await get(app, path);
  expect(reply.status).toBe(200);
  expect(reply.body.products.map((product) => product.id)).toEqual(ids);
}

async function postAsAlice(app: App, path: string, body: object): Promise<number> {
  const response = await app.request(path, {
    method: 'POST',
    headers: { Authorization: 'Bearer token-alice', 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  return response.status;
}

describe('sort products by price: cross-examination', () => {
  // "It combines with the `category` filter: filter first, then sort."
  it('filters by category and then sorts when sort comes before category in the query', async () => {
    const app = createApp();
    await expectIds(app, '/products?sort=price_desc&category=grocery', ['p-tea', 'p-rice']);
    await expectIds(app, '/products?sort=price_desc&category=home', ['p-lamp', 'p-soap']);
    await expectIds(app, '/products?sort=price_asc&category=stationery', ['p-pen', 'p-book']);
  });

  // "It combines with the `category` filter: filter first, then sort."
  it('still refuses an empty category when a supported sort value is given', async () => {
    const reply = await get(createApp(), '/products?category=&sort=price_asc');
    expect(reply.status).toBe(422);
    expect(reply.body.error.code).toBe('invalid_input');
  });

  // "`GET /products?sort=price_asc` lists cheapest first and `?sort=price_desc` lists most expensive first."
  it('keeps a sold out product in its price position in both sorted listings', async () => {
    const app = createApp();
    expect(await postAsAlice(app, '/cart/items', { productId: 'p-lamp', quantity: 5 })).toBe(200);
    expect(await postAsAlice(app, '/orders', {})).toBe(201);
    await expectIds(app, '/products?sort=price_asc', CHEAPEST_FIRST);
    const dearest = await get(app, '/products?sort=price_desc');
    expect(dearest.status).toBe(200);
    expect(dearest.body.products.map((product) => product.id)).toEqual(DEAREST_FIRST);
    expect(dearest.body.products[0]?.stock).toBe(0);
  });

  // "`GET /products?sort=price_asc` lists cheapest first and `?sort=price_desc` lists most expensive first."
  it('gives the right order each time the sort direction is switched back and forth', async () => {
    const app = createApp();
    await expectIds(app, '/products?sort=price_desc', DEAREST_FIRST);
    await expectIds(app, '/products?sort=price_asc', CHEAPEST_FIRST);
    await expectIds(app, '/products?sort=price_desc', DEAREST_FIRST);
  });

  // "`GET /products?sort=price_asc` lists cheapest first and `?sort=price_desc` lists most expensive first."
  it('moves each product record as a whole when listing cheapest first', async () => {
    const reply = await get(createApp(), '/products?sort=price_asc');
    expect(reply.status).toBe(200);
    expect(reply.body.products).toEqual([
      { id: 'p-pen', name: 'Gel Pen', category: 'stationery', pricePaise: 2000, stock: 200 },
      { id: 'p-soap', name: 'Neem Soap', category: 'home', pricePaise: 4500, stock: 100 },
      { id: 'p-book', name: 'Notebook', category: 'stationery', pricePaise: 9900, stock: 60 },
      { id: 'p-rice', name: 'Basmati Rice', category: 'grocery', pricePaise: 18000, stock: 25 },
      { id: 'p-tea', name: 'Assam Tea', category: 'grocery', pricePaise: 25000, stock: 40 },
      { id: 'p-lamp', name: 'Desk Lamp', category: 'home', pricePaise: 129900, stock: 5 },
    ]);
  });

  // "Without `sort` the order is unchanged."
  it('keeps the seed order for query names that only resemble sort', async () => {
    const app = createApp();
    await expectIds(app, '/products?Sort=price_asc', SEED_IDS);
    await expectIds(app, '/products?sortBy=price_desc', SEED_IDS);
    await expectIds(app, '/products?order=price_asc', SEED_IDS);
  });

  // "Without `sort` the order is unchanged."
  it('keeps the seed order on the next plain request after a refused sort value', async () => {
    const app = createApp();
    const refused = await get(app, '/products?sort=price');
    expect(refused.status).toBe(422);
    expect(refused.body.error.code).toBe('invalid_input');
    await expectIds(app, '/products', SEED_IDS);
  });
});
