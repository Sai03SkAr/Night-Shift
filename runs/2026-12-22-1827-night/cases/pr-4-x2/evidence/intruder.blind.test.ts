import { describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.ts';

type App = ReturnType<typeof createApp>;

interface Body {
  lines: { productId: string; quantity: number; unitPaise: number; linePaise: number }[];
  subtotalPaise: number;
  discountPaise: number;
  totalPaise: number;
  error?: { code: string };
}

interface Reply {
  status: number;
  body: Body;
}

const ALICE = 'Bearer token-alice';
const BOB = 'Bearer token-bob';
const ADMIN = 'Bearer token-admin';
const TEA_LINE = '/cart/items/p-tea';

async function send(app: App, method: string, path: string, authorization: string, body?: unknown): Promise<Reply> {
  const headers: Record<string, string> = { Authorization: authorization };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const response = await app.request(path, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: response.status, body: (await response.json()) as Body };
}

async function appWithTea(...owners: string[]): Promise<App> {
  const app = createApp();
  for (const owner of owners) {
    const added = await send(app, 'POST', '/cart/items', owner, { productId: 'p-tea', quantity: 3 });
    expect(added.status).toBe(200);
  }
  return app;
}

async function teaQuantities(app: App, owner: string): Promise<number[]> {
  const cart = await send(app, 'GET', '/cart', owner);
  expect(cart.status).toBe(200);
  return cart.body.lines.map((line) => line.quantity);
}

async function expectAllUnauthenticated(authorizations: string[]): Promise<void> {
  const app = await appWithTea(ALICE);
  for (const authorization of authorizations) {
    for (const quantity of [9, 0]) {
      const reply = await send(app, 'PATCH', TEA_LINE, authorization, { quantity });
      expect(reply.status, authorization).toBe(401);
      expect(reply.body.error?.code, authorization).toBe('unauthenticated');
    }
  }
  expect(await teaQuantities(app, ALICE)).toEqual([3]);
}

describe('attacks on changing the quantity of a cart line', () => {
  // S1: "A customer can read or change only their own orders, cart and account; other customers' orders answer 404, never 403."
  it('rejects malformed authorization headers that still contain the token of alice', async () => {
    await expectAllUnauthenticated([
      'token-alice',
      'Basic token-alice',
      'Bearer  token-alice',
      'Bearer token-alice token-bob',
      'Bearer token-alice, Bearer token-bob',
      'Bearer TOKEN-ALICE',
    ]);
  });

  // S1: "A customer can read or change only their own orders, cart and account; other customers' orders answer 404, never 403."
  it('rejects bearer tokens named after built in object properties', async () => {
    await expectAllUnauthenticated(['Bearer __proto__', 'Bearer constructor', 'Bearer toString', 'Bearer hasOwnProperty']);
  });

  // S1: "A customer can read or change only their own orders, cart and account; other customers' orders answer 404, never 403."
  it('does not let the admin change or remove a line in the cart of a customer', async () => {
    const app = await appWithTea(ALICE);
    for (const quantity of [9, 0]) {
      const reply = await send(app, 'PATCH', TEA_LINE, ADMIN, { quantity });
      expect(reply.status).toBe(404);
      expect(reply.body.error?.code).toBe('not_found');
    }
    expect(await teaQuantities(app, ALICE)).toEqual([3]);
    expect(await teaQuantities(app, ADMIN)).toEqual([]);
  });

  // S1: "A customer can read or change only their own orders, cart and account; other customers' orders answer 404, never 403."
  it('changes only the line of the caller when two customers hold the same product', async () => {
    const app = await appWithTea(ALICE, BOB);
    const raised = await send(app, 'PATCH', TEA_LINE, BOB, { quantity: 40 });
    expect(raised.status).toBe(200);
    expect(await teaQuantities(app, ALICE)).toEqual([3]);
    const removed = await send(app, 'PATCH', TEA_LINE, BOB, { quantity: 0 });
    expect(removed.status).toBe(200);
    expect(await teaQuantities(app, BOB)).toEqual([]);
    expect(await teaQuantities(app, ALICE)).toEqual([3]);
  });

  // S2: "Prices, totals and discounts are never taken from the client; they are recomputed on the server from seeded product prices and coupons."
  it('ignores prices and a coupon smuggled in the query string of a quantity change', async () => {
    const app = await appWithTea(ALICE);
    const path = `${TEA_LINE}?unitPaise=1&linePaise=1&totalPaise=1&discountPaise=99999&coupon=WELCOME10`;
    const changed = await send(app, 'PATCH', path, ALICE, { quantity: 4 });
    expect(changed.status).toBe(200);
    expect(changed.body.lines).toMatchObject([{ productId: 'p-tea', quantity: 4, unitPaise: 25000, linePaise: 100000 }]);
    expect(changed.body).toMatchObject({ subtotalPaise: 100000, discountPaise: 0, totalPaise: 100000, coupon: null });
    const order = await send(app, 'POST', '/orders', ALICE);
    expect(order.status).toBe(201);
    expect(order.body).toMatchObject({ discountPaise: 0, totalPaise: 100000 });
  });
});
