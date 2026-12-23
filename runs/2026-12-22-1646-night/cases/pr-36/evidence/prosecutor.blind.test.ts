import { describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.ts';

type App = ReturnType<typeof createApp>;

interface Reply<T> {
  status: number;
  body: T;
}

interface Product {
  id: string;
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
  error?: { code: string };
}

async function send<T>(app: App, method: string, path: string, token?: string, body?: unknown): Promise<Reply<T>> {
  const headers: Record<string, string> = {};
  if (token !== undefined) headers['Authorization'] = `Bearer ${token}`;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const response = await app.request(path, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  return { status: response.status, body: JSON.parse(text) as T };
}

async function listProducts(app: App, query: string): Promise<Product[]> {
  const reply = await send<ProductsBody>(app, 'GET', `/products?${query}`);
  expect(reply.status).toBe(200);
  return reply.body.products;
}

/** Ids in the order the API returned them. Use only where the query asks for a sort. */
async function orderedIds(app: App, query: string): Promise<string[]> {
  const products = await listProducts(app, query);
  return products.map((product) => product.id);
}

/** Ids in alphabetical order, for checks of which products match, whatever their order. */
async function matchingIds(app: App, query: string): Promise<string[]> {
  const ids = await orderedIds(app, query);
  return ids.sort((a, b) => a.localeCompare(b));
}

async function expectInvalidInput(app: App, queries: string[]): Promise<void> {
  for (const query of queries) {
    const reply = await send<ErrorBody>(app, 'GET', `/products?${query}`);
    expect({ query, status: reply.status, code: reply.body.error?.code }).toEqual({
      query,
      status: 422,
      code: 'invalid_input',
    });
  }
}

describe('price range filter on GET /products', () => {
  // "`GET /products?minPaise=a&maxPaise=b` returns products whose price is between the two, including both ends."
  it('includes products priced exactly on either end and drops those one paise outside', async () => {
    const app = createApp();
    expect(await matchingIds(app, 'minPaise=4500&maxPaise=18000')).toEqual(['p-book', 'p-rice', 'p-soap']);
    expect(await matchingIds(app, 'minPaise=4501&maxPaise=17999')).toEqual(['p-book']);
  });

  // "`GET /products?minPaise=a&maxPaise=b` returns products whose price is between the two, including both ends."
  it('filters on the current price after an admin changes it', async () => {
    const app = createApp();
    const changed = await send<Product>(app, 'PATCH', '/admin/products/p-pen/price', 'token-admin', { pricePaise: 30000 });
    expect(changed.status).toBe(200);
    expect(await matchingIds(app, 'minPaise=30000&maxPaise=31000')).toEqual(['p-pen']);
    expect(await matchingIds(app, 'minPaise=1000&maxPaise=3000')).toEqual([]);
  });

  // "`GET /products?minPaise=a&maxPaise=b` returns products whose price is between the two, including both ends."
  it('leaves stock, carts and the unfiltered listing unchanged after a filtered request', async () => {
    const app = createApp();
    const added = await send<CartBody>(app, 'POST', '/cart/items', 'token-alice', { productId: 'p-pen', quantity: 3 });
    expect(added.status).toBe(200);
    expect(await matchingIds(app, 'minPaise=10000&maxPaise=20000')).toEqual(['p-rice']);

    const all = await send<ProductsBody>(app, 'GET', '/products');
    expect(all.body.products.map(({ id, pricePaise, stock }) => [id, pricePaise, stock])).toEqual([
      ['p-tea', 25000, 40],
      ['p-rice', 18000, 25],
      ['p-soap', 4500, 100],
      ['p-lamp', 129900, 5],
      ['p-book', 9900, 60],
      ['p-pen', 2000, 200],
    ]);
    const alice = await send<CartBody>(app, 'GET', '/cart', 'token-alice');
    expect(alice.body.totalPaise).toBe(6000);
    const bob = await send<CartBody>(app, 'GET', '/cart', 'token-bob');
    expect(bob.body.lines).toEqual([]);
  });

  // "Either may be used alone."
  it('treats a lone minimum or a lone maximum as a range open on the other side', async () => {
    const app = createApp();
    expect(await matchingIds(app, 'minPaise=25000')).toEqual(['p-lamp', 'p-tea']);
    expect(await matchingIds(app, 'minPaise=25001')).toEqual(['p-lamp']);
    expect(await matchingIds(app, 'maxPaise=4500')).toEqual(['p-pen', 'p-soap']);
    expect(await matchingIds(app, 'maxPaise=4499')).toEqual(['p-pen']);
  });

  // "Each is a whole number of 0 or more, written in digits only."
  it('accepts zero and other digit-only values for both bounds', async () => {
    const app = createApp();
    expect(await matchingIds(app, 'minPaise=0')).toEqual(['p-book', 'p-lamp', 'p-pen', 'p-rice', 'p-soap', 'p-tea']);
    expect(await matchingIds(app, 'maxPaise=0')).toEqual([]);
    expect(await matchingIds(app, 'minPaise=0&maxPaise=2000')).toEqual(['p-pen']);
    expect(await matchingIds(app, 'minPaise=004500&maxPaise=004500')).toEqual(['p-soap']);
  });

  // "Otherwise `422 invalid_input`."
  it('rejects a bound that is not written in digits only', async () => {
    const badValues = ['', '-1', '1.5', '100.0', 'abc', '1e3', '0x10', '%2B5', '%20100', '100%20', '1_000', '1,000'];
    const queries = badValues.flatMap((value) => [`minPaise=${value}`, `maxPaise=${value}`]);
    await expectInvalidInput(createApp(), [...queries, 'minPaise=100&maxPaise=abc', 'minPaise=abc&maxPaise=100']);
  });

  // "`minPaise` above `maxPaise` gives `422 invalid_input`."
  it('rejects a minimum that is above the maximum, even by one paise', async () => {
    await expectInvalidInput(createApp(), [
      'minPaise=18001&maxPaise=18000',
      'minPaise=1&maxPaise=0',
      'minPaise=25000&maxPaise=4500',
    ]);
  });

  // "Equal values are allowed."
  it('returns only products at that exact price when both bounds are equal', async () => {
    const app = createApp();
    expect(await matchingIds(app, 'minPaise=9900&maxPaise=9900')).toEqual(['p-book']);
    expect(await matchingIds(app, 'minPaise=9901&maxPaise=9901')).toEqual([]);
  });

  // "It combines with `category`, `q` and `sort`."
  it('applies the price range together with the category and name filters', async () => {
    const app = createApp();
    expect(await matchingIds(app, 'category=home&minPaise=4500&maxPaise=25000')).toEqual(['p-soap']);
    expect(await matchingIds(app, 'category=stationery&maxPaise=9900')).toEqual(['p-book', 'p-pen']);
    expect(await matchingIds(app, 'q=as&maxPaise=18000')).toEqual(['p-rice']);
    expect(await matchingIds(app, 'category=grocery&q=as&minPaise=18001')).toEqual(['p-tea']);
  });

  // "It combines with `category`, `q` and `sort`."
  it('sorts the products left by the price range in the requested direction', async () => {
    const app = createApp();
    const range = 'minPaise=4500&maxPaise=25000';
    expect(await orderedIds(app, `${range}&sort=price_asc`)).toEqual(['p-soap', 'p-book', 'p-rice', 'p-tea']);
    expect(await orderedIds(app, `${range}&sort=price_desc`)).toEqual(['p-tea', 'p-rice', 'p-book', 'p-soap']);
    expect(await orderedIds(app, `${range}&category=grocery&q=a&sort=price_asc`)).toEqual(['p-rice', 'p-tea']);
  });
});
