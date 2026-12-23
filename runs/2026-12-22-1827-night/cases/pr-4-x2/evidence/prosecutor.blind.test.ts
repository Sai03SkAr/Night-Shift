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

async function addLine(app: App, token: string, productId: string, quantity: number): Promise<void> {
  const reply = await send<CartBody>(app, 'POST', '/cart/items', token, { productId, quantity });
  expect(reply.status).toBe(200);
}

function setQuantity<T = CartBody>(app: App, token: string, productId: string, quantity: number): Promise<Reply<T>> {
  return send<T>(app, 'PATCH', `/cart/items/${productId}`, token, { quantity });
}

async function readCart(app: App, token: string): Promise<CartBody> {
  const reply = await send<CartBody>(app, 'GET', '/cart', token);
  return reply.body;
}

async function expectRefusal(app: App, productId: string, quantity: number, status: number, code: string): Promise<void> {
  const reply = await setQuantity<ErrorBody>(app, ALICE, productId, quantity);
  expect(reply.status).toBe(status);
  expect(reply.body.error.code).toBe(code);
}

// Notebook has stock 60, so adding 50 and then 10 builds a line above the quantity limit of 50.
async function appWithSixtyNotebooks(): Promise<App> {
  const app = createApp();
  await addLine(app, ALICE, 'p-book', 50);
  await addLine(app, ALICE, 'p-book', 10);
  return app;
}

describe('changing the quantity of a cart line: boundaries in combination', () => {
  // "Anything else gives `422 invalid_input`."
  it('calls fifty one and the current sixty invalid on a line that already holds sixty', async () => {
    const app = await appWithSixtyNotebooks();

    await expectRefusal(app, 'p-book', 51, 422, 'invalid_input');
    await expectRefusal(app, 'p-book', 60, 422, 'invalid_input');

    const cart = await readCart(app, ALICE);
    expect(cart.lines).toMatchObject([{ productId: 'p-book', quantity: 60, linePaise: 594000 }]);
  });

  // "`quantity` is an integer from 0 to 50."
  it('lowers a line of sixty to the limit of fifty', async () => {
    const app = await appWithSixtyNotebooks();

    const reply = await setQuantity(app, ALICE, 'p-book', 50);

    expect(reply.status).toBe(200);
    expect(reply.body.lines).toMatchObject([{ productId: 'p-book', quantity: 50, linePaise: 495000 }]);
    expect(reply.body.totalPaise).toBe(495000);
  });

  // "A quantity above the product's stock gives `409 out_of_stock` and leaves the cart unchanged."
  it('calls the top valid quantity of fifty out of stock for a lamp with five in stock and keeps the couponed cart', async () => {
    const app = createApp();
    await addLine(app, ALICE, 'p-lamp', 2);
    await addLine(app, ALICE, 'p-pen', 3);
    const couponed = await send<CartBody>(app, 'POST', '/cart/coupon', ALICE, { code: 'WELCOME10' });
    expect(couponed.status).toBe(200);

    await expectRefusal(app, 'p-lamp', 50, 409, 'out_of_stock');

    const cart = await readCart(app, ALICE);
    expect(cart.lines).toMatchObject([
      { productId: 'p-lamp', quantity: 2, linePaise: 259800 },
      { productId: 'p-pen', quantity: 3, linePaise: 6000 },
    ]);
    expect(cart).toMatchObject({ subtotalPaise: 265800, discountPaise: 26580, totalPaise: 239220, coupon: 'WELCOME10' });
  });

  // "Exactly the stock is allowed."
  it('allows all five lamps again once a refund has put them back in stock', async () => {
    const app = createApp();
    await addLine(app, ALICE, 'p-lamp', 1);
    await addLine(app, BOB, 'p-lamp', 5);
    const order = await send<{ id: string }>(app, 'POST', '/orders', BOB);
    expect(order.status).toBe(201);
    await expectRefusal(app, 'p-lamp', 1, 409, 'out_of_stock');
    const refund = await send<{ status: string }>(app, 'POST', `/orders/${order.body.id}/refund`, BOB);
    expect(refund.status).toBe(200);

    const reply = await setQuantity(app, ALICE, 'p-lamp', 5);

    expect(reply.status).toBe(200);
    expect(reply.body.lines).toMatchObject([{ productId: 'p-lamp', quantity: 5, linePaise: 649500 }]);
  });

  // "A product that is not in the cart gives `404 not_found`, even when it exists in the shop."
  it('does not bring back a line that was deleted or set to zero', async () => {
    const app = createApp();
    await addLine(app, ALICE, 'p-tea', 2);
    await addLine(app, ALICE, 'p-rice', 2);
    const deleted = await send<CartBody>(app, 'DELETE', '/cart/items/p-tea', ALICE);
    expect(deleted.status).toBe(200);
    const zeroed = await setQuantity(app, ALICE, 'p-rice', 0);
    expect(zeroed.status).toBe(200);

    await expectRefusal(app, 'p-tea', 3, 404, 'not_found');
    await expectRefusal(app, 'p-rice', 1, 404, 'not_found');

    const cart = await readCart(app, ALICE);
    expect(cart.lines).toEqual([]);
    expect(cart.totalPaise).toBe(0);
  });

  // "`PATCH /cart/items/:productId` with `{ "quantity": n }` sets the line to exactly `n` and returns `200` with the cart."
  it('changes only the line of the caller when two customers hold the same product', async () => {
    const app = createApp();
    await addLine(app, ALICE, 'p-pen', 3);
    await addLine(app, BOB, 'p-pen', 7);

    const reply = await setQuantity(app, BOB, 'p-pen', 11);

    expect(reply.status).toBe(200);
    expect(reply.body.lines).toMatchObject([{ productId: 'p-pen', quantity: 11, linePaise: 22000 }]);
    const other = await readCart(app, ALICE);
    expect(other.lines).toMatchObject([{ productId: 'p-pen', quantity: 3, linePaise: 6000 }]);
    expect(other.totalPaise).toBe(6000);
  });

  // "`0` removes the line."
  it('removes a line of sixty when it is set to zero', async () => {
    const app = await appWithSixtyNotebooks();

    const reply = await setQuantity(app, ALICE, 'p-book', 0);

    expect(reply.status).toBe(200);
    expect(reply.body.lines).toEqual([]);
    expect(reply.body.totalPaise).toBe(0);
  });
});
