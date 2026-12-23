import { describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.ts';

type App = ReturnType<typeof createApp>;

interface Reply<T> {
  status: number;
  body: T;
}

interface ProductBody {
  id: string;
  name: string;
  category: string;
  pricePaise: number;
  stock: number;
}

interface CartBody {
  lines: { productId: string; quantity: number; unitPaise: number; linePaise: number }[];
  subtotalPaise: number;
  discountPaise: number;
  totalPaise: number;
  coupon: string | null;
}

interface ErrorBody {
  error: { code: string };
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

function reprice<T = ProductBody>(app: App, productId: string, body: unknown): Promise<Reply<T>> {
  return send<T>(app, 'PATCH', `/admin/products/${productId}/price`, 'token-admin', body);
}

async function setPrice(app: App, productId: string, pricePaise: number): Promise<void> {
  const reply = await reprice(app, productId, { pricePaise });
  expect(reply.status).toBe(200);
  expect(reply.body.pricePaise).toBe(pricePaise);
}

async function addItem(app: App, token: string, productId: string, quantity: number): Promise<void> {
  const reply = await send(app, 'POST', '/cart/items', token, { productId, quantity });
  expect(reply.status).toBe(200);
}

function applyCoupon<T = CartBody>(app: App, token: string, code: string): Promise<Reply<T>> {
  return send<T>(app, 'POST', '/cart/coupon', token, { code });
}

async function readCart(app: App, token: string): Promise<CartBody> {
  const reply = await send<CartBody>(app, 'GET', '/cart', token);
  expect(reply.status).toBe(200);
  return reply.body;
}

function totalsOf(cart: CartBody): number[] {
  return [cart.subtotalPaise, cart.discountPaise, cart.totalPaise];
}

describe('admin price change, cross-examination', () => {
  // "`PATCH /admin/products/:id/price` with `{ "pricePaise": n }` sets the price and returns `200` with the product."
  it('returns the unchanged product when the admin sets the price it already has', async () => {
    const reply = await reprice(createApp(), 'p-tea', { pricePaise: 25000 });
    expect(reply.status).toBe(200);
    expect(reply.body).toEqual({ id: 'p-tea', name: 'Assam Tea', category: 'grocery', pricePaise: 25000, stock: 40 });
  });

  // "`PATCH /admin/products/:id/price` with `{ "pricePaise": n }` sets the price and returns `200` with the product."
  it('keeps the same stock limit on cart additions after a product is repriced', async () => {
    const app = createApp();
    const changed = await reprice(app, 'p-lamp', { pricePaise: 1 });
    expect(changed.status).toBe(200);
    expect(changed.body.stock).toBe(5);
    const tooMany = await send<ErrorBody>(app, 'POST', '/cart/items', 'token-alice', { productId: 'p-lamp', quantity: 6 });
    expect(tooMany.status).toBe(409);
    expect(tooMany.body.error.code).toBe('out_of_stock');
    await addItem(app, 'token-alice', 'p-lamp', 5);
    expect((await readCart(app, 'token-alice')).totalPaise).toBe(5);
  });

  // "`pricePaise` is an integer from 1 to 10000000."
  it('computes an exact discounted order at the highest price and largest line quantity', async () => {
    const app = createApp();
    await addItem(app, 'token-bob', 'p-pen', 50);
    expect((await applyCoupon(app, 'token-bob', 'WELCOME10')).status).toBe(200);
    await setPrice(app, 'p-pen', 10000000);
    expect(totalsOf(await readCart(app, 'token-bob'))).toEqual([500000000, 50000000, 450000000]);
    const order = await send<CartBody>(app, 'POST', '/orders', 'token-bob');
    expect(order.status).toBe(201);
    expect(totalsOf(order.body)).toEqual([500000000, 50000000, 450000000]);
  });

  // "`pricePaise` is an integer from 1 to 10000000."
  it('rounds the percentage discount down to nothing at the lowest price', async () => {
    const app = createApp();
    await addItem(app, 'token-alice', 'p-pen', 3);
    expect((await applyCoupon(app, 'token-alice', 'WELCOME10')).status).toBe(200);
    await setPrice(app, 'p-pen', 1);
    expect(totalsOf(await readCart(app, 'token-alice'))).toEqual([3, 0, 3]);
  });

  // "Otherwise `422 invalid_input`."
  it('reports a bad price before an unknown product to an admin', async () => {
    const app = createApp();
    const bodies: unknown[] = [{ pricePaise: 0 }, { pricePaise: 10000001 }, {}, []];
    for (const body of bodies) {
      const reply = await reprice<ErrorBody>(app, 'p-missing', body);
      expect(reply.status).toBe(422);
      expect(reply.body.error.code).toBe('invalid_input');
    }
  });

  // "Carts show the new price straight away."
  it('shows the new price in the cart belonging to the admin', async () => {
    const app = createApp();
    await addItem(app, 'token-admin', 'p-book', 2);
    await setPrice(app, 'p-book', 12345);
    const cart = await readCart(app, 'token-admin');
    expect(cart.lines).toMatchObject([{ productId: 'p-book', quantity: 2, unitPaise: 12345, linePaise: 24690 }]);
    expect(cart.totalPaise).toBe(24690);
  });

  // "Carts show the new price straight away."
  it('reprices only the matching line of a mixed cart and keeps the line order', async () => {
    const app = createApp();
    await addItem(app, 'token-bob', 'p-soap', 3);
    await addItem(app, 'token-bob', 'p-tea', 2);
    await addItem(app, 'token-bob', 'p-pen', 5);
    await setPrice(app, 'p-tea', 30001);
    const cart = await readCart(app, 'token-bob');
    expect(cart.lines).toMatchObject([
      { productId: 'p-soap', quantity: 3, unitPaise: 4500, linePaise: 13500 },
      { productId: 'p-tea', quantity: 2, unitPaise: 30001, linePaise: 60002 },
      { productId: 'p-pen', quantity: 5, unitPaise: 2000, linePaise: 10000 },
    ]);
    expect(cart.totalPaise).toBe(83502);
  });

  // "Carts show the new price straight away."
  it('judges a newly applied flat coupon against the new price on both sides of the minimum', async () => {
    const app = createApp();
    await addItem(app, 'token-alice', 'p-tea', 1);
    await setPrice(app, 'p-tea', 99999);
    const refused = await applyCoupon<ErrorBody>(app, 'token-alice', 'FLAT200');
    expect(refused.status).toBe(409);
    expect(refused.body.error.code).toBe('coupon_minimum');
    await setPrice(app, 'p-tea', 100000);
    const applied = await applyCoupon(app, 'token-alice', 'FLAT200');
    expect(applied.status).toBe(200);
    expect(totalsOf(applied.body)).toEqual([100000, 20000, 80000]);
  });

  // "Orders already placed keep the price they were placed at."
  it('keeps the flat discount of a placed order after a price cut below the coupon minimum', async () => {
    const app = createApp();
    await addItem(app, 'token-alice', 'p-lamp', 1);
    expect((await applyCoupon(app, 'token-alice', 'FLAT200')).status).toBe(200);
    expect((await send(app, 'POST', '/orders', 'token-alice')).status).toBe(201);
    await setPrice(app, 'p-lamp', 1000);
    for (const token of ['token-alice', 'token-admin']) {
      const order = await send<CartBody>(app, 'GET', '/orders/o-1', token);
      expect(order.status).toBe(200);
      expect(order.body.lines).toMatchObject([{ productId: 'p-lamp', unitPaise: 129900, linePaise: 129900 }]);
      expect(totalsOf(order.body)).toEqual([129900, 20000, 109900]);
    }
  });
});
