import { describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.ts';

type App = ReturnType<typeof createApp>;

interface CartBody {
  lines: { productId: string; name: string; quantity: number; unitPaise: number; linePaise: number }[];
  subtotalPaise: number;
  discountPaise: number;
  totalPaise: number;
  coupon: string | null;
}

interface ErrorBody {
  error: { code: string };
}

interface Reply<T> {
  status: number;
  body: T;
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

async function addItem(app: App, token: string, productId: string, quantity: number): Promise<void> {
  const reply = await send<CartBody>(app, 'POST', '/cart/items', token, { productId, quantity });
  expect(reply.status).toBe(200);
}

async function applyCoupon(app: App, token: string, code: string): Promise<CartBody> {
  const reply = await send<CartBody>(app, 'POST', '/cart/coupon', token, { code });
  expect(reply.status).toBe(200);
  return reply.body;
}

async function readCart(app: App, token: string): Promise<CartBody> {
  const reply = await send<CartBody>(app, 'GET', '/cart', token);
  expect(reply.status).toBe(200);
  return reply.body;
}

function removeCoupon<T = CartBody>(app: App, token?: string): Promise<Reply<T>> {
  return send<T>(app, 'DELETE', '/cart/coupon', token);
}

async function expectRemoved(app: App, token: string, totalPaise: number): Promise<void> {
  const reply = await removeCoupon(app, token);
  expect(reply.status).toBe(200);
  const expected = { coupon: null, discountPaise: 0, subtotalPaise: totalPaise, totalPaise };
  expect(reply.body).toMatchObject(expected);
  expect(await readCart(app, token)).toMatchObject(expected);
}

async function expectNoCoupon(app: App, token: string): Promise<void> {
  const reply = await removeCoupon<ErrorBody>(app, token);
  expect(reply.status).toBe(409);
  expect(reply.body.error.code).toBe('no_coupon');
}

async function stockOf(app: App, productId: string): Promise<number> {
  const reply = await send<{ stock: number }>(app, 'GET', `/products/${productId}`);
  expect(reply.status).toBe(200);
  return reply.body.stock;
}

describe('removing a coupon from the cart', () => {
  // "`DELETE /cart/coupon` removes the coupon and returns `200` with the cart, `coupon` null and `discountPaise` 0."
  it('removes a discounting coupon and returns the cart at full price', async () => {
    const app = createApp();
    await addItem(app, ALICE, 'p-tea', 4);
    expect(await applyCoupon(app, ALICE, 'FLAT200')).toMatchObject({ discountPaise: 20000, totalPaise: 80000 });
    await expectRemoved(app, ALICE, 100000);
  });

  // "`DELETE /cart/coupon` removes the coupon and returns `200` with the cart, `coupon` null and `discountPaise` 0."
  it('removes a coupon that gives no discount because the cart fell below its minimum', async () => {
    const app = createApp();
    await addItem(app, ALICE, 'p-tea', 4);
    await applyCoupon(app, ALICE, 'FLAT200');
    const lowered = await send<CartBody>(app, 'PATCH', '/cart/items/p-tea', ALICE, { quantity: 3 });
    expect(lowered.body).toMatchObject({ coupon: 'FLAT200', discountPaise: 0 });
    await expectRemoved(app, ALICE, 75000);
  });

  // "`DELETE /cart/coupon` removes the coupon and returns `200` with the cart, `coupon` null and `discountPaise` 0."
  it('removes an expired coupon that is still shown on the cart', async () => {
    let clock = new Date('2027-01-05T23:59:59.999Z');
    const app = createApp({ now: () => clock });
    await addItem(app, ALICE, 'p-lamp', 1);
    await applyCoupon(app, ALICE, 'NEWYEAR25');
    clock = new Date('2027-01-06T00:00:00.000Z');
    expect(await readCart(app, ALICE)).toMatchObject({ coupon: 'NEWYEAR25', discountPaise: 0 });
    await expectRemoved(app, ALICE, 129900);
  });

  // "With no coupon on the cart it gives `409 no_coupon`."
  it('refuses with no_coupon when a filled cart never had a coupon', async () => {
    const app = createApp();
    await addItem(app, ALICE, 'p-pen', 3);
    const before = await readCart(app, ALICE);
    await expectNoCoupon(app, ALICE);
    expect(await readCart(app, ALICE)).toEqual(before);
  });

  // "With no coupon on the cart it gives `409 no_coupon`."
  it('refuses a second removal with no_coupon on an empty cart', async () => {
    const app = createApp();
    await applyCoupon(app, ALICE, 'WELCOME10');
    await expectRemoved(app, ALICE, 0);
    await expectNoCoupon(app, ALICE);
  });

  // "With no coupon on the cart it gives `409 no_coupon`."
  it('refuses a customer without a coupon even when another customer has one', async () => {
    const app = createApp();
    await addItem(app, ALICE, 'p-tea', 2);
    await applyCoupon(app, ALICE, 'WELCOME10');
    await addItem(app, BOB, 'p-soap', 1);
    await expectNoCoupon(app, BOB);
    expect(await readCart(app, ALICE)).toMatchObject({ coupon: 'WELCOME10', discountPaise: 5000, totalPaise: 45000 });
  });

  // "Cart lines are not touched, and a coupon can be applied again afterwards."
  it('keeps every cart line unchanged when the coupon is removed', async () => {
    const app = createApp();
    await addItem(app, ALICE, 'p-tea', 2);
    await addItem(app, ALICE, 'p-soap', 3);
    await applyCoupon(app, ALICE, 'WELCOME10');
    const reply = await removeCoupon(app, ALICE);
    const lines = [
      { productId: 'p-tea', name: 'Assam Tea', quantity: 2, unitPaise: 25000, linePaise: 50000 },
      { productId: 'p-soap', name: 'Neem Soap', quantity: 3, unitPaise: 4500, linePaise: 13500 },
    ];
    expect(reply.body.lines).toEqual(lines);
    expect((await readCart(app, ALICE)).lines).toEqual(lines);
  });

  // "Cart lines are not touched, and a coupon can be applied again afterwards."
  it('accepts a coupon again after one was removed', async () => {
    const app = createApp();
    await addItem(app, ALICE, 'p-tea', 4);
    await applyCoupon(app, ALICE, 'WELCOME10');
    await expectRemoved(app, ALICE, 100000);
    const again = await applyCoupon(app, ALICE, 'WELCOME10');
    expect(again).toMatchObject({ coupon: 'WELCOME10', discountPaise: 10000, totalPaise: 90000 });
  });

  // "It changes only the caller's cart."
  it('leaves another customer cart and product stock unchanged', async () => {
    const app = createApp();
    await addItem(app, ALICE, 'p-tea', 2);
    await applyCoupon(app, ALICE, 'WELCOME10');
    await addItem(app, BOB, 'p-tea', 4);
    await applyCoupon(app, BOB, 'FLAT200');
    const bobBefore = await readCart(app, BOB);
    await expectRemoved(app, ALICE, 50000);
    expect(await readCart(app, BOB)).toEqual(bobBefore);
    expect(await stockOf(app, 'p-tea')).toBe(40);
  });

  // "It changes only the caller's cart."
  it('does not remove any customer coupon for a request without a token', async () => {
    const app = createApp();
    await addItem(app, ALICE, 'p-tea', 2);
    await applyCoupon(app, ALICE, 'WELCOME10');
    const before = await readCart(app, ALICE);
    await removeCoupon<ErrorBody>(app);
    expect(await readCart(app, ALICE)).toEqual(before);
  });
});
