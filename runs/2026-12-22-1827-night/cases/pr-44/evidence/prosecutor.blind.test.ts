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

async function fillCart(app: App, token: string, items: Item[]): Promise<void> {
  for (const [productId, quantity] of items) {
    const reply = await send<CartBody>(app, 'POST', '/cart/items', token, { productId, quantity });
    expect(reply.status).toBe(200);
  }
}

/** Alice places an order for the items and gets back its id. */
async function placeOrder(app: App, items: Item[]): Promise<string> {
  await fillCart(app, ALICE, items);
  const order = await send<{ id: string }>(app, 'POST', '/orders', ALICE);
  expect(order.status).toBe(201);
  return order.body.id;
}

function reorder<T = ReorderBody>(app: App, orderId: string, token: string): Promise<Reply<T>> {
  return send<T>(app, 'POST', `/orders/${orderId}/reorder`, token);
}

async function cartOf(app: App, token: string): Promise<CartBody> {
  const reply = await send<CartBody>(app, 'GET', '/cart', token);
  expect(reply.status).toBe(200);
  return reply.body;
}

function quantities(cart: CartBody): Item[] {
  return cart.lines.map((line): Item => [line.productId, line.quantity]);
}

async function stockOf(app: App, productId: string): Promise<number> {
  const reply = await send<{ stock: number }>(app, 'GET', `/products/${productId}`);
  expect(reply.status).toBe(200);
  return reply.body.stock;
}

/** Alice orders the items, puts `held` back in her cart, then reorders. */
async function reorderOnTopOf(items: Item[], held: Item[]): Promise<{ app: App; reply: Reply<ReorderBody> }> {
  const app = createApp();
  const orderId = await placeOrder(app, items);
  await fillCart(app, ALICE, held);
  const reply = await reorder(app, orderId, ALICE);
  expect(reply.status).toBe(200);
  return { app, reply };
}

