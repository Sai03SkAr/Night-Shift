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

interface OrderBody {
  lines: Line[];
  totalPaise: number;
}

interface ProductBody {
  stock: number;
}

const ALICE = 'token-alice';
const BOB = 'token-bob';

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

async function add(app: App, token: string, productId: string, quantity: number): Promise<void> {
  const reply = await send<CartBody>(app, 'POST', '/cart/items', token, { productId, quantity });
  expect(reply.status).toBe(200);
}

async function applyWelcomeCoupon(app: App): Promise<void> {
  const reply = await send<CartBody>(app, 'POST', '/cart/coupon', ALICE, { code: 'WELCOME10' });
  expect(reply.status).toBe(200);
}

function patch<T = CartBody>(app: App, productId: string, quantity: number): Promise<Reply<T>> {
  return send<T>(app, 'PATCH', `/cart/items/${productId}`, ALICE, { quantity });
}

async function placeOrder(app: App, token: string): Promise<OrderBody> {
  const reply = await send<OrderBody>(app, 'POST', '/orders', token);
  expect(reply.status).toBe(201);
  return reply.body;
}

async function readCart(app: App, token: string): Promise<CartBody> {
  const reply = await send<CartBody>(app, 'GET', '/cart', token);
  return reply.body;
}

async function stockOf(app: App, productId: string): Promise<number> {
  const reply = await send<ProductBody>(app, 'GET', `/products/${productId}`, ALICE);
  return reply.body.stock;
}

function quantities(cart: { lines: Line[] }): [string, number][] {
  return cart.lines.map((line) => [line.productId, line.quantity]);
}

async function expectError(app: App, productId: string, quantity: number, status: number, code: string): Promise<void> {
  const reply = await patch<ErrorBody>(app, productId, quantity);
  expect(reply.status).toBe(status);
  expect(reply.body.error.code).toBe(code);
}

