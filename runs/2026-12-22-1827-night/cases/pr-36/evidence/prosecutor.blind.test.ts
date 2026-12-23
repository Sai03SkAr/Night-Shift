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
  lines?: { productId: string; quantity: number }[];
  totalPaise?: number;
  error?: { code: string };
}

interface Reply {
  status: number;
  body: Body;
}

const ALL_IDS = ['p-book', 'p-lamp', 'p-pen', 'p-rice', 'p-soap', 'p-tea'];

async function send(app: App, method: string, path: string, body?: unknown): Promise<Reply> {
  const headers: Record<string, string> = { Authorization: 'Bearer token-alice' };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const response = await app.request(path, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: response.status, body: (await response.json()) as Body };
}

async function orderedIds(app: App, query: string): Promise<string[]> {
  const reply = await send(app, 'GET', `/products?${query}`);
  expect(reply.status, query).toBe(200);
  return (reply.body.products ?? []).map((product) => product.id);
}

async function matchingIds(app: App, query: string): Promise<string[]> {
  const ids = await orderedIds(app, query);
  return ids.sort((a, b) => a.localeCompare(b));
}

async function expectInvalid(app: App, query: string): Promise<void> {
  const reply = await send(app, 'GET', `/products?${query}`);
  expect(reply.status, query).toBe(422);
  expect(reply.body.error?.code, query).toBe('invalid_input');
}

describe('GET /products price range', () => {
  // "`GET /products?minPaise=a&maxPaise=b` returns products whose price is between the two, including both ends."
  it('includes products priced exactly at either end and changes neither stock nor the cart', async () => {
    const app = createApp();
    const added = await send(app, 'POST', '/cart/items', { productId: 'p-soap', quantity: 2 });
    expect(added.status).toBe(200);
    const before = await send(app, 'GET', '/products');

    expect(await matchingIds(app, 'minPaise=4500&maxPaise=18000')).toEqual(['p-book', 'p-rice', 'p-soap']);

    const after = await send(app, 'GET', '/products');
    expect(after.body.products).toEqual(before.body.products);
    const cart = await send(app, 'GET', '/cart');
    expect(cart.body.lines).toMatchObject([{ productId: 'p-soap', quantity: 2 }]);
    expect(cart.body.totalPaise).toBe(9000);
  });

  // "`GET /products?minPaise=a&maxPaise=b` returns products whose price is between the two, including both ends."
  it('leaves out products priced one paise outside either end', async () => {
    const app = createApp();
    expect(await matchingIds(app, 'minPaise=4501&maxPaise=17999')).toEqual(['p-book']);
  });

  // "Either may be used alone."
  it('applies a minimum price on its own with no upper limit', async () => {
    const app = createApp();
    expect(await matchingIds(app, 'minPaise=25000')).toEqual(['p-lamp', 'p-tea']);
    expect(await matchingIds(app, 'minPaise=25001')).toEqual(['p-lamp']);
  });

  // "Either may be used alone."
  it('applies a maximum price on its own with no lower limit', async () => {
    const app = createApp();
    expect(await matchingIds(app, 'maxPaise=4500')).toEqual(['p-pen', 'p-soap']);
    expect(await matchingIds(app, 'maxPaise=4499')).toEqual(['p-pen']);
  });

  // "Each is a whole number of 0 or more, written in digits only."
  it('accepts zero as either price limit', async () => {
    const app = createApp();
    expect(await matchingIds(app, 'minPaise=0')).toEqual(ALL_IDS);
    expect(await matchingIds(app, 'maxPaise=0')).toEqual([]);
  });

  // "Otherwise `422 invalid_input`."
  it('rejects a price limit that is not written as plain digits', async () => {
    const app = createApp();
    const badValues = ['', '-1', '1.5', '100.0', 'abc', '100abc', '1e3', '0x10', '%2B5', '%20100', '100%20'];
    for (const name of ['minPaise', 'maxPaise']) {
      for (const value of badValues) {
        await expectInvalid(app, `${name}=${value}`);
      }
    }
  });

  // "`minPaise` above `maxPaise` gives `422 invalid_input`."
  it('rejects a minimum price that is above the maximum price', async () => {
    const app = createApp();
    await expectInvalid(app, 'minPaise=18001&maxPaise=18000');
    await expectInvalid(app, 'minPaise=1&maxPaise=0');
  });

  // "Equal values are allowed."
  it('returns only products at that exact price when both limits are equal', async () => {
    const app = createApp();
    expect(await matchingIds(app, 'minPaise=18000&maxPaise=18000')).toEqual(['p-rice']);
    expect(await matchingIds(app, 'minPaise=18001&maxPaise=18001')).toEqual([]);
  });

  // "It combines with `category`, `q` and `sort`."
  it('requires a product to match the price range as well as the category and search text', async () => {
    const app = createApp();
    expect(await matchingIds(app, 'category=home&minPaise=4500&maxPaise=129899')).toEqual(['p-soap']);
    expect(await matchingIds(app, 'q=e&minPaise=9900&maxPaise=25000')).toEqual(['p-book', 'p-rice', 'p-tea']);
    expect(await matchingIds(app, 'category=grocery&q=rice&maxPaise=18000')).toEqual(['p-rice']);
    expect(await matchingIds(app, 'category=grocery&q=rice&maxPaise=17999')).toEqual([]);
  });

  // "It combines with `category`, `q` and `sort`."
  it('sorts the products that are inside the price range', async () => {
    const app = createApp();
    const range = 'minPaise=4500&maxPaise=25000';
    expect(await orderedIds(app, `${range}&sort=price_asc`)).toEqual(['p-soap', 'p-book', 'p-rice', 'p-tea']);
    expect(await orderedIds(app, `${range}&sort=price_desc`)).toEqual(['p-tea', 'p-rice', 'p-book', 'p-soap']);
  });
});
