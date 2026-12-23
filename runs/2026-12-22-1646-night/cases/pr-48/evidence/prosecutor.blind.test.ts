import { describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.ts';

type App = ReturnType<typeof createApp>;

interface Reply<T> {
  status: number;
  body: T;
}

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

async function addItem(app: App, token: string, productId: string, quantity: number): Promise<void> {
  const reply = await send<CartBody>(app, 'POST', '/cart/items', token, { productId, quantity });
  expect(reply.status).toBe(200);
}

async function applyCoupon(app: App, token: string, code: string): Promise<CartBody> {
  const reply = await send<CartBody>(app, 'POST', '/cart/coupon', token, { code });
  expect(reply.status).toBe(200);
  expect(reply.body.coupon).toBe(code);
  return reply.body;
}

async function readCart(app: App, token: string): Promise<CartBody> {
  const reply = await send<CartBody>(app, 'GET', '/cart', token);
  expect(reply.status).toBe(200);
  return reply.body;
}

function removeCoupon(app: App, token: string): Promise<Reply<CartBody>> {
  return send<CartBody>(app, 'DELETE', '/cart/coupon', token);
}

function expectWithoutCoupon(cart: CartBody, subtotalPaise: number): void {
  expect(cart.coupon).toBeNull();
  expect(cart.discountPaise).toBe(0);
  expect(cart.subtotalPaise).toBe(subtotalPaise);
  expect(cart.totalPaise).toBe(subtotalPaise);
}

async function expectRemoved(app: App, token: string, subtotalPaise: number): Promise<void> {
  const reply = await removeCoupon(app, token);
  expect(reply.status).toBe(200);
  expectWithoutCoupon(reply.body, subtotalPaise);
  expectWithoutCoupon(await readCart(app, token), subtotalPaise);
}

async function expectNoCouponError(app: App, token: string): Promise<void> {
  const reply = await send<ErrorBody>(app, 'DELETE', '/cart/coupon', token);
  expect(reply.status).toBe(409);
  expect(reply.body.error.code).toBe('no_coupon');
}

describe('removing a coupon from the cart', () => {
  // "`DELETE /cart/coupon` removes the coupon and returns `200` with the cart, `coupon` null and `discountPaise` 0."
  it('removes a flat coupon from a cart sitting exactly on the coupon minimum', async () => {
    const app = createApp();
    await addItem(app, ALICE, 'p-tea', 4);
    const before = await applyCoupon(app, ALICE, 'FLAT200');
    expect(before.discountPaise).toBe(20000);

    await expectRemoved(app, ALICE, 100000);
  });

  // "`DELETE /cart/coupon` removes the coupon and returns `200` with the cart, `coupon` null and `discountPaise` 0."
  it('removes a coupon that gives no discount because the cart fell below its minimum', async () => {
    const app = createApp();
    await addItem(app, ALICE, 'p-tea', 4);
    await applyCoupon(app, ALICE, 'FLAT200');
    const lowered = await send<CartBody>(app, 'PATCH', '/cart/items/p-tea', ALICE, { quantity: 3 });
    expect(lowered.body.coupon).toBe('FLAT200');
    expect(lowered.body.discountPaise).toBe(0);

    await expectRemoved(app, ALICE, 75000);

    await addItem(app, ALICE, 'p-tea', 1);
    expectWithoutCoupon(await readCart(app, ALICE), 100000);
  });

  // "`DELETE /cart/coupon` removes the coupon and returns `200` with the cart, `coupon` null and `discountPaise` 0."
  it('removes a coupon that expired while it was on the cart', async () => {
    let clock = new Date('2027-01-05T23:59:59.999Z');
    const app = createApp({ now: () => clock });
    await addItem(app, ALICE, 'p-lamp', 1);
    await applyCoupon(app, ALICE, 'NEWYEAR25');
    clock = new Date('2027-01-06T00:00:00.000Z');

    await expectRemoved(app, ALICE, 129900);
  });

  // "`DELETE /cart/coupon` removes the coupon and returns `200` with the cart, `coupon` null and `discountPaise` 0."
  it('removes a coupon from a cart that has no lines', async () => {
    const app = createApp();
    await applyCoupon(app, ALICE, 'WELCOME10');

    await expectRemoved(app, ALICE, 0);
  });

  // "With no coupon on the cart it gives `409 no_coupon`."
  it('refuses with no_coupon when a coupon was never applied, whether the cart is empty or not', async () => {
    const app = createApp();
    await expectNoCouponError(app, ALICE);

    await addItem(app, ALICE, 'p-pen', 1);
    await expectNoCouponError(app, ALICE);
  });

  // "With no coupon on the cart it gives `409 no_coupon`."
  it('refuses a second removal with no_coupon', async () => {
    const app = createApp();
    await addItem(app, ALICE, 'p-book', 2);
    await applyCoupon(app, ALICE, 'WELCOME10');
    await expectRemoved(app, ALICE, 19800);

    await expectNoCouponError(app, ALICE);
  });

  // "Cart lines are not touched, and a coupon can be applied again afterwards."
  it('keeps every cart line with the same order and quantity', async () => {
    const app = createApp();
    await addItem(app, ALICE, 'p-soap', 2);
    await addItem(app, ALICE, 'p-rice', 1);
    await applyCoupon(app, ALICE, 'WELCOME10');
    const lines = [
      { productId: 'p-soap', name: 'Neem Soap', quantity: 2, unitPaise: 4500, linePaise: 9000 },
      { productId: 'p-rice', name: 'Basmati Rice', quantity: 1, unitPaise: 18000, linePaise: 18000 },
    ];

    const removed = await removeCoupon(app, ALICE);

    expect(removed.body.lines).toEqual(lines);
    expect((await readCart(app, ALICE)).lines).toEqual(lines);
  });

  // "Cart lines are not touched, and a coupon can be applied again afterwards."
  it('lets the same or another coupon be applied after a removal', async () => {
    const app = createApp();
    await addItem(app, ALICE, 'p-tea', 4);
    await applyCoupon(app, ALICE, 'WELCOME10');
    await expectRemoved(app, ALICE, 100000);

    const same = await applyCoupon(app, ALICE, 'WELCOME10');
    expect(same.discountPaise).toBe(10000);
    expect(same.totalPaise).toBe(90000);

    await expectRemoved(app, ALICE, 100000);
    const other = await applyCoupon(app, ALICE, 'FLAT200');
    expect(other.discountPaise).toBe(20000);
    expect(other.totalPaise).toBe(80000);
  });

  // "It changes only the caller's cart."
  it('leaves another customer coupon and the product stock as they were', async () => {
    const app = createApp();
    await addItem(app, BOB, 'p-soap', 5);
    const bobBefore = await applyCoupon(app, BOB, 'WELCOME10');
    await addItem(app, ALICE, 'p-tea', 2);
    await applyCoupon(app, ALICE, 'WELCOME10');

    await expectRemoved(app, ALICE, 50000);

    expect(await readCart(app, BOB)).toEqual(bobBefore);
    const tea = await send<{ stock: number }>(app, 'GET', '/products/p-tea', ALICE);
    expect(tea.body.stock).toBe(40);
  });

  // "It changes only the caller's cart."
  it('does not remove another customer coupon when the caller has none', async () => {
    const app = createApp();
    await addItem(app, ALICE, 'p-tea', 2);
    const aliceBefore = await applyCoupon(app, ALICE, 'WELCOME10');

    await expectNoCouponError(app, BOB);

    expect(await readCart(app, ALICE)).toEqual(aliceBefore);
  });
});
