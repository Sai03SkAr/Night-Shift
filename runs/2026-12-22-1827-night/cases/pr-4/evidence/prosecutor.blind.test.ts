import { describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.ts';

type App = ReturnType<typeof createApp>;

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

async function send<T>(app: App, method: string, path: string, token?: string, body?: unknown) {
  const headers: Record<string, string> = {};
  if (token !== undefined) headers['Authorization'] = `Bearer ${token}`;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const response = await app.request(path, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: response.status, body: JSON.parse(await response.text()) as T };
}

async function add(app: App, productId: string, quantity: number, token = 'token-alice') {
  const reply = await send<CartBody>(app, 'POST', '/cart/items', token, { productId, quantity });
  expect(reply.status).toBe(200);
  return reply.body;
}

function patch<T = CartBody>(app: App, productId: string, quantity: unknown) {
  return send<T>(app, 'PATCH', `/cart/items/${productId}`, 'token-alice', { quantity });
}

async function readCart(app: App, token = 'token-alice') {
  return (await send<CartBody>(app, 'GET', '/cart', token)).body;
}

async function stockOf(app: App, productId: string) {
  return (await send<{ stock: number }>(app, 'GET', `/products/${productId}`)).body.stock;
}

function linesOf(cart: CartBody) {
  return cart.lines.map((line) => [line.productId, line.quantity, line.linePaise]);
}

async function expectRefused(app: App, productId: string, quantity: unknown, status: number, code: string) {
  const reply = await patch<ErrorBody>(app, productId, quantity);
  expect([quantity, reply.status, reply.body.error.code]).toEqual([quantity, status, code]);
}

describe('PATCH /cart/items/:productId', () => {
  // "`PATCH /cart/items/:productId` with `{ "quantity": n }` sets the line to exactly `n` and returns `200` with the cart."
  it('replaces the line quantity downwards and upwards and returns the repriced cart', async () => {
    const app = createApp();
    await add(app, 'p-tea', 5);
    await add(app, 'p-pen', 2);
    await add(app, 'p-tea', 4, 'token-bob');
    const coupon = await send<CartBody>(app, 'POST', '/cart/coupon', 'token-alice', { code: 'WELCOME10' });
    expect(coupon.status).toBe(200);

    const lowered = await patch(app, 'p-tea', 3);
    expect(lowered.status).toBe(200);
    expect(linesOf(lowered.body)).toEqual([['p-tea', 3, 75000], ['p-pen', 2, 4000]]);
    expect(lowered.body).toMatchObject({ subtotalPaise: 79000, discountPaise: 7900, totalPaise: 71100, coupon: 'WELCOME10' });

    const raised = await patch(app, 'p-tea', 8);
    expect(raised.status).toBe(200);
    expect(linesOf(raised.body)).toEqual([['p-tea', 8, 200000], ['p-pen', 2, 4000]]);
    expect(raised.body.totalPaise).toBe(183600);
    expect(await readCart(app)).toEqual(raised.body);

    expect(linesOf(await readCart(app, 'token-bob'))).toEqual([['p-tea', 4, 100000]]);
    expect(await stockOf(app, 'p-tea')).toBe(40);
  });

  // "`quantity` is an integer from 0 to 50."
  it('accepts the quantities fifty and one', async () => {
    const app = createApp();
    await add(app, 'p-pen', 3);

    const highest = await patch(app, 'p-pen', 50);
    expect(highest.status).toBe(200);
    expect(linesOf(highest.body)).toEqual([['p-pen', 50, 100000]]);

    const lowest = await patch(app, 'p-pen', 1);
    expect(lowest.status).toBe(200);
    expect(linesOf(lowest.body)).toEqual([['p-pen', 1, 2000]]);
  });

  // "`0` removes the line."
  it('removes only the targeted line when the quantity is zero', async () => {
    const app = createApp();
    await add(app, 'p-soap', 2);
    await add(app, 'p-pen', 3);
    await add(app, 'p-soap', 4, 'token-bob');

    const reply = await patch(app, 'p-soap', 0);
    expect(reply.status).toBe(200);
    expect(linesOf(reply.body)).toEqual([['p-pen', 3, 6000]]);
    expect(reply.body.totalPaise).toBe(6000);
    expect(await readCart(app)).toEqual(reply.body);
    expect(linesOf(await readCart(app, 'token-bob'))).toEqual([['p-soap', 4, 18000]]);
    expect(await stockOf(app, 'p-soap')).toBe(100);
  });

  // "Anything else gives `422 invalid_input`."
  it('rejects out of range, fractional, non-number and missing quantities without touching the cart', async () => {
    const app = createApp();
    await add(app, 'p-pen', 3);

    for (const quantity of [51, -1, 1.5, '3', null, true, undefined]) {
      await expectRefused(app, 'p-pen', quantity, 422, 'invalid_input');
    }
    expect(linesOf(await readCart(app))).toEqual([['p-pen', 3, 6000]]);
  });

  // "A product that is not in the cart gives `404 not_found`, even when it exists in the shop."
  it('answers not found for a product missing from the caller cart even if another customer has it', async () => {
    const app = createApp();
    await add(app, 'p-pen', 3);
    await add(app, 'p-tea', 2, 'token-bob');

    await expectRefused(app, 'p-tea', 4, 404, 'not_found');
    await expectRefused(app, 'p-tea', 0, 404, 'not_found');
    await expectRefused(app, 'p-nope', 1, 404, 'not_found');
    expect(linesOf(await readCart(app))).toEqual([['p-pen', 3, 6000]]);
    expect(linesOf(await readCart(app, 'token-bob'))).toEqual([['p-tea', 2, 50000]]);
  });

  // "A quantity above the product's stock gives `409 out_of_stock` and leaves the cart unchanged."
  it('refuses one more than the stock and keeps the cart as it was', async () => {
    const app = createApp();
    await add(app, 'p-lamp', 2);
    await add(app, 'p-tea', 1);

    await expectRefused(app, 'p-lamp', 6, 409, 'out_of_stock');
    await expectRefused(app, 'p-tea', 41, 409, 'out_of_stock');
    const cart = await readCart(app);
    expect(linesOf(cart)).toEqual([['p-lamp', 2, 259800], ['p-tea', 1, 25000]]);
    expect(cart.totalPaise).toBe(284800);
    expect(await stockOf(app, 'p-lamp')).toBe(5);
    expect(await stockOf(app, 'p-tea')).toBe(40);
  });

  // "A quantity above the product's stock gives `409 out_of_stock` and leaves the cart unchanged."
  it('compares against the stock left after another customer has ordered', async () => {
    const app = createApp();
    await add(app, 'p-lamp', 1);
    await add(app, 'p-lamp', 3, 'token-bob');
    const order = await send<unknown>(app, 'POST', '/orders', 'token-bob');
    expect(order.status).toBe(201);

    await expectRefused(app, 'p-lamp', 3, 409, 'out_of_stock');
    expect(linesOf(await readCart(app))).toEqual([['p-lamp', 1, 129900]]);
    expect(await stockOf(app, 'p-lamp')).toBe(2);
  });

  // "Exactly the stock is allowed."
  it('allows a quantity equal to the stock without reserving any of it', async () => {
    const app = createApp();
    await add(app, 'p-lamp', 2);
    await add(app, 'p-rice', 1);

    expect((await patch(app, 'p-lamp', 5)).status).toBe(200);
    const reply = await patch(app, 'p-rice', 25);
    expect(reply.status).toBe(200);
    expect(linesOf(reply.body)).toEqual([['p-lamp', 5, 649500], ['p-rice', 25, 450000]]);
    expect(reply.body.totalPaise).toBe(1099500);
    expect(await stockOf(app, 'p-lamp')).toBe(5);
    expect(await stockOf(app, 'p-rice')).toBe(25);
  });
});
