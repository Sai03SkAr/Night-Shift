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

interface ProductBody {
  stock: number;
}

interface ErrorBody {
  error: { code: string };
}

const ALICE = 'token-alice';
const BOB = 'token-bob';
const ADMIN = 'token-admin';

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

function save(app: App, token: string, productId: string): Promise<Reply<ListBody>> {
  return send<ListBody>(app, 'PUT', `/wishlist/${productId}`, token);
}

function unsave(app: App, token: string, productId: string): Promise<Reply<ListBody>> {
  return send<ListBody>(app, 'DELETE', `/wishlist/${productId}`, token);
}

async function saveInOrder(app: App, token: string, productIds: string[]): Promise<void> {
  for (const productId of productIds) {
    const reply = await save(app, token, productId);
    expect(reply.status).toBe(200);
  }
}

async function expectList(app: App, token: string, productIds: string[]): Promise<void> {
  const reply = await send<ListBody>(app, 'GET', '/wishlist', token);
  expect(reply.status).toBe(200);
  expect(reply.body).toEqual({ productIds });
}

async function addToCart(app: App, token: string, productId: string, quantity: number): Promise<void> {
  const reply = await send<CartBody>(app, 'POST', '/cart/items', token, { productId, quantity });
  expect(reply.status).toBe(200);
}

async function expectStock(app: App, productId: string, stock: number): Promise<void> {
  const reply = await send<ProductBody>(app, 'GET', `/products/${productId}`, ALICE);
  expect(reply.status).toBe(200);
  expect(reply.body.stock).toBe(stock);
}

describe('wishlist cross-examination', () => {
  // "Saving the same product twice changes nothing and still returns `200`."
  it('leaves the cart, the stock and another list alone when a product in the cart is saved again', async () => {
    const app = createApp();
    await saveInOrder(app, ALICE, ['p-pen', 'p-tea']);
    await saveInOrder(app, BOB, ['p-tea', 'p-pen']);
    await addToCart(app, ALICE, 'p-pen', 2);

    const again = await save(app, ALICE, 'p-pen');

    expect(again.status).toBe(200);
    expect(again.body).toEqual({ productIds: ['p-pen', 'p-tea'] });
    const cart = await send<CartBody>(app, 'GET', '/cart', ALICE);
    expect(cart.body.lines).toMatchObject([{ productId: 'p-pen', quantity: 2, linePaise: 4000 }]);
    expect(cart.body.totalPaise).toBe(4000);
    await expectStock(app, 'p-pen', 200);
    await expectList(app, BOB, ['p-tea', 'p-pen']);
  });

  // "Saving the same product twice changes nothing and still returns `200`."
  it('accepts a second save of a saved product that has since sold out', async () => {
    const app = createApp();
    await saveInOrder(app, ALICE, ['p-lamp', 'p-book']);
    await addToCart(app, BOB, 'p-lamp', 5);
    const order = await send<{ status: string }>(app, 'POST', '/orders', BOB);
    expect(order.status).toBe(201);

    const again = await save(app, ALICE, 'p-lamp');

    expect(again.status).toBe(200);
    expect(again.body).toEqual({ productIds: ['p-lamp', 'p-book'] });
    await expectStock(app, 'p-lamp', 0);
  });

  // "`DELETE /wishlist/:productId` removes it and returns `200` with the remaining list."
  it('keeps the middle four in saving order when the first and last of all six are removed', async () => {
    const app = createApp();
    await saveInOrder(app, ALICE, ['p-book', 'p-tea', 'p-pen', 'p-lamp', 'p-rice', 'p-soap']);

    const withoutFirst = await unsave(app, ALICE, 'p-book');
    const withoutLast = await unsave(app, ALICE, 'p-soap');

    expect(withoutFirst.status).toBe(200);
    expect(withoutFirst.body).toEqual({ productIds: ['p-tea', 'p-pen', 'p-lamp', 'p-rice', 'p-soap'] });
    expect(withoutLast.status).toBe(200);
    expect(withoutLast.body).toEqual({ productIds: ['p-tea', 'p-pen', 'p-lamp', 'p-rice'] });
    await expectList(app, ALICE, ['p-tea', 'p-pen', 'p-lamp', 'p-rice']);
  });

  // "Removing one that is not saved also returns `200`."
  it('answers 200 when two removals of the same saved product arrive at the same time', async () => {
    const app = createApp();
    await saveInOrder(app, ALICE, ['p-tea', 'p-rice', 'p-soap']);

    const replies = await Promise.all([unsave(app, ALICE, 'p-rice'), unsave(app, ALICE, 'p-rice')]);

    expect(replies.map((reply) => reply.status)).toEqual([200, 200]);
    await expectList(app, ALICE, ['p-tea', 'p-soap']);
  });

  // "Removing one that is not saved also returns `200`."
  it('answers 200 and keeps the list when the product to remove is not in the shop', async () => {
    const app = createApp();
    await saveInOrder(app, BOB, ['p-soap', 'p-book']);

    const reply = await unsave(app, BOB, 'p-ghost');

    expect(reply.status).toBe(200);
    await expectList(app, BOB, ['p-soap', 'p-book']);
  });

  // "Each user sees only their own."
  it('keeps a customer list whole when the admin saves and removes the same product', async () => {
    const app = createApp();
    await saveInOrder(app, ALICE, ['p-lamp', 'p-pen']);
    await saveInOrder(app, ADMIN, ['p-lamp']);

    const removed = await unsave(app, ADMIN, 'p-lamp');

    expect(removed.status).toBe(200);
    expect(removed.body).toEqual({ productIds: [] });
    await expectList(app, ALICE, ['p-lamp', 'p-pen']);
    await expectList(app, BOB, []);
  });

  // "`PUT` with an unknown product gives `404 product_not_found`."
  it('changes no cart, stock or other list when an unknown product is refused', async () => {
    const app = createApp();
    await saveInOrder(app, BOB, ['p-soap']);
    await addToCart(app, ALICE, 'p-tea', 1);

    const reply = await send<ErrorBody>(app, 'PUT', '/wishlist/p-ghost', ALICE);

    expect(reply.status).toBe(404);
    expect(reply.body.error.code).toBe('product_not_found');
    const cart = await send<CartBody>(app, 'GET', '/cart', ALICE);
    expect(cart.body.totalPaise).toBe(25000);
    await expectStock(app, 'p-tea', 40);
    await expectList(app, ALICE, []);
    await expectList(app, BOB, ['p-soap']);
  });
});
