import { describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.ts';

type App = ReturnType<typeof createApp>;

interface Reply<T> {
  status: number;
  body: T;
}

interface CartBody {
  lines: { productId: string; quantity: number; linePaise: number }[];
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

async function add(app: App, productId: string, quantity: number, token = ALICE): Promise<CartBody> {
  const reply = await send<CartBody>(app, 'POST', '/cart/items', token, { productId, quantity });
  expect(reply.status).toBe(200);
  return reply.body;
}

function patch<T = CartBody>(app: App, productId: string, body: unknown, token = ALICE): Promise<Reply<T>> {
  return send<T>(app, 'PATCH', `/cart/items/${productId}`, token, body);
}

async function readCart(app: App, token = ALICE): Promise<CartBody> {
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

async function expectRefusal(app: App, productId: string, body: unknown, status: number, code: string, token = ALICE): Promise<void> {
  const reply = await patch<ErrorBody>(app, productId, body, token);
  expect({ sent: body, status: reply.status, code: reply.body.error?.code }).toEqual({ sent: body, status, code });
}

describe('changing the quantity of a cart line', () => {
  // "`PATCH /cart/items/:productId` with `{ "quantity": n }` sets the line to exactly `n` and returns `200` with the cart."
  it('sets a line up or down to the given number and returns the repriced cart', async () => {
    const app = createApp();
    await add(app, 'p-tea', 2);
    await add(app, 'p-pen', 3);
    const couponed = await send<CartBody>(app, 'POST', '/cart/coupon', ALICE, { code: 'WELCOME10' });
    expect(couponed.status).toBe(200);

    const raised = await patch(app, 'p-tea', { quantity: 5 });
    expect(raised.status).toBe(200);
    expect(quantities(raised.body)).toEqual([['p-tea', 5], ['p-pen', 3]]);
    expect(raised.body).toMatchObject({ subtotalPaise: 131000, discountPaise: 13100, totalPaise: 117900, coupon: 'WELCOME10' });

    const lowered = await patch(app, 'p-tea', { quantity: 1 });
    expect(lowered.status).toBe(200);
    expect(quantities(lowered.body)).toEqual([['p-tea', 1], ['p-pen', 3]]);
    expect(lowered.body).toMatchObject({ subtotalPaise: 31000, discountPaise: 3100, totalPaise: 27900 });
    expect(await readCart(app)).toEqual(lowered.body);
  });

  // "`PATCH /cart/items/:productId` with `{ "quantity": n }` sets the line to exactly `n` and returns `200` with the cart."
  it('changes only the caller line, leaving shop stock, other carts and later adds as before', async () => {
    const app = createApp();
    await add(app, 'p-soap', 2);
    await add(app, 'p-soap', 7, BOB);

    const reply = await patch(app, 'p-soap', { quantity: 10 });
    expect(reply.status).toBe(200);
    expect(quantities(reply.body)).toEqual([['p-soap', 10]]);
    expect(quantities(await readCart(app, BOB))).toEqual([['p-soap', 7]]);
    expect(await stockOf(app, 'p-soap')).toBe(100);
    expect(quantities(await add(app, 'p-soap', 5))).toEqual([['p-soap', 15]]);
  });

  // "`quantity` is an integer from 0 to 50."
  it('accepts the quantities one and fifty', async () => {
    const app = createApp();
    await add(app, 'p-soap', 2);

    const highest = await patch(app, 'p-soap', { quantity: 50 });
    expect(highest.status).toBe(200);
    expect(highest.body.totalPaise).toBe(225000);

    const one = await patch(app, 'p-soap', { quantity: 1 });
    expect(one.status).toBe(200);
    expect(one.body.totalPaise).toBe(4500);
  });

  // "`0` removes the line."
  it('removes only the targeted line when the quantity is zero', async () => {
    const app = createApp();
    await add(app, 'p-lamp', 1);
    await add(app, 'p-book', 2);

    const first = await patch(app, 'p-lamp', { quantity: 0 });
    expect(first.status).toBe(200);
    expect(quantities(first.body)).toEqual([['p-book', 2]]);
    expect(first.body.totalPaise).toBe(19800);

    const last = await patch(app, 'p-book', { quantity: 0 });
    expect(last.status).toBe(200);
    expect(last.body.lines).toEqual([]);
    expect(last.body.totalPaise).toBe(0);
    expect(await readCart(app)).toEqual(last.body);
    expect(await stockOf(app, 'p-lamp')).toBe(5);
  });

  // "Anything else gives `422 invalid_input`."
  it('rejects quantities that are not integers from zero to fifty and keeps the cart', async () => {
    const app = createApp();
    const before = await add(app, 'p-soap', 2);
    const bodies = [{ quantity: -1 }, { quantity: 51 }, { quantity: 1.5 }, { quantity: '3' }, { quantity: null }, { quantity: true }, {}];

    for (const body of bodies) {
      await expectRefusal(app, 'p-soap', body, 422, 'invalid_input');
    }
    expect(await readCart(app)).toEqual(before);
  });

  // "A product that is not in the cart gives `404 not_found`, even when it exists in the shop."
  it('answers not found for a shop product or unknown id that is not in the cart', async () => {
    const app = createApp();
    const before = await add(app, 'p-soap', 2);

    await expectRefusal(app, 'p-rice', { quantity: 3 }, 404, 'not_found');
    await expectRefusal(app, 'p-rice', { quantity: 0 }, 404, 'not_found');
    await expectRefusal(app, 'p-nothing', { quantity: 3 }, 404, 'not_found');
    expect(await readCart(app)).toEqual(before);
  });

  // "A product that is not in the cart gives `404 not_found`, even when it exists in the shop."
  it('answers not found when the product is only in another customer cart', async () => {
    const app = createApp();
    const alices = await add(app, 'p-tea', 2);

    await expectRefusal(app, 'p-tea', { quantity: 9 }, 404, 'not_found', BOB);
    await expectRefusal(app, 'p-tea', { quantity: 0 }, 404, 'not_found', BOB);
    expect(await readCart(app)).toEqual(alices);
    expect((await readCart(app, BOB)).lines).toEqual([]);
  });

  // "A quantity above the product's stock gives `409 out_of_stock` and leaves the cart unchanged."
  it('refuses one more than the stock and leaves the cart as it was', async () => {
    const app = createApp();
    await add(app, 'p-lamp', 2);
    const before = await add(app, 'p-rice', 1);

    await expectRefusal(app, 'p-lamp', { quantity: 6 }, 409, 'out_of_stock');
    await expectRefusal(app, 'p-rice', { quantity: 26 }, 409, 'out_of_stock');
    expect(await readCart(app)).toEqual(before);
    expect(before.totalPaise).toBe(277800);
    expect(await stockOf(app, 'p-lamp')).toBe(5);
  });

  // "Exactly the stock is allowed."
  it('allows a line to be set to exactly the stock without reserving it', async () => {
    const app = createApp();
    await add(app, 'p-lamp', 1);
    await add(app, 'p-rice', 1);

    expect((await patch(app, 'p-lamp', { quantity: 5 })).status).toBe(200);
    const full = await patch(app, 'p-rice', { quantity: 25 });
    expect(full.status).toBe(200);
    expect(quantities(full.body)).toEqual([['p-lamp', 5], ['p-rice', 25]]);
    expect(full.body.totalPaise).toBe(1099500);
    expect(await stockOf(app, 'p-lamp')).toBe(5);
    expect(await stockOf(app, 'p-rice')).toBe(25);
  });
});
