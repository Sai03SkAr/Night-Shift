import { describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.ts';

type App = ReturnType<typeof createApp>;

interface Reply<T> {
  status: number;
  text: string;
  body: T;
}

interface Product {
  id: string;
  pricePaise: number;
  stock: number;
}

interface ListBody {
  products: Product[];
}

interface OrderBody {
  subtotalPaise: number;
  discountPaise: number;
  totalPaise: number;
}

interface ErrorBody {
  error: { code: string };
}

interface Extras {
  authorization?: string;
  body?: unknown;
}

const CHEAPEST_FIRST = ['p-pen', 'p-soap', 'p-book', 'p-rice', 'p-tea', 'p-lamp'];

async function send<T>(app: App, method: string, path: string, extras: Extras = {}): Promise<Reply<T>> {
  const headers: Record<string, string> = {};
  if (extras.authorization !== undefined) headers['Authorization'] = extras.authorization;
  if (extras.body !== undefined) headers['Content-Type'] = 'application/json';
  const response = await app.request(path, {
    method,
    headers,
    body: extras.body === undefined ? undefined : JSON.stringify(extras.body),
  });
  const text = await response.text();
  return { status: response.status, text, body: JSON.parse(text) as T };
}

function asAlice(body?: unknown): Extras {
  return { authorization: 'Bearer token-alice', body };
}

function expectError(reply: Reply<ErrorBody>, status: number, code: string): void {
  expect(reply.status).toBe(status);
  expect(reply.body.error.code).toBe(code);
}

describe('attacks on the sorted product listing', () => {
  // S3: "User text is never run as a query, path or code; it is only compared with known ids and codes, and unknown values give 404 or 422."
  it('matches no product for categories that almost name a real one while sorting', async () => {
    const app = createApp();
    const nearMisses = ['Home', 'home%20', '%20home', 'home%00', 'home%00grocery', 'home,grocery', 'hom%25', 'h.me'];
    for (const category of nearMisses) {
      const reply = await send<ListBody>(app, 'GET', `/products?category=${category}&sort=price_asc`);
      expect(reply.status).toBe(200);
      expect(reply.body.products).toEqual([]);
    }
  });

  // S3: "User text is never run as a query, path or code; it is only compared with known ids and codes, and unknown values give 404 or 422."
  it('does not let a sort query turn a path shaped product id into a match', async () => {
    const app = createApp();
    const paths = ['/products/price_asc', '/products/sort', '/products/p-tea%00', '/products/..%2Fcart', '/products/p-tea%3Fsort%3Dprice_asc'];
    for (const path of paths) {
      const reply = await send<ErrorBody>(app, 'GET', `${path}?sort=price_asc`);
      expectError(reply, 404, 'not_found');
    }
  });

  // S5: "Errors never reveal secrets, tokens or stack traces; unexpected failures return a fixed `internal_error` body."
  it('keeps the bearer token and stack trace out of a refused sort answer', async () => {
    const reply = await send<ErrorBody>(createApp(), 'GET', '/products?sort=bogus', { authorization: 'Bearer token-admin' });
    expectError(reply, 422, 'invalid_input');
    expect(reply.text).not.toContain('token-admin');
    expect(reply.body.error).not.toHaveProperty('stack');
    expect(reply.text).not.toContain('.ts:');
  });

  // S6: "Bad or huge input gets a 4xx (400, 413 or 422), never a crash or 5xx."
  it('serves the public sorted listing to callers with broken or huge credentials', async () => {
    const app = createApp();
    const credentials = ['Bearer', 'Bearer  token-alice', 'Basic !!!', 'Bearer __proto__', `Bearer ${'x'.repeat(5000)}`];
    for (const authorization of credentials) {
      const reply = await send<ListBody>(app, 'GET', '/products?sort=price_asc', { authorization });
      expect(reply.status).toBe(200);
      expect(reply.body.products.map((product) => product.id)).toEqual(CHEAPEST_FIRST);
    }
  });

  // S2: "Prices, totals and discounts are never taken from the client; they are recomputed on the server from seeded product prices and coupons."
  it('refuses to write prices through the sorted listing address', async () => {
    const app = createApp();
    const forged = { id: 'p-lamp', pricePaise: 1, products: [{ id: 'p-lamp', pricePaise: 1 }] };
    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
      const reply = await send<ErrorBody>(app, method, '/products?sort=price_asc', asAlice(forged));
      expectError(reply, 404, 'not_found');
    }
    const listing = await send<ListBody>(app, 'GET', '/products?sort=price_asc');
    expect(listing.body.products.map((product) => product.id)).toEqual(CHEAPEST_FIRST);
    expect(listing.body.products.map((product) => product.pricePaise)).toEqual([2000, 4500, 9900, 18000, 25000, 129900]);
  });

  // S2: "Prices, totals and discounts are never taken from the client; they are recomputed on the server from seeded product prices and coupons."
  it('charges seeded prices for a discounted order placed between sorted listings', async () => {
    const app = createApp();
    await send(app, 'GET', '/products?sort=price_desc&pricePaise=1');
    const forged = { productId: 'p-lamp', quantity: 1, unitPaise: 1, pricePaise: 1, totalPaise: 1 };
    const added = await send(app, 'POST', '/cart/items?sort=price_asc', asAlice(forged));
    expect(added.status).toBe(200);
    const coupon = await send(app, 'POST', '/cart/coupon', asAlice({ code: 'FLAT200', discountPaise: 129899 }));
    expect(coupon.status).toBe(200);
    const order = await send<OrderBody>(app, 'POST', '/orders?sort=price_asc', asAlice({ totalPaise: 1 }));
    expect(order.status).toBe(201);
    expect(order.body).toMatchObject({ subtotalPaise: 129900, discountPaise: 20000, totalPaise: 109900 });
    const listing = await send<ListBody>(app, 'GET', '/products?sort=price_desc');
    expect(listing.body.products[0]).toMatchObject({ id: 'p-lamp', pricePaise: 129900, stock: 4 });
  });
});
