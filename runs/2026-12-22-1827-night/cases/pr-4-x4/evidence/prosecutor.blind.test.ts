import { describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.ts';

type App = ReturnType<typeof createApp>;

interface Line {
  productId: string;
  quantity: number;
}

interface Body {
  lines: Line[];
  totalPaise: number;
  stock: number;
  error: { code: string };
}

interface Reply {
  status: number;
  body: Body;
}

const ALICE = 'token-alice';
const BOB = 'token-bob';
const ADMIN = 'token-admin';

async function send(app: App, method: string, path: string, token: string, rawBody?: string): Promise<Reply> {
  const headers: Record<string, string> = { Authorization: `Bearer ${token}` };
  if (rawBody !== undefined) headers['Content-Type'] = 'application/json';
  const response = await app.request(path, { method, headers, body: rawBody });
  return { status: response.status, body: (await response.json()) as Body };
}

async function add(app: App, token: string, productId: string, quantity: number): Promise<void> {
  const reply = await send(app, 'POST', '/cart/items', token, JSON.stringify({ productId, quantity }));
  expect(reply.status).toBe(200);
}

function patchRaw(app: App, token: string, productId: string, rawBody: string): Promise<Reply> {
  return send(app, 'PATCH', `/cart/items/${productId}`, token, rawBody);
}

function patch(app: App, token: string, productId: string, quantity: number): Promise<Reply> {
  return patchRaw(app, token, productId, JSON.stringify({ quantity }));
}

function quantities(reply: Reply): [string, number][] {
  return reply.body.lines.map((line) => [line.productId, line.quantity]);
}

function expectError(reply: Reply, status: number, code: string): void {
  expect(reply.status).toBe(status);
  expect(reply.body.error.code).toBe(code);
}

function expectLines(reply: Reply, lines: [string, number][], totalPaise: number): void {
  expect(reply.status).toBe(200);
  expect(quantities(reply)).toEqual(lines);
  expect(reply.body.totalPaise).toBe(totalPaise);
}

async function expectCart(app: App, token: string, lines: [string, number][], totalPaise: number): Promise<void> {
  expectLines(await send(app, 'GET', '/cart', token), lines, totalPaise);
}

async function stockOf(app: App, productId: string): Promise<number> {
  return (await send(app, 'GET', `/products/${productId}`, ALICE)).body.stock;
}

describe('changing the quantity of a cart line, further boundaries', () => {
  // "A quantity above the product's stock gives `409 out_of_stock` and leaves the cart unchanged."
  it('refuses to re-set a line to its own quantity once that is more than the remaining stock', async () => {
    const app = createApp();
    await add(app, ALICE, 'p-lamp', 5);
    await add(app, BOB, 'p-lamp', 3);
    expect((await send(app, 'POST', '/orders', BOB)).status).toBe(201);

    const reply = await patch(app, ALICE, 'p-lamp', 5);

    expectError(reply, 409, 'out_of_stock');
    await expectCart(app, ALICE, [['p-lamp', 5]], 649500);
    expect(await stockOf(app, 'p-lamp')).toBe(2);
  });

  // "A quantity above the product's stock gives `409 out_of_stock` and leaves the cart unchanged."
  it('places an order for the old quantity after a change above stock was refused', async () => {
    const app = createApp();
    await add(app, ALICE, 'p-lamp', 2);
    expectError(await patch(app, ALICE, 'p-lamp', 6), 409, 'out_of_stock');

    const order = await send(app, 'POST', '/orders', ALICE);

    expect(order.status).toBe(201);
    expect(quantities(order)).toEqual([['p-lamp', 2]]);
    expect(order.body.totalPaise).toBe(259800);
    expect(await stockOf(app, 'p-lamp')).toBe(3);
  });

  // "`quantity` is an integer from 0 to 50."
  it('allows two lines of fifty each because the limit is per line', async () => {
    const app = createApp();
    await add(app, ALICE, 'p-pen', 1);
    await add(app, ALICE, 'p-soap', 1);
    expect((await patch(app, ALICE, 'p-pen', 50)).status).toBe(200);

    const reply = await patch(app, ALICE, 'p-soap', 50);

    expectLines(reply, [['p-pen', 50], ['p-soap', 50]], 325000);
  });

  // "`quantity` is an integer from 0 to 50."
  it('accepts fifty written with an exponent', async () => {
    const app = createApp();
    await add(app, ALICE, 'p-pen', 2);

    const reply = await patchRaw(app, ALICE, 'p-pen', '{"quantity":5e1}');

    expectLines(reply, [['p-pen', 50]], 100000);
  });

  // "Anything else gives `422 invalid_input`."
  it('refuses fifty one written with an exponent and keeps the line', async () => {
    const app = createApp();
    await add(app, ALICE, 'p-pen', 2);

    const reply = await patchRaw(app, ALICE, 'p-pen', '{"quantity":5.1e1}');

    expectError(reply, 422, 'invalid_input');
    await expectCart(app, ALICE, [['p-pen', 2]], 4000);
  });

  // "`0` removes the line."
  it('removes the line when zero is written as minus zero', async () => {
    const app = createApp();
    await add(app, ALICE, 'p-pen', 2);
    await add(app, ALICE, 'p-tea', 1);

    const reply = await patchRaw(app, ALICE, 'p-pen', '{"quantity":-0}');

    expectLines(reply, [['p-tea', 1]], 25000);
  });

  // "`PATCH /cart/items/:productId` with `{ "quantity": n }` sets the line to exactly `n` and returns `200` with the cart."
  it('changes the line named in the path even when the body names another product', async () => {
    const app = createApp();
    await add(app, ALICE, 'p-pen', 1);
    await add(app, ALICE, 'p-tea', 1);

    const reply = await patchRaw(app, ALICE, 'p-pen', '{"quantity":4,"productId":"p-tea"}');

    expectLines(reply, [['p-pen', 4], ['p-tea', 1]], 33000);
  });

  // "A product that is not in the cart gives `404 not_found`, even when it exists in the shop."
  it('answers not found for a path product outside the cart even when the body names one inside it', async () => {
    const app = createApp();
    await add(app, ALICE, 'p-tea', 1);

    const reply = await patchRaw(app, ALICE, 'p-pen', '{"quantity":4,"productId":"p-tea"}');

    expectError(reply, 404, 'not_found');
    await expectCart(app, ALICE, [['p-tea', 1]], 25000);
  });

  // "`PATCH /cart/items/:productId` with `{ "quantity": n }` sets the line to exactly `n` and returns `200` with the cart."
  it('lets the admin set a line in their own cart without touching a customer cart', async () => {
    const app = createApp();
    await add(app, ADMIN, 'p-book', 1);
    await add(app, ALICE, 'p-book', 2);

    const reply = await patch(app, ADMIN, 'p-book', 7);

    expectLines(reply, [['p-book', 7]], 69300);
    await expectCart(app, ALICE, [['p-book', 2]], 19800);
  });
});
