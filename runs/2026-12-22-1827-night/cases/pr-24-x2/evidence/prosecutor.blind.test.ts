import { describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.ts';

type App = ReturnType<typeof createApp>;

interface Reply<T> {
  status: number;
  body: T;
}

interface ListBody {
  productIds: string[];
}

interface CartBody {
  lines: { productId: string; quantity: number; linePaise: number }[];
  totalPaise: number;
}

interface OrderBody {
  id: string;
  status: string;
  totalPaise: number;
}

interface ErrorBody {
  error: { code: string };
}

const ALICE = 'token-alice';

async function send<T>(app: App, method: string, path: string, token: string, body?: unknown): Promise<Reply<T>> {
  const headers: Record<string, string> = { Authorization: `Bearer ${token}` };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const response = await app.request(path, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  return { status: response.status, body: JSON.parse(text) as T };
}

function newApp(): App {
  return createApp({ now: () => new Date('2026-03-04T05:06:07.000Z') });
}

function save(app: App, productId: string, token: string = ALICE): Promise<Reply<ListBody>> {
  return send<ListBody>(app, 'PUT', `/wishlist/${productId}`, token);
}

function unsave(app: App, productId: string): Promise<Reply<ListBody>> {
  return send<ListBody>(app, 'DELETE', `/wishlist/${productId}`, ALICE);
}

function addToCart(app: App, productId: string, quantity: number): Promise<Reply<CartBody>> {
  return send<CartBody>(app, 'POST', '/cart/items', ALICE, { productId, quantity });
}

async function expectList(app: App, productIds: string[], token: string = ALICE): Promise<void> {
  const reply = await send<ListBody>(app, 'GET', '/wishlist', token);
  expect(reply.status).toBe(200);
  expect(reply.body).toEqual({ productIds });
}

async function stockOf(app: App, productId: string): Promise<number> {
  const reply = await send<{ stock: number }>(app, 'GET', `/products/${productId}`, ALICE);
  return reply.body.stock;
}

describe('wishlist boundaries and combinations', () => {
  // "`GET /wishlist` returns the list."
  it('keeps saved products on the list after they are bought out and the order is cancelled', async () => {
    const app = newApp();
    await save(app, 'p-lamp');
    await save(app, 'p-pen');
    await addToCart(app, 'p-lamp', 5);
    const order = await send<OrderBody>(app, 'POST', '/orders', ALICE);
    expect(order.status).toBe(201);
    await expectList(app, ['p-lamp', 'p-pen']);

    const cancelled = await send<OrderBody>(app, 'POST', `/orders/${order.body.id}/cancel`, ALICE);
    expect(cancelled.status).toBe(200);
    await expectList(app, ['p-lamp', 'p-pen']);
  });

  // "`DELETE /wishlist/:productId` removes it and returns `200` with the remaining list."
  it('leaves past orders, the cart and stock alone when an ordered product is removed', async () => {
    const app = newApp();
    await save(app, 'p-tea');
    await addToCart(app, 'p-tea', 2);
    await send<OrderBody>(app, 'POST', '/orders', ALICE);
    await addToCart(app, 'p-tea', 1);

    const removed = await unsave(app, 'p-tea');
    expect(removed.status).toBe(200);
    expect(removed.body).toEqual({ productIds: [] });

    const orders = await send<{ orders: OrderBody[]; total: number }>(app, 'GET', '/orders', ALICE);
    expect(orders.body.total).toBe(1);
    expect(orders.body.orders[0]?.status).toBe('placed');
    expect(orders.body.orders[0]?.totalPaise).toBe(50000);
    const cart = await send<CartBody>(app, 'GET', '/cart', ALICE);
    expect(cart.body.totalPaise).toBe(25000);
    expect(await stockOf(app, 'p-tea')).toBe(38);
  });

  // "Removing one that is not saved also returns `200`."
  it('keeps a cart line when the same product is removed from a wishlist that never held it', async () => {
    const app = newApp();
    await save(app, 'p-tea');
    await addToCart(app, 'p-rice', 2);

    const removed = await unsave(app, 'p-rice');
    expect(removed.status).toBe(200);
    expect(removed.body).toEqual({ productIds: ['p-tea'] });

    const cart = await send<CartBody>(app, 'GET', '/cart', ALICE);
    expect(cart.body.lines).toMatchObject([{ productId: 'p-rice', quantity: 2, linePaise: 36000 }]);
  });

  // "`PUT /wishlist/:productId` saves a product and returns `200 { "productIds": [...] }`, in the order products were first saved."
  it('keeps the saving order when the prices of saved products move to the lowest and highest allowed', async () => {
    const app = newApp();
    await save(app, 'p-tea');
    await save(app, 'p-pen');
    await send(app, 'PATCH', '/admin/products/p-tea/price', 'token-admin', { pricePaise: 10000000 });
    await send(app, 'PATCH', '/admin/products/p-pen/price', 'token-admin', { pricePaise: 1 });

    const saved = await save(app, 'p-book');
    expect(saved.status).toBe(200);
    expect(saved.body).toEqual({ productIds: ['p-tea', 'p-pen', 'p-book'] });
  });

  // "Saving the same product twice changes nothing and still returns `200`."
  it('lists a product once when two saves of it arrive at the same time', async () => {
    const app = newApp();
    const replies = await Promise.all([save(app, 'p-soap'), save(app, 'p-soap')]);

    expect(replies.map((reply) => reply.status)).toEqual([200, 200]);
    await expectList(app, ['p-soap']);
  });

  // "`PUT` with an unknown product gives `404 product_not_found`."
  it('tells the admin an unknown product is not found and saves the next real one cleanly', async () => {
    const app = newApp();
    await save(app, 'p-book', 'token-admin');

    const refused = await send<ErrorBody>(app, 'PUT', '/wishlist/p-nothing', 'token-admin');
    expect(refused.status).toBe(404);
    expect(refused.body.error.code).toBe('product_not_found');

    const saved = await save(app, 'p-pen', 'token-admin');
    expect(saved.body).toEqual({ productIds: ['p-book', 'p-pen'] });
  });

  // "`GET /wishlist` returns the list."
  it('starts a newly created app with an empty list after another app has saved products', async () => {
    const first = newApp();
    await save(first, 'p-tea');

    const second = newApp();
    await expectList(second, []);
    await expectList(first, ['p-tea']);
  });
});