describe('order the same things again', () => {
  // "`POST /orders/:id/reorder` adds the lines of a past order to the caller's cart and returns `200 { "added": [productId], "skipped": [productId], "cart": Cart }`."
  it('puts the lines of a past order into the caller cart and leaves stock and other carts alone', async () => {
    const app = createApp();
    const orderId = await placeOrder(app, [['p-tea', 2], ['p-pen', 3]]);
    await fillCart(app, BOB, [['p-soap', 1]]);

    const reply = await reorder(app, orderId, ALICE);

    expect(reply.status).toBe(200);
    expect(reply.body.added).toEqual(['p-tea', 'p-pen']);
    expect(reply.body.skipped).toEqual([]);
    expect(quantities(reply.body.cart)).toEqual([['p-tea', 2], ['p-pen', 3]]);
    expect(reply.body.cart.totalPaise).toBe(56000);
    expect(await cartOf(app, ALICE)).toEqual(reply.body.cart);
    expect(quantities(await cartOf(app, BOB))).toEqual([['p-soap', 1]]);
    expect(await stockOf(app, 'p-tea')).toBe(38);
    expect(await stockOf(app, 'p-pen')).toBe(197);
  });

  // "Quantities are added to lines already in the cart."
  it('adds the ordered quantity to a line already in the cart and keeps unrelated lines', async () => {
    const { reply } = await reorderOnTopOf([['p-soap', 3]], [['p-soap', 2], ['p-book', 1]]);

    expect(quantities(reply.body.cart)).toEqual([['p-soap', 5], ['p-book', 1]]);
    expect(reply.body.cart.totalPaise).toBe(32400);
  });

  // "A line that would push the cart line above the product's stock, or above 50, is skipped whole; the others are still added."
  it('adds a line that brings the cart line exactly up to the remaining stock', async () => {
    const { app, reply } = await reorderOnTopOf([['p-lamp', 2], ['p-pen', 1]], [['p-lamp', 1]]);

    expect(reply.body.added).toEqual(['p-lamp', 'p-pen']);
    expect(reply.body.skipped).toEqual([]);
    expect(quantities(reply.body.cart)).toEqual([['p-lamp', 3], ['p-pen', 1]]);
    expect(await stockOf(app, 'p-lamp')).toBe(3);
  });

  // "A line that would push the cart line above the product's stock, or above 50, is skipped whole; the others are still added."
  it('skips the whole line that would be one above the remaining stock and still adds the rest', async () => {
    const { app, reply } = await reorderOnTopOf([['p-lamp', 2], ['p-pen', 1]], [['p-lamp', 2]]);

    expect(reply.body.added).toEqual(['p-pen']);
    expect(reply.body.skipped).toEqual(['p-lamp']);
    expect(quantities(reply.body.cart)).toEqual([['p-lamp', 2], ['p-pen', 1]]);
    expect(reply.body.cart.totalPaise).toBe(261800);
    expect(await stockOf(app, 'p-lamp')).toBe(3);
  });

  // "A line that would push the cart line above the product's stock, or above 50, is skipped whole; the others are still added."
  it('adds a line that brings the cart line to exactly 50', async () => {
    const { reply } = await reorderOnTopOf([['p-pen', 20], ['p-soap', 1]], [['p-pen', 30]]);

    expect(reply.body.added).toEqual(['p-pen', 'p-soap']);
    expect(reply.body.skipped).toEqual([]);
    expect(quantities(reply.body.cart)).toEqual([['p-pen', 50], ['p-soap', 1]]);
    expect(reply.body.cart.totalPaise).toBe(104500);
  });

  // "A line that would push the cart line above the product's stock, or above 50, is skipped whole; the others are still added."
  it('skips the whole line that would make the cart line 51 and still adds the rest', async () => {
    const { reply } = await reorderOnTopOf([['p-pen', 20], ['p-soap', 1]], [['p-pen', 31]]);

    expect(reply.body.added).toEqual(['p-soap']);
    expect(reply.body.skipped).toEqual(['p-pen']);
    expect(quantities(reply.body.cart)).toEqual([['p-pen', 31], ['p-soap', 1]]);
    expect(reply.body.cart.totalPaise).toBe(66500);
  });

  // "A line that would push the cart line above the product's stock, or above 50, is skipped whole; the others are still added."
  it('skips an ordered line of more than 50 even when the cart does not hold that product', async () => {
    const { reply } = await reorderOnTopOf([['p-pen', 30], ['p-pen', 30], ['p-soap', 1]], []);

    expect(reply.body.added).toEqual(['p-soap']);
    expect(reply.body.skipped).toEqual(['p-pen']);
    expect(quantities(reply.body.cart)).toEqual([['p-soap', 1]]);
  });

  // "`added` and `skipped` follow the order's line order."
  it('lists added and skipped products in the order of the past order lines', async () => {
    const items: Item[] = [['p-pen', 2], ['p-tea', 30], ['p-soap', 1], ['p-lamp', 3], ['p-book', 1], ['p-rice', 20]];
    const { reply } = await reorderOnTopOf(items, []);

    expect(reply.body.added).toEqual(['p-pen', 'p-soap', 'p-book']);
    expect(reply.body.skipped).toEqual(['p-tea', 'p-lamp', 'p-rice']);
  });

  // "Current prices are used."
  it('prices the reordered lines at the current price rather than the price paid', async () => {
    const app = createApp();
    const orderId = await placeOrder(app, [['p-tea', 2]]);
    const repriced = await send(app, 'PATCH', '/admin/products/p-tea/price', ADMIN, { pricePaise: 30000 });
    expect(repriced.status).toBe(200);

    const reply = await reorder(app, orderId, ALICE);

    expect(reply.status).toBe(200);
    expect(reply.body.cart.lines).toMatchObject([{ productId: 'p-tea', unitPaise: 30000, linePaise: 60000 }]);
    expect(reply.body.cart.subtotalPaise).toBe(60000);
    expect(reply.body.cart.totalPaise).toBe(60000);
  });

  // "Anyone else, admins included, gets `404 not_found`."
  it('answers another customer and an admin with not found and changes no cart or stock', async () => {
    const app = createApp();
    const orderId = await placeOrder(app, [['p-tea', 2]]);
    await fillCart(app, ALICE, [['p-pen', 1]]);
    await fillCart(app, BOB, [['p-soap', 1]]);

    for (const token of [BOB, ADMIN]) {
      const reply = await reorder<ErrorBody>(app, orderId, token);
      expect(reply.status).toBe(404);
      expect(reply.body.error.code).toBe('not_found');
    }

    expect(quantities(await cartOf(app, ALICE))).toEqual([['p-pen', 1]]);
    expect(quantities(await cartOf(app, BOB))).toEqual([['p-soap', 1]]);
    expect(quantities(await cartOf(app, ADMIN))).toEqual([]);
    expect(await stockOf(app, 'p-tea')).toBe(38);
  });
});
