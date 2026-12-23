import { describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.ts';

type App = ReturnType<typeof createApp>;

interface Reply<T> {
  status: number;
  body: T;
}

interface Line {
  productId: string;
  quantity: number;
  linePaise: number;
}

interface CartBody {
  lines: Line[];
  subtotalPaise: number;
  discountPaise: number;
  totalPaise: number;
  coupon: string | null;
}

interface ErrorBody {
  error: { code: string };
}

const ALICE = 'token-alice';
const BOB = 'token-bob';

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

function add(app: App, token: string, productId: string, quantity: number): Promise<Reply<CartBody>> {
  return send<CartBody>(app, 'POST', '/cart/items', token, { productId, quantity });
}

function change<T = CartBody>(app: App, productId: string, quantity: number): Promise<Reply<T>> {
  return send<T>(app, 'PATCH', `/cart/items/${productId}`, ALICE, { quantity });
}

async function buy(app: App, token: string, productId: string, quantity: number): Promise<void> {
  await add(app, token, productId, quantity);
  const order = await send(app, 'POST', '/orders', token);
  expect(order.status).toBe(201);
}

async function aliceCart(app: App): Promise<CartBody> {
  const reply = await send<CartBody>(app, 'GET', '/cart', ALICE);
  return reply.body;
}

async function stockOf(app: App, productId: string): Promise<number> {
  const reply = await send<{ stock: number }>(app, 'GET', `/products/${productId}`);
  return reply.body.stock;
}

function quantities(cart: CartBody): Record<string, number> {
  return Object.fromEntries(cart.lines.map((line) => [line.productId, line.quantity]));
}

async function expectRefused(app: App, productId: string, quantity: number, status: number, code: string): Promise<void> {
  const reply = await change<ErrorBody>(app, productId, quantity);
  expect(reply.status).toBe(status);
  expect(reply.body.error.code).toBe(code);
}

describe('blind cross-examination of changing a cart line quantity', () => {
  // "Exactly the stock is allowed."
  it('allows fifty when exactly fifty are left and refuses it once only forty nine are left', async () => {
    const app = createApp();
    await buy(app, BOB, 'p-book', 10);
    await add(app, ALICE, 'p-book', 1);

    const atStock = await change(app, 'p-book', 50);
    expect(atStock.status).toBe(200);
    expect(atStock.body.totalPaise).toBe(495000);

    await buy(app, BOB, 'p-book', 1);
    await expectRefused(app, 'p-book', 50, 409, 'out_of_stock');
    expect(quantities(await aliceCart(app))).toEqual({ 'p-book': 50 });
    expect(await stockOf(app, 'p-book')).toBe(49);
  });

  // "A quantity above the product's stock gives `409 out_of_stock` and leaves the cart unchanged."
  it('refuses even a quantity of one for a sold out product and keeps the old line', async () => {
    const app = createApp();
    await add(app, ALICE, 'p-lamp', 2);
    await buy(app, BOB, 'p-lamp', 5);

    await expectRefused(app, 'p-lamp', 1, 409, 'out_of_stock');
    const cart = await aliceCart(app);
    expect(quantities(cart)).toEqual({ 'p-lamp': 2 });
    expect(cart.totalPaise).toBe(259800);
    expect(await stockOf(app, 'p-lamp')).toBe(0);
  });

  // "A product that is not in the cart gives `404 not_found`, even when it exists in the shop."
  it('does not treat the lines of a refunded order as being in the cart again', async () => {
    const app = createApp();
    await buy(app, ALICE, 'p-pen', 2);
    const refund = await send(app, 'POST', '/orders/o-1/refund', ALICE);
    expect(refund.status).toBe(200);

    await expectRefused(app, 'p-pen', 3, 404, 'not_found');
    expect((await aliceCart(app)).lines).toEqual([]);
    expect(await stockOf(app, 'p-pen')).toBe(200);
  });

  // "Anything else gives `422 invalid_input`."
  it('calls fifty one lamps invalid input rather than out of stock and keeps the line', async () => {
    const app = createApp();
    await add(app, ALICE, 'p-lamp', 4);

    await expectRefused(app, 'p-lamp', 51, 422, 'invalid_input');
    expect(quantities(await aliceCart(app))).toEqual({ 'p-lamp': 4 });
  });

  // "`0` removes the line."
  it('starts a line afresh when a product is added again after being set to zero', async () => {
    const app = createApp();
    await add(app, ALICE, 'p-tea', 30);
    const removed = await change(app, 'p-tea', 0);
    expect(removed.status).toBe(200);

    const again = await add(app, ALICE, 'p-tea', 40);
    expect(again.status).toBe(200);
    expect(quantities(again.body)).toEqual({ 'p-tea': 40 });
    expect(again.body.totalPaise).toBe(1000000);
  });

  // "`PATCH /cart/items/:productId` with `{ "quantity": n }` sets the line to exactly `n` and returns `200` with the cart."
  it('counts later additions on top of the newly set quantity', async () => {
    const app = createApp();
    await add(app, ALICE, 'p-rice', 2);
    const changed = await change(app, 'p-rice', 24);
    expect(changed.status).toBe(200);

    const toStock = await add(app, ALICE, 'p-rice', 1);
    expect(toStock.status).toBe(200);
    const beyond = await add(app, ALICE, 'p-rice', 1);
    expect(beyond.status).toBe(409);
    const cart = await aliceCart(app);
    expect(quantities(cart)).toEqual({ 'p-rice': 25 });
    expect(cart.totalPaise).toBe(450000);
  });

  // "`PATCH /cart/items/:productId` with `{ "quantity": n }` sets the line to exactly `n` and returns `200` with the cart."
  it('changes a line that is in stock even when another line now exceeds its stock', async () => {
    const app = createApp();
    await add(app, ALICE, 'p-lamp', 5);
    await add(app, ALICE, 'p-pen', 1);
    await buy(app, BOB, 'p-lamp', 3);

    const changed = await change(app, 'p-pen', 10);
    expect(changed.status).toBe(200);
    expect(quantities(changed.body)).toEqual({ 'p-lamp': 5, 'p-pen': 10 });
    expect(changed.body.totalPaise).toBe(669500);
  });

  // "`0` removes the line."
  it('recomputes the discount on the remaining line when a couponed line is set to zero', async () => {
    const app = createApp();
    await add(app, ALICE, 'p-tea', 2);
    await add(app, ALICE, 'p-soap', 3);
    await send(app, 'POST', '/cart/coupon', ALICE, { code: 'WELCOME10' });

    const removed = await change(app, 'p-tea', 0);
    expect(removed.status).toBe(200);
    expect(quantities(removed.body)).toEqual({ 'p-soap': 3 });
    expect(removed.body.subtotalPaise).toBe(13500);
    expect(removed.body.discountPaise).toBe(1350);
    expect(removed.body.totalPaise).toBe(12150);
    expect(removed.body.coupon).toBe('WELCOME10');
  });

  // "`PATCH /cart/items/:productId` with `{ "quantity": n }` sets the line to exactly `n` and returns `200` with the cart."
  it('sets a re-added line without rewriting the earlier order or its stock', async () => {
    const app = createApp();
    await buy(app, ALICE, 'p-pen', 2);
    await add(app, ALICE, 'p-pen', 1);

    const changed = await change(app, 'p-pen', 9);
    expect(changed.status).toBe(200);
    expect(quantities(changed.body)).toEqual({ 'p-pen': 9 });
    expect(changed.body.totalPaise).toBe(18000);

    const earlier = await send<CartBody>(app, 'GET', '/orders/o-1', ALICE);
    expect(quantities(earlier.body)).toEqual({ 'p-pen': 2 });
    expect(earlier.body.totalPaise).toBe(4000);
    expect(await stockOf(app, 'p-pen')).toBe(198);
  });
});
