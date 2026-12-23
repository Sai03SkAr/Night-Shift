import { describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.ts';

type App = ReturnType<typeof createApp>;

interface Reply<T> {
  status: number;
  body: T;
}

interface OrderBody {
  id: string;
  status: string;
  note: string | null;
  totalPaise: number;
}

interface OrderListBody {
  orders: OrderBody[];
  total: number;
}

interface CartBody {
  lines: { productId: string; quantity: number }[];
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

async function addTea(app: App, token: string, quantity: number): Promise<void> {
  const added = await send<CartBody>(app, 'POST', '/cart/items', token, { productId: 'p-tea', quantity });
  expect(added.status).toBe(200);
}

// Puts two teas (2 x 25000 = 50000 paise) in Alice's cart, then places the order.
async function orderTea(app: App, body?: unknown): Promise<Reply<OrderBody>> {
  await addTea(app, 'token-alice', 2);
  return send<OrderBody>(app, 'POST', '/orders', 'token-alice', body);
}

async function teaStock(app: App): Promise<number> {
  const product = await send<{ stock: number }>(app, 'GET', '/products/p-tea');
  return product.body.stock;
}

async function readCart(app: App, token: string): Promise<CartBody> {
  const cart = await send<CartBody>(app, 'GET', '/cart', token);
  return cart.body;
}

async function expectRefusedAndUntouched(app: App, body: unknown): Promise<void> {
  const cartBefore = await readCart(app, 'token-alice');
  const refused = await send<ErrorBody>(app, 'POST', '/orders', 'token-alice', body);
  expect(refused.status).toBe(422);
  expect(refused.body.error.code).toBe('invalid_input');
  const list = await send<OrderListBody>(app, 'GET', '/orders', 'token-alice');
  expect(list.body.total).toBe(0);
  expect(list.body.orders).toEqual([]);
  expect(await readCart(app, 'token-alice')).toEqual(cartBefore);
  expect(await teaStock(app)).toBe(40);
}

async function expectNullNote(body?: unknown): Promise<void> {
  const app = createApp();
  const placed = await orderTea(app, body);
  expect(placed.status).toBe(201);
  expect(placed.body.note).toBeNull();
  const stored = await send<OrderBody>(app, 'GET', '/orders/o-1', 'token-alice');
  expect(stored.body.note).toBeNull();
}

describe('delivery note on orders', () => {
  // "`POST /orders` accepts an optional JSON body `{ "note": "..." }`."
  it('places an order with a note and leaves totals, stock and carts behaving as before', async () => {
    const app = createApp();
    await addTea(app, 'token-bob', 1);
    const placed = await orderTea(app, { note: 'Ring the bell' });
    expect(placed.status).toBe(201);
    expect(placed.body.id).toBe('o-1');
    expect(placed.body.status).toBe('placed');
    expect(placed.body.totalPaise).toBe(50000);
    expect(await teaStock(app)).toBe(38);
    expect((await readCart(app, 'token-alice')).lines).toEqual([]);
    const bobCart = await readCart(app, 'token-bob');
    expect(bobCart.totalPaise).toBe(25000);
  });

  // "The note is trimmed and stored on the order as `note`."
  it('trims the ends of a note and keeps the spacing inside it', async () => {
    const app = createApp();
    const placed = await orderTea(app, { note: ' \n\t Leave at  the door \t\n ' });
    expect(placed.status).toBe(201);
    expect(placed.body.note).toBe('Leave at  the door');
    const stored = await send<OrderBody>(app, 'GET', '/orders/o-1', 'token-alice');
    expect(stored.body.note).toBe('Leave at  the door');
  });

  // "A note longer than 200 characters after trimming gives `422 invalid_input`; no order is created and the cart is kept."
  it('refuses a note of 201 characters and keeps the cart, coupon and stock', async () => {
    const app = createApp();
    await addTea(app, 'token-alice', 2);
    const coupon = await send<CartBody>(app, 'POST', '/cart/coupon', 'token-alice', { code: 'WELCOME10' });
    expect(coupon.status).toBe(200);
    await expectRefusedAndUntouched(app, { note: 'a'.repeat(201) });
    const cart = await readCart(app, 'token-alice');
    expect(cart.coupon).toBe('WELCOME10');
    expect(cart.subtotalPaise).toBe(50000);
    expect(cart.discountPaise).toBe(5000);
    expect(cart.totalPaise).toBe(45000);
  });

  // "Exactly 200 is allowed."
  it('accepts a note that is exactly 200 characters once its surrounding spaces are removed', async () => {
    const app = createApp();
    const placed = await orderTea(app, { note: `     ${'b'.repeat(200)}     ` });
    expect(placed.status).toBe(201);
    expect(placed.body.note).toBe('b'.repeat(200));
  });

  // "No body, no `note`, or a note that is empty after trimming stores `null`."
  it('stores null when the request has no body or no note field', async () => {
    await expectNullNote();
    await expectNullNote({});
    await expectNullNote({ giftWrap: true });
  });

  // "No body, no `note`, or a note that is empty after trimming stores `null`."
  it('stores null when the note is empty or only whitespace', async () => {
    await expectNullNote({ note: '' });
    await expectNullNote({ note: '     ' });
    await expectNullNote({ note: ' \n\t ' });
  });

  // "A `note` that is not a string gives `422 invalid_input`."
  it('refuses a note that is a number, boolean, list, object or null', async () => {
    for (const note of [42, 0, false, true, ['ring'], { text: 'ring' }, null]) {
      const app = createApp();
      await addTea(app, 'token-alice', 2);
      await expectRefusedAndUntouched(app, { note });
    }
  });

  // "`note` appears in `POST /orders`, `GET /orders` and `GET /orders/:id`."
  it('shows each order its own note to its owner and hides it from another customer', async () => {
    const app = createApp();
    const first = await orderTea(app, { note: 'First note' });
    const second = await orderTea(app, { note: 'Second note' });
    expect(first.body.note).toBe('First note');
    expect(second.body.note).toBe('Second note');

    const list = await send<OrderListBody>(app, 'GET', '/orders', 'token-alice');
    expect(list.status).toBe(200);
    expect(list.body.orders.map((order) => order.note)).toEqual(['First note', 'Second note']);
    const single = await send<OrderBody>(app, 'GET', '/orders/o-2', 'token-alice');
    expect(single.status).toBe(200);
    expect(single.body.note).toBe('Second note');

    const bobList = await send<OrderListBody>(app, 'GET', '/orders', 'token-bob');
    expect(bobList.body.orders).toEqual([]);
    const bobRead = await send<ErrorBody>(app, 'GET', '/orders/o-1', 'token-bob');
    expect(bobRead.status).toBe(404);
    expect(bobRead.body.error.code).toBe('not_found');
  });
});