describe('PATCH /cart/items/:productId, blind cross-examination', () => {
  // "`PATCH /cart/items/:productId` with `{ "quantity": n }` sets the line to exactly `n` and returns `200` with the cart."
  it('recomputes the coupon discount from the new quantity', async () => {
    const app = createApp();
    await add(app, ALICE, 'p-pen', 3);
    await applyWelcomeCoupon(app);

    const reply = await patch(app, 'p-pen', 7);

    expect(reply.status).toBe(200);
    expect(quantities(reply.body)).toEqual([['p-pen', 7]]);
    expect(reply.body.subtotalPaise).toBe(14000);
    expect(reply.body.discountPaise).toBe(1400);
    expect(reply.body.totalPaise).toBe(12600);
    expect(reply.body.coupon).toBe('WELCOME10');
  });

  // "`PATCH /cart/items/:productId` with `{ "quantity": n }` sets the line to exactly `n` and returns `200` with the cart."
  it('keeps the line in its place and gives the same cart when the same quantity is sent twice', async () => {
    const app = createApp();
    await add(app, ALICE, 'p-tea', 1);
    await add(app, ALICE, 'p-soap', 2);

    const first = await patch(app, 'p-tea', 3);
    const second = await patch(app, 'p-tea', 3);

    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    expect(quantities(second.body)).toEqual([
      ['p-tea', 3],
      ['p-soap', 2],
    ]);
    expect(second.body.totalPaise).toBe(84000);
    expect(second.body).toEqual(first.body);
  });

  // "`PATCH /cart/items/:productId` with `{ "quantity": n }` sets the line to exactly `n` and returns `200` with the cart."
  it('orders and takes from stock the newly set quantity rather than the old one', async () => {
    const app = createApp();
    await add(app, ALICE, 'p-soap', 10);
    const reply = await patch(app, 'p-soap', 4);
    expect(reply.status).toBe(200);

    const order = await placeOrder(app, ALICE);

    expect(quantities(order)).toEqual([['p-soap', 4]]);
    expect(order.totalPaise).toBe(18000);
    expect(await stockOf(app, 'p-soap')).toBe(96);
  });

  // "`0` removes the line."
  it('leaves an empty zero-priced cart that keeps its coupon when the only line is set to zero', async () => {
    const app = createApp();
    await add(app, ALICE, 'p-lamp', 2);
    await applyWelcomeCoupon(app);

    const reply = await patch(app, 'p-lamp', 0);

    expect(reply.status).toBe(200);
    expect(reply.body.lines).toEqual([]);
    expect(reply.body.subtotalPaise).toBe(0);
    expect(reply.body.discountPaise).toBe(0);
    expect(reply.body.totalPaise).toBe(0);
    expect(reply.body.coupon).toBe('WELCOME10');
  });

  // "`0` removes the line."
  it('removes a line for a product that has since sold out', async () => {
    const app = createApp();
    await add(app, ALICE, 'p-lamp', 2);
    await add(app, BOB, 'p-lamp', 5);
    await placeOrder(app, BOB);

    const reply = await patch(app, 'p-lamp', 0);

    expect(reply.status).toBe(200);
    expect(reply.body.lines).toEqual([]);
    expect(await stockOf(app, 'p-lamp')).toBe(0);
  });

  // "A product that is not in the cart gives `404 not_found`, even when it exists in the shop."
  it('answers not found for zero on a line that was already removed or a product never in the shop', async () => {
    const app = createApp();
    await add(app, ALICE, 'p-pen', 2);
    await add(app, ALICE, 'p-book', 1);
    const removed = await patch(app, 'p-pen', 0);
    expect(removed.status).toBe(200);

    await expectError(app, 'p-pen', 0, 404, 'not_found');
    await expectError(app, 'p-unicorn', 0, 404, 'not_found');

    expect(quantities(await readCart(app, ALICE))).toEqual([['p-book', 1]]);
  });

  // "A product that is not in the cart gives `404 not_found`, even when it exists in the shop."
  it('answers not found rather than out of stock for too many of a product not in the cart', async () => {
    const app = createApp();
    await add(app, ALICE, 'p-pen', 2);

    await expectError(app, 'p-lamp', 6, 404, 'not_found');

    expect(quantities(await readCart(app, ALICE))).toEqual([['p-pen', 2]]);
  });

  // "A product that is not in the cart gives `404 not_found`, even when it exists in the shop."
  it('answers not found for a product whose line was emptied by placing an order', async () => {
    const app = createApp();
    await add(app, ALICE, 'p-rice', 3);
    await placeOrder(app, ALICE);

    await expectError(app, 'p-rice', 1, 404, 'not_found');

    expect((await readCart(app, ALICE)).lines).toEqual([]);
    expect(await stockOf(app, 'p-rice')).toBe(22);
  });

  // "Anything else gives `422 invalid_input`."
  it('reports an out of range quantity as invalid input even when the product is not in the cart', async () => {
    const app = createApp();

    await expectError(app, 'p-lamp', 51, 422, 'invalid_input');
    await expectError(app, 'p-lamp', -1, 422, 'invalid_input');

    expect((await readCart(app, ALICE)).lines).toEqual([]);
  });

  // "Exactly the stock is allowed."
  it('lets a line larger than the remaining stock be lowered to exactly that stock but not one above', async () => {
    const app = createApp();
    await add(app, ALICE, 'p-lamp', 5);
    await add(app, BOB, 'p-lamp', 3);
    await placeOrder(app, BOB);

    await expectError(app, 'p-lamp', 3, 409, 'out_of_stock');
    expect(quantities(await readCart(app, ALICE))).toEqual([['p-lamp', 5]]);
    const reply = await patch(app, 'p-lamp', 2);

    expect(reply.status).toBe(200);
    expect(quantities(reply.body)).toEqual([['p-lamp', 2]]);
    expect(reply.body.totalPaise).toBe(259800);
  });
});
