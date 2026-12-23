import { describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.ts';

type App = ReturnType<typeof createApp>;

interface Reply<T> {
  status: number;
  body: T;
}

interface ErrorBody {
  error: { code: string };
}

interface ProductsBody {
  products: { id: string; pricePaise: number; stock: number }[];
}

interface OrderBody {
  subtotalPaise: number;
  discountPaise: number;
  totalPaise: number;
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

async function expectNotFound(app: App, method: string, path: string, body?: unknown): Promise<void> {
  const reply = await send<ErrorBody>(app, method, path, 'token-alice', body);
  expect(reply.status).toBe(404);
  expect(reply.body.error.code).toBe('not_found');
}

describe('blind attacks on the product category filter', () => {
  // S3: "User text is never run as a query, path or code; it is only compared with known ids and codes, and unknown values give 404 or 422."
  it('does not let category text in the path reach the filter or a product', async () => {
    const app = createApp();
    await expectNotFound(app, 'GET', '/products/home');
    await expectNotFound(app, 'GET', '/products/category?category=home');
    await expectNotFound(app, 'GET', '/products%3Fcategory=home');
  });

  // S2: "Prices, totals and discounts are never taken from the client; they are recomputed on the server from seeded product prices and coupons."
  it('refuses to write products through the filtered catalogue address', async () => {
    const app = createApp();
    const forged = { id: 'p-lamp', category: 'home', pricePaise: 1, stock: 999 };
    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
      await expectNotFound(app, method, '/products?category=home', forged);
    }
    const listed = await send<ProductsBody>(app, 'GET', '/products?category=home');
    expect(listed.status).toBe(200);
    expect(listed.body.products.map(({ id, pricePaise, stock }) => [id, pricePaise, stock])).toEqual([
      ['p-soap', 4500, 100],
      ['p-lamp', 129900, 5],
    ]);
  });

  // S2: "Prices, totals and discounts are never taken from the client; they are recomputed on the server from seeded product prices and coupons."
  it('charges the full seeded total after a filter request that asks for a discount and a coupon', async () => {
    const app = createApp();
    const query = 'category=home&coupon=WELCOME10&code=WELCOME10&discountPaise=129900&totalPaise=0';
    const listed = await send<ProductsBody>(app, 'GET', `/products?${query}`, 'token-alice');
    expect(listed.status).toBe(200);
    const added = await send<OrderBody>(app, 'POST', '/cart/items', 'token-alice', { productId: 'p-lamp', quantity: 1 });
    expect(added.status).toBe(200);
    const order = await send<OrderBody>(app, 'POST', '/orders', 'token-alice');
    expect(order.status).toBe(201);
    expect(order.body).toMatchObject({ subtotalPaise: 129900, discountPaise: 0, totalPaise: 129900 });
  });
});
