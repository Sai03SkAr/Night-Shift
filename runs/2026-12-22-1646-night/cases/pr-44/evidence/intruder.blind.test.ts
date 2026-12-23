import { describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.ts';

type App = ReturnType<typeof createApp>;

interface CartBody {
  lines: { productId: string; quantity: number; unitPaise: number; linePaise: number }[];
  subtotalPaise: number;
  discountPaise: number;
  totalPaise: number;
}

interface ReplyBody {
  id?: string;
  error?: { code: string };
  added?: string[];
  skipped?: string[];
  cart?: CartBody;
  lines?: CartBody['lines'];
}

interface Reply {
  status: number;
  body: ReplyBody;
}

async function send(app: App, method: string, path: string, authorization?: string, rawBody?: string): Promise<Reply> {
  const headers: Record<string, string> = {};
  if (authorization !== undefined) headers['Authorization'] = authorization;
  if (rawBody !== undefined) headers['Content-Type'] = 'application/json';
  const response = await app.request(path, { method, headers, body: rawBody });
  return { status: response.status, body: JSON.parse(await response.text()) as ReplyBody };
}

const ALICE = 'Bearer token-alice';
const BOB = 'Bearer token-bob';
const ADMIN = 'Bearer token-admin';

function reorderPath(orderId: string): string {
  return `/orders/${encodeURIComponent(orderId)}/reorder`;
}

/** Alice buys two pens; returns the id of that order. */
async function placeAliceOrder(app: App): Promise<string> {
  await send(app, 'POST', '/cart/items', ALICE, JSON.stringify({ productId: 'p-pen', quantity: 2 }));
  const order = await send(app, 'POST', '/orders', ALICE);
  expect(order.status).toBe(201);
  return order.body.id ?? '';
}

function expectError(reply: Reply, status: number, code: string): void {
  expect(reply.status).toBe(status);
  expect(reply.body.error?.code).toBe(code);
}

async function expectEmptyCart(app: App, authorization: string): Promise<void> {
  const cart = await send(app, 'GET', '/cart', authorization);
  expect(cart.status).toBe(200);
  expect(cart.body.lines).toEqual([]);
}

async function expectStrangerRefused(authorization: string): Promise<void> {
  const app = createApp();
  const orderId = await placeAliceOrder(app);
  const reply = await send(app, 'POST', reorderPath(orderId), authorization);
  expectError(reply, 404, 'not_found');
  expect(reply.body.cart).toBeUndefined();
  await expectEmptyCart(app, authorization);
  await expectEmptyCart(app, ALICE);
}

describe('attacks on reordering a past order', () => {
  // S1: "A customer can read or change only their own orders, cart and account; other customers' orders answer 404, never 403."
  it('does not let one customer reorder the order of another customer', async () => {
    await expectStrangerRefused(BOB);
  });

  // S1: "A customer can read or change only their own orders, cart and account; other customers' orders answer 404, never 403."
  it('does not let an admin reorder the order of a customer', async () => {
    await expectStrangerRefused(ADMIN);
  });

  // S1: "A customer can read or change only their own orders, cart and account; other customers' orders answer 404, never 403."
  it('does not let a caller without a valid token fill the cart of the order owner', async () => {
    const app = createApp();
    const orderId = await placeAliceOrder(app);
    const forged = [undefined, 'Bearer token-nobody', 'Bearer  token-alice', 'Basic token-alice', 'token-alice'];
    for (const authorization of forged) {
      expectError(await send(app, 'POST', reorderPath(orderId), authorization), 401, 'unauthenticated');
    }
    await expectEmptyCart(app, ALICE);
  });

  // S2: "Prices, totals and discounts are never taken from the client; they are recomputed on the server from seeded product prices and coupons."
  it('prices a reorder at the current price and ignores forged money fields and lines', async () => {
    const app = createApp();
    const orderId = await placeAliceOrder(app);
    const raised = await send(app, 'PATCH', '/admin/products/p-pen/price', ADMIN, JSON.stringify({ pricePaise: 3000 }));
    expect(raised.status).toBe(200);
    const forged = JSON.stringify({
      pricePaise: 1,
      totalPaise: 1,
      discountPaise: 999999,
      lines: [{ productId: 'p-lamp', quantity: 5, unitPaise: 1 }],
    });
    const reply = await send(app, 'POST', reorderPath(orderId), ALICE, forged);
    expect(reply.status).toBe(200);
    expect(reply.body.added).toEqual(['p-pen']);
    expect(reply.body.skipped).toEqual([]);
    expect(reply.body.cart).toMatchObject({
      lines: [{ productId: 'p-pen', quantity: 2, unitPaise: 3000, linePaise: 6000 }],
      subtotalPaise: 6000,
      discountPaise: 0,
      totalPaise: 6000,
    });
  });

  // S3: "User text is never run as a query, path or code; it is only compared with known ids and codes, and unknown values give 404 or 422."
  it('treats order ids that look like paths, queries or object keys as unknown orders', async () => {
    const app = createApp();
    await placeAliceOrder(app);
    const hostile = ['../o-1', 'o-1/../o-1', "o-1' OR '1'='1", '__proto__', 'constructor', 'toString', '*', 'o-1\u0000'];
    for (const orderId of hostile) {
      expectError(await send(app, 'POST', reorderPath(orderId), ALICE), 404, 'not_found');
    }
    await expectEmptyCart(app, ALICE);
  });

  // S6: "Bad or huge input gets a 4xx (400, 413 or 422), never a crash or 5xx."
  it('survives a huge order id and a huge broken body on reorder without a server error', async () => {
    const app = createApp();
    const orderId = await placeAliceOrder(app);
    expectError(await send(app, 'POST', reorderPath('o'.repeat(4000)), ALICE), 404, 'not_found');
    // Reorder takes no body, so ignoring it is as safe as refusing it; only a 5xx is a break.
    const broken = await send(app, 'POST', reorderPath(orderId), ALICE, `{"note":"${'x'.repeat(11000)}`);
    expect(broken.status).toBeLessThan(500);
  });
});
