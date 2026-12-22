import { describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.ts';

type App = ReturnType<typeof createApp>;

interface Reply<T> {
  status: number;
  body: T;
}

interface Line {
  productId: string;
  name: string;
  quantity: number;
  unitPaise: number;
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

interface ProductBody {
  stock: number;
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

async function add(app: App, productId: string, quantity: number, token = ALICE): Promise<void> {
  const reply = await send<CartBody>(app, 'POST', '/cart/items', token, { productId, quantity });
  expect(reply.status).toBe(200);
}

function patch<T = CartBody>(app: App, productId: string, body: unknown): Promise<Reply<T>> {
  return send<T>(app, 'PATCH', `/cart/items/${productId}`, ALICE, body);
}

async function cartOf(app: App, token = ALICE): Promise<CartBody> {
  const reply = await send<CartBody>(app, 'GET', '/cart', token);
  expect(reply.status).toBe(200);
  return reply.body;
}

async function stockOf(app: App, productId: string): Promise<number> {
  const reply = await send<ProductBody>(app, 'GET', `/products/${productId}`);
  return reply.body.stock;
}

function quantities(cart: CartBody): [string, number][] {
  return cart.lines.map((line) => [line.productId, line.quantity]);
}

async function expectRefused(app: App, productId: string, quantity: unknown, status: number, code: string): Promise<void> {
  const reply = await patch<ErrorBody>(app, productId, { quantity });
  expect([quantity, reply.status, reply.body.error.code]).toEqual([quantity, status, code]);
}

describe('changing the quantity of a cart line', () => {
  // "`PATCH /cart/items/:productId` with `{ "quantity": n }` sets the line to exactly `n` and returns `200` with the cart."
  it('sets a line to exactly the new quantity when raising and lowering it and returns the whole cart', async () => {
    const app = createApp();
    await add(app, 'p-tea', 2);
    await add(app, 'p-pen', 3);
    const coupon = await send<CartBody>(app, 'POST', '/cart/coupon', ALICE, { code: 'WELCOME10' });
    expect(coupon.status).toBe(200);

    const raised = await patch(app, 'p-tea', { quantity: 4 });
    expect(raised.status).toBe(200);
    expect(raised.body).toEqual({
      lines: [
        { productId: 'p-tea', name: 'Assam Tea', quantity: 4, unitPaise: 25000, linePaise: 100000 },
        { productId: 'p-pen', name: 'Gel Pen', quantity: 3, unitPaise: 2000, linePaise: 6000 },
      ],
      subtotalPaise: 106000,
      discountPaise: 10600,
      totalPaise: 95400,
      coupon: 'WELCOME10',
    });

    const lowered = await patch(app, 'p-tea', { quantity: 1 });
    expect(lowered.status).toBe(200);
    expect(quantities(lowered.body)).toEqual([['p-tea', 1], ['p-pen', 3]]);
    expect(lowered.body.totalPaise).toBe(27900);
    expect(await cartOf(app)).toEqual(lowered.body);
  });

  // "`PATCH /cart/items/:productId` with `{ "quantity": n }` sets the line to exactly `n` and returns `200` with the cart."
  it('leaves shop stock and another customer cart alone when a line is changed', async () => {
    const app = createApp();
    await add(app, 'p-rice', 2);
    await add(app, 'p-rice', 7, BOB);
    const bobBefore = await cartOf(app, BOB);

    const reply = await patch(app, 'p-rice', { quantity: 10 });

    expect(reply.status).toBe(200);
    expect(quantities(reply.body)).toEqual([['p-rice', 10]]);
    expect(await cartOf(app, BOB)).toEqual(bobBefore);
    expect(await stockOf(app, 'p-rice')).toBe(25);
  });

  // "`PATCH /cart/items/:productId` with `{ "quantity": n }` sets the line to exactly `n` and returns `200` with the cart."
  it('keeps adding on top of a changed line through the existing add route', async () => {
    const app = createApp();
    await add(app, 'p-soap', 8);
    const changed = await patch(app, 'p-soap', { quantity: 3 });
    expect(changed.status).toBe(200);

    await add(app, 'p-soap', 2);

    const cart = await cartOf(app);
    expect(quantities(cart)).toEqual([['p-soap', 5]]);
    expect(cart.totalPaise).toBe(22500);
  });

  // "`quantity` is an integer from 0 to 50."
  it('accepts the quantities one and fifty', async () => {
    const app = createApp();
    await add(app, 'p-pen', 3);

    const one = await patch(app, 'p-pen', { quantity: 1 });
    expect(one.status).toBe(200);
    expect(one.body.totalPaise).toBe(2000);

    const fifty = await patch(app, 'p-pen', { quantity: 50 });
    expect(fifty.status).toBe(200);
    expect(quantities(fifty.body)).toEqual([['p-pen', 50]]);
    expect(fifty.body.totalPaise).toBe(100000);
  });

  // "`0` removes the line."
  it('removes only the targeted line when the quantity is zero', async () => {
    const app = createApp();
    await add(app, 'p-book', 2);
    await add(app, 'p-pen', 3);

    const reply = await patch(app, 'p-book', { quantity: 0 });

    expect(reply.status).toBe(200);
    expect(quantities(reply.body)).toEqual([['p-pen', 3]]);
    expect(reply.body.totalPaise).toBe(6000);
    expect(await cartOf(app)).toEqual(reply.body);
    expect(await stockOf(app, 'p-book')).toBe(60);
  });

  // "Anything else gives `422 invalid_input`."
  it('rejects quantities that are not integers from zero to fifty and keeps the cart', async () => {
    const app = createApp();
    await add(app, 'p-pen', 3);
    const before = await cartOf(app);

    for (const quantity of [-1, 51, 1.5, '3', null, true, undefined]) {
      await expectRefused(app, 'p-pen', quantity, 422, 'invalid_input');
    }

    expect(await cartOf(app)).toEqual(before);
  });

  // "A product that is not in the cart gives `404 not_found`, even when it exists in the shop."
  it('answers not found for a product missing from the caller cart even if another customer holds it', async () => {
    const app = createApp();
    await add(app, 'p-pen', 3);
    await add(app, 'p-rice', 4, BOB);
    const aliceBefore = await cartOf(app);
    const bobBefore = await cartOf(app, BOB);

    await expectRefused(app, 'p-rice', 2, 404, 'not_found');
    await expectRefused(app, 'p-rice', 0, 404, 'not_found');
    await expectRefused(app, 'p-nothing', 2, 404, 'not_found');

    expect(await cartOf(app)).toEqual(aliceBefore);
    expect(await cartOf(app, BOB)).toEqual(bobBefore);
  });

  // "A quantity above the product's stock gives `409 out_of_stock` and leaves the cart unchanged."
  it('refuses a quantity above stock and leaves the cart and stock as they were', async () => {
    const app = createApp();
    await add(app, 'p-lamp', 2);
    await add(app, 'p-tea', 1);
    const before = await cartOf(app);
    expect(before.totalPaise).toBe(284800);

    await expectRefused(app, 'p-lamp', 6, 409, 'out_of_stock');
    await expectRefused(app, 'p-tea', 41, 409, 'out_of_stock');

    expect(await cartOf(app)).toEqual(before);
    expect(await stockOf(app, 'p-lamp')).toBe(5);
    expect(await stockOf(app, 'p-tea')).toBe(40);
  });

  // "Exactly the stock is allowed."
  it('allows a line to be set to exactly the product stock', async () => {
    const app = createApp();
    await add(app, 'p-lamp', 2);
    await add(app, 'p-tea', 1);

    const lamp = await patch(app, 'p-lamp', { quantity: 5 });
    expect(lamp.status).toBe(200);
    const tea = await patch(app, 'p-tea', { quantity: 40 });
    expect(tea.status).toBe(200);

    expect(quantities(tea.body)).toEqual([['p-lamp', 5], ['p-tea', 40]]);
    expect(tea.body.totalPaise).toBe(1649500);
  });
});
