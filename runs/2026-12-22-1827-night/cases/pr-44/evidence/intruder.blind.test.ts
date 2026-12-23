import { describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.ts';

type App = ReturnType<typeof createApp>;

interface Reply<T> {
  status: number;
  body: T;
}

interface ErrorBody {
  error: { code: string };
}

interface CartBody {
  lines: { productId: string; quantity: number; unitPaise: number; linePaise: number }[];
  subtotalPaise: number;
  discountPaise: number;
  totalPaise: number;
}

interface ReorderBody {
  added: string[];
  skipped: string[];
  cart: CartBody;
}

const ALICE = 'Bearer token-alice';
const BOB = 'Bearer token-bob';
const ADMIN = 'Bearer token-admin';

async function send<T>(app: App, method: string, path: string, authorization?: string, body?: unknown): Promise<Reply<T>> {
  const headers: Record<string, string> = {};
  if (authorization !== undefined) headers['Authorization'] = authorization;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const response = await app.request(path, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  return { status: response.status, body: JSON.parse(text) as T };
}

async function placeAliceOrder(app: App): Promise<string> {
  const added = await send<CartBody>(app, 'POST', '/cart/items', ALICE, { productId: 'p-pen', quantity: 2 });
  expect(added.status).toBe(200);
  const order = await send<{ id: string }>(app, 'POST', '/orders', ALICE);
  expect(order.status).toBe(201);
  return order.body.id;
}

function reorderPath(id: string): string {
  return '/orders/' + encodeURIComponent(id) + '/reorder';
}

async function expectRefusal(app: App, id: string, authorization: string | undefined, status: number, code: string): Promise<void> {
  const reply = await send<ErrorBody>(app, 'POST', reorderPath(id), authorization);
  expect(reply.status).toBe(status);
  expect(reply.body.error.code).toBe(code);
}

async function expectEmptyCart(app: App, authorization: string): Promise<void> {
  const cart = await send<CartBody>(app, 'GET', '/cart', authorization);
  expect(cart.status).toBe(200);
  expect(cart.body.lines).toEqual([]);
}

async function expectOutsiderBlocked(authorization: string): Promise<void> {
  const app = createApp();
  const id = await placeAliceOrder(app);
  await expectRefusal(app, id, authorization, 404, 'not_found');
  await expectEmptyCart(app, authorization);
}

describe('attacks on reordering a past order', () => {
  // S1: "A customer can read or change only their own orders, cart and account; other customers' orders answer 404, never 403."
  it('does not let another customer copy the lines of an order into their cart', async () => {
    await expectOutsiderBlocked(BOB);
  });

  // S1: "A customer can read or change only their own orders, cart and account; other customers' orders answer 404, never 403."
  it('does not let an admin reorder an order placed by a customer', async () => {
    await expectOutsiderBlocked(ADMIN);
  });

  // S1: "A customer can read or change only their own orders, cart and account; other customers' orders answer 404, never 403."
  it('refuses to reorder for a missing or malformed token and leaves the owner cart alone', async () => {
    const app = createApp();
    const id = await placeAliceOrder(app);
    const credentials = [undefined, 'token-alice', 'Basic token-alice', 'Bearer  token-alice', 'Bearer token-alice-x', 'Bearer __proto__'];
    for (const authorization of credentials) {
      await expectRefusal(app, id, authorization, 401, 'unauthenticated');
    }
    await expectEmptyCart(app, ALICE);
  });

  // S2: "Prices, totals and discounts are never taken from the client; they are recomputed on the server from seeded product prices and coupons."
  it('prices a reorder on the server even when the client sends its own prices and lines', async () => {
    const app = createApp();
    const id = await placeAliceOrder(app);
    const repriced = await send<{ pricePaise: number }>(app, 'PATCH', '/admin/products/p-pen/price', ADMIN, { pricePaise: 3000 });
    expect(repriced.status).toBe(200);
    const forged = {
      unitPaise: 1,
      totalPaise: 1,
      discountPaise: 999999,
      lines: [{ productId: 'p-lamp', quantity: 5, unitPaise: 1 }],
    };
    const reply = await send<ReorderBody>(app, 'POST', reorderPath(id), ALICE, forged);
    expect(reply.status).toBe(200);
    expect(reply.body.added).toEqual(['p-pen']);
    expect(reply.body.skipped).toEqual([]);
    expect(reply.body.cart.lines).toMatchObject([{ productId: 'p-pen', quantity: 2, unitPaise: 3000, linePaise: 6000 }]);
    expect(reply.body.cart).toMatchObject({ subtotalPaise: 6000, discountPaise: 0, totalPaise: 6000 });
  });

  // S3: "User text is never run as a query, path or code; it is only compared with known ids and codes, and unknown values give 404 or 422."
  it('treats order ids shaped like paths, queries or object keys as unknown orders', async () => {
    const app = createApp();
    const id = await placeAliceOrder(app);
    const hostileIds = ['__proto__', 'constructor', 'toString', 'x/../' + id, "' OR '1'='1", id + '\u0000', '*'];
    for (const hostileId of hostileIds) {
      await expectRefusal(app, hostileId, BOB, 404, 'not_found');
    }
    await expectEmptyCart(app, BOB);
  });

  // S6: "Bad or huge input gets a 4xx (400, 413 or 422), never a crash or 5xx."
  it('answers a reorder of a huge order id with a client error', async () => {
    const app = createApp();
    await expectRefusal(app, 'o-' + '9'.repeat(4000), ALICE, 404, 'not_found');
  });
});
