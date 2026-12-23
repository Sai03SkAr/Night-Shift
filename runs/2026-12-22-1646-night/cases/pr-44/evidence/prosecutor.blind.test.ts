import { describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.ts';

type App = ReturnType<typeof createApp>;

interface Reply<T> {
  status: number;
  body: T;
}

interface CartBody {
  lines: { productId: string; quantity: number; unitPaise: number; linePaise: number }[];
  subtotalPaise: number;
  totalPaise: number;
}

interface ReorderBody {
  added: string[];
  skipped: string[];
  cart: CartBody;
}

interface ErrorBody {
  error: { code: string };
}

type Item = [productId: string, quantity: number];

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

async function fillCart(app: App, token: string, items: Item[]): Promise<void> {
  for (const [productId, quantity] of items) {
    const added = await send<CartBody>(app, 'POST', '/cart/items', token, { productId, quantity });
    expect(added.status).toBe(200);
  }
}

async function placeOrder(app: App, items: Item[]): Promise<string> {
  await fillCart(app, ALICE, items);
  const order = await send<{ id: string }>(app, 'POST', '/orders', ALICE);
  expect(order.status).toBe(201);
  return order.body.id;
}

function reorder<T = ReorderBody>(app: App, orderId: string, token: string = ALICE): Promise<Reply<T>> {
  return send<T>(app, 'POST', `/orders/${orderId}/reorder`, token);
}

async function cartItems(app: App, token: string): Promise<Item[]> {
  const cart = await send<CartBody>(app, 'GET', '/cart', token);
  return itemsOf(cart.body);
}

function itemsOf(cart: CartBody): Item[] {
  return cart.lines.map((line): Item => [line.productId, line.quantity]);
}

async function stockOf(app: App, productId: string): Promise<number> {
  const product = await send<{ stock: number }>(app, 'GET', `/products/${productId}`, ALICE);
  return product.body.stock;
}

async function expectReorderRefused(token: string): Promise<void> {
  const app = createApp();
  const orderId = await placeOrder(app, [['p-tea', 2]]);
  await fillCart(app, token, [['p-pen', 1]]);

  const reply = await reorder<ErrorBody>(app, orderId, token);

  expect(reply.status).toBe(404);
  expect(reply.body.error.code).toBe('not_found');
  expect(await cartItems(app, token)).toEqual([['p-pen', 1]]);
  expect(await cartItems(app, ALICE)).toEqual([]);
  expect(await stockOf(app, 'p-tea')).toBe(38);
}

describe('reordering a past order', () => {
  // "`POST /orders/:id/reorder` adds the lines of a past order to the caller's cart and returns `200 { "added": [productId], "skipped": [productId], "cart": Cart }`."
  it('puts every line of a past order into the caller cart and reports them as added', async () => {
    const app = createApp();
    const orderId = await placeOrder(app, [['p-tea', 2], ['p-pen', 3]]);

    const reply = await reorder(app, orderId);

    expect(reply.status).toBe(200);
    expect(reply.body.added).toEqual(['p-tea', 'p-pen']);
    expect(reply.body.skipped).toEqual([]);
    expect(itemsOf(reply.body.cart)).toEqual([['p-tea', 2], ['p-pen', 3]]);
    expect(reply.body.cart.totalPaise).toBe(56000);
    expect(await cartItems(app, ALICE)).toEqual([['p-tea', 2], ['p-pen', 3]]);
    expect(await cartItems(app, BOB)).toEqual([]);
    expect(await stockOf(app, 'p-tea')).toBe(38);
    expect(await stockOf(app, 'p-pen')).toBe(197);
  });

  // "Quantities are added to lines already in the cart."
  it('adds the ordered quantity on top of a line already in the cart', async () => {
    const app = createApp();
    const orderId = await placeOrder(app, [['p-soap', 4]]);
    await fillCart(app, ALICE, [['p-soap', 3], ['p-book', 1]]);

    const reply = await reorder(app, orderId);

    expect(reply.status).toBe(200);
    expect(itemsOf(reply.body.cart)).toEqual([['p-soap', 7], ['p-book', 1]]);
    expect(reply.body.cart.totalPaise).toBe(41400);
  });

  // "A line that would push the cart line above the product's stock, or above 50, is skipped whole; the others are still added."
  it('adds a line that brings the cart line to exactly the remaining stock', async () => {
    const app = createApp();
    const orderId = await placeOrder(app, [['p-lamp', 2]]);
    await fillCart(app, ALICE, [['p-lamp', 1]]);

    const reply = await reorder(app, orderId);

    expect(reply.status).toBe(200);
    expect(reply.body.added).toEqual(['p-lamp']);
    expect(reply.body.skipped).toEqual([]);
    expect(itemsOf(reply.body.cart)).toEqual([['p-lamp', 3]]);
    expect(reply.body.cart.totalPaise).toBe(389700);
  });

  // "A line that would push the cart line above the product's stock, or above 50, is skipped whole; the others are still added."
  it('skips a whole line that would pass the remaining stock by one and still adds the next line', async () => {
    const app = createApp();
    const orderId = await placeOrder(app, [['p-lamp', 2], ['p-pen', 5]]);
    await fillCart(app, ALICE, [['p-lamp', 2]]);

    const reply = await reorder(app, orderId);

    expect(reply.status).toBe(200);
    expect(reply.body.added).toEqual(['p-pen']);
    expect(reply.body.skipped).toEqual(['p-lamp']);
    expect(itemsOf(reply.body.cart)).toEqual([['p-lamp', 2], ['p-pen', 5]]);
    expect(reply.body.cart.totalPaise).toBe(269800);
    expect(await stockOf(app, 'p-lamp')).toBe(3);
  });

  // "A line that would push the cart line above the product's stock, or above 50, is skipped whole; the others are still added."
  it('adds a line that brings the cart line to exactly 50', async () => {
    const app = createApp();
    const orderId = await placeOrder(app, [['p-pen', 30]]);
    await fillCart(app, ALICE, [['p-pen', 20]]);

    const reply = await reorder(app, orderId);

    expect(reply.status).toBe(200);
    expect(reply.body.added).toEqual(['p-pen']);
    expect(reply.body.skipped).toEqual([]);
    expect(itemsOf(reply.body.cart)).toEqual([['p-pen', 50]]);
    expect(reply.body.cart.totalPaise).toBe(100000);
  });

  // "A line that would push the cart line above the product's stock, or above 50, is skipped whole; the others are still added."
  it('skips a whole line that would make the cart line 51 and still adds the next line', async () => {
    const app = createApp();
    const orderId = await placeOrder(app, [['p-pen', 30], ['p-soap', 2]]);
    await fillCart(app, ALICE, [['p-pen', 21]]);

    const reply = await reorder(app, orderId);

    expect(reply.status).toBe(200);
    expect(reply.body.added).toEqual(['p-soap']);
    expect(reply.body.skipped).toEqual(['p-pen']);
    expect(itemsOf(reply.body.cart)).toEqual([['p-pen', 21], ['p-soap', 2]]);
    expect(reply.body.cart.totalPaise).toBe(51000);
  });

  // "`added` and `skipped` follow the order's line order."
  it('lists added and skipped products in the order the past order had them', async () => {
    const app = createApp();
    const orderId = await placeOrder(app, [['p-lamp', 3], ['p-pen', 1], ['p-rice', 13], ['p-soap', 2]]);

    const reply = await reorder(app, orderId);

    expect(reply.status).toBe(200);
    expect(reply.body.added).toEqual(['p-pen', 'p-soap']);
    expect(reply.body.skipped).toEqual(['p-lamp', 'p-rice']);
    expect(reply.body.cart.totalPaise).toBe(11000);
  });

  // "Current prices are used."
  it('prices the reordered line at the price set after the order was placed', async () => {
    const app = createApp();
    const orderId = await placeOrder(app, [['p-tea', 2]]);
    const repriced = await send<{ pricePaise: number }>(app, 'PATCH', '/admin/products/p-tea/price', ADMIN, {
      pricePaise: 30000,
    });
    expect(repriced.status).toBe(200);

    const reply = await reorder(app, orderId);

    expect(reply.status).toBe(200);
    expect(reply.body.cart.lines.map((line) => [line.unitPaise, line.linePaise])).toEqual([[30000, 60000]]);
    expect(reply.body.cart.subtotalPaise).toBe(60000);
    expect(reply.body.cart.totalPaise).toBe(60000);
    const past = await send<{ totalPaise: number }>(app, 'GET', `/orders/${orderId}`, ALICE);
    expect(past.body.totalPaise).toBe(50000);
  });

  // "Anyone else, admins included, gets `404 not_found`."
  it('refuses another customer as not found and leaves both carts alone', async () => {
    await expectReorderRefused(BOB);
  });

  // "Anyone else, admins included, gets `404 not_found`."
  it('refuses an admin as not found and leaves both carts alone', async () => {
    await expectReorderRefused(ADMIN);
  });
});
