import { describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.ts';

type App = ReturnType<typeof createApp>;

interface Reply<T> {
  status: number;
  body: T;
}

interface OrderBody {
  id: string;
  customer: string;
  status: string;
  note: string | null;
  subtotalPaise: number;
  discountPaise: number;
  totalPaise: number;
}

interface OrderList {
  orders: OrderBody[];
  total: number;
}

interface CartBody {
  lines: { productId: string; quantity: number; linePaise: number }[];
  subtotalPaise: number;
  discountPaise: number;
  totalPaise: number;
  coupon: string | null;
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

async function addToCart(app: App, token: string, productId: string, quantity: number): Promise<void> {
  const added = await send<CartBody>(app, 'POST', '/cart/items', token, { productId, quantity });
  expect(added.status).toBe(200);
}

async function appWithPens(): Promise<App> {
  const app = createApp();
  await addToCart(app, ALICE, 'p-pen', 1);
  return app;
}

function placeOrder<T = OrderBody>(app: App, token: string, body?: unknown): Promise<Reply<T>> {
  return send<T>(app, 'POST', '/orders', token, body);
}

async function expectStoredNote(app: App, reply: Reply<OrderBody>, note: string | null): Promise<void> {
  expect(reply.status).toBe(201);
  expect(reply.body.note).toBe(note);
  const stored = await send<OrderBody>(app, 'GET', `/orders/${reply.body.id}`, ALICE);
  expect(stored.status).toBe(200);
  expect(stored.body.note).toBe(note);
}

async function expectNullNoteFor(body?: unknown): Promise<void> {
  const app = await appWithPens();
  const reply = await placeOrder(app, ALICE, body);
  await expectStoredNote(app, reply, null);
}

async function expectInvalidAndNoOrder(app: App, note: unknown): Promise<void> {
  const reply = await placeOrder<ErrorBody>(app, ALICE, { note });
  expect(reply.status).toBe(422);
  expect(reply.body.error.code).toBe('invalid_input');
  const list = await send<OrderList>(app, 'GET', '/orders', ALICE);
  expect(list.body.total).toBe(0);
  expect(list.body.orders).toEqual([]);
}

describe('delivery note on orders', () => {
  // "`POST /orders` accepts an optional JSON body `{ "note": "..." }`."
  it('places an ordinary order when the body carries a note', async () => {
    const app = createApp();
    await addToCart(app, ALICE, 'p-tea', 2);
    const coupon = await send<CartBody>(app, 'POST', '/cart/coupon', ALICE, { code: 'WELCOME10' });
    expect(coupon.status).toBe(200);

    const reply = await placeOrder(app, ALICE, { note: 'Call on arrival' });

    expect(reply.status).toBe(201);
    expect(reply.body).toMatchObject({
      id: 'o-1',
      status: 'placed',
      note: 'Call on arrival',
      subtotalPaise: 50000,
      discountPaise: 5000,
      totalPaise: 45000,
    });
    const tea = await send<ProductBody>(app, 'GET', '/products/p-tea', ALICE);
    expect(tea.body.stock).toBe(38);
    const cart = await send<CartBody>(app, 'GET', '/cart', ALICE);
    expect(cart.body.lines).toEqual([]);
    expect(cart.body.coupon).toBeNull();
  });

  // "The note is trimmed and stored on the order as `note`."
  it('stores the note without surrounding whitespace and keeps inner spacing', async () => {
    const app = await appWithPens();

    const reply = await placeOrder(app, ALICE, { note: ' \n\t Leave at gate,  ring twice \t\n ' });

    await expectStoredNote(app, reply, 'Leave at gate,  ring twice');
  });

  // "A note longer than 200 characters after trimming gives `422 invalid_input`; no order is created and the cart is kept."
  it('refuses a 201 character note and leaves stock, cart and orders untouched', async () => {
    const app = createApp();
    await addToCart(app, ALICE, 'p-lamp', 2);
    const coupon = await send<CartBody>(app, 'POST', '/cart/coupon', ALICE, { code: 'FLAT200' });
    expect(coupon.status).toBe(200);

    await expectInvalidAndNoOrder(app, `  ${'n'.repeat(201)}  `);

    const cart = await send<CartBody>(app, 'GET', '/cart', ALICE);
    expect(cart.body).toMatchObject({
      lines: [{ productId: 'p-lamp', quantity: 2, linePaise: 259800 }],
      coupon: 'FLAT200',
      subtotalPaise: 259800,
      discountPaise: 20000,
      totalPaise: 239800,
    });
    const lamp = await send<ProductBody>(app, 'GET', '/products/p-lamp', ALICE);
    expect(lamp.body.stock).toBe(5);
  });

  // "Exactly 200 is allowed."
  it('accepts a note of exactly 200 characters once its padding is trimmed', async () => {
    const app = await appWithPens();
    const note = 'n'.repeat(200);

    const reply = await placeOrder(app, ALICE, { note: `   ${note}   ` });

    await expectStoredNote(app, reply, note);
  });

  // "No body, no `note`, or a note that is empty after trimming stores `null`."
  it('stores a null note when there is no body or the body has no note', async () => {
    await expectNullNoteFor();
    await expectNullNoteFor({});
  });

  // "No body, no `note`, or a note that is empty after trimming stores `null`."
  it('stores a null note when the note is empty or only whitespace', async () => {
    await expectNullNoteFor({ note: '' });
    await expectNullNoteFor({ note: '  \n\t  ' });
  });

  // "A `note` that is not a string gives `422 invalid_input`."
  it('refuses a note that is a number, boolean, null, array or object', async () => {
    for (const note of [42, 0, false, true, null, ['gate'], { text: 'gate' }]) {
      const app = await appWithPens();
      await expectInvalidAndNoOrder(app, note);
    }
  });

  // "`note` appears in `POST /orders`, `GET /orders` and `GET /orders/:id`."
  it('returns each order with its own note when placed, listed and fetched', async () => {
    const app = await appWithPens();
    await addToCart(app, BOB, 'p-soap', 1);
    const first = await placeOrder(app, ALICE, { note: 'Alice gate' });
    const second = await placeOrder(app, BOB, { note: 'Bob porch' });
    expect([first.body.note, second.body.note]).toEqual(['Alice gate', 'Bob porch']);

    const aliceList = await send<OrderList>(app, 'GET', '/orders', ALICE);
    expect(aliceList.body.orders.map((order) => [order.id, order.note])).toEqual([['o-1', 'Alice gate']]);
    const bobList = await send<OrderList>(app, 'GET', '/orders', BOB);
    expect(bobList.body.orders.map((order) => [order.id, order.note])).toEqual([['o-2', 'Bob porch']]);

    const own = await send<OrderBody>(app, 'GET', '/orders/o-2', BOB);
    expect(own.body.note).toBe('Bob porch');
    const byAdmin = await send<OrderBody>(app, 'GET', '/orders/o-1', ADMIN);
    expect(byAdmin.body.note).toBe('Alice gate');
  });
});
