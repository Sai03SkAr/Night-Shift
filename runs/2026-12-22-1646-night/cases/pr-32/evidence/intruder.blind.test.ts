import { describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.ts';

type App = ReturnType<typeof createApp>;

interface CartBody {
  lines: { productId: string; quantity: number; unitPaise: number; linePaise: number }[];
  subtotalPaise: number;
  discountPaise: number;
  totalPaise: number;
  coupon: string | null;
}

interface ErrorBody {
  error: { code: string };
}

interface Request {
  authorization?: string;
  body?: string;
}

const ALICE: Request = { authorization: 'Bearer token-alice' };
const BOB: Request = { authorization: 'Bearer token-bob' };

const EMPTY_CART: CartBody = { lines: [], subtotalPaise: 0, discountPaise: 0, totalPaise: 0, coupon: null };

async function send<T>(app: App, method: string, path: string, request: Request) {
  const headers: Record<string, string> = {};
  if (request.authorization !== undefined) headers['Authorization'] = request.authorization;
  if (request.body !== undefined) headers['Content-Type'] = 'application/json';
  const response = await app.request(path, { method, headers, body: request.body });
  return { status: response.status, body: JSON.parse(await response.text()) as T };
}

async function readCart(app: App, caller: Request): Promise<CartBody> {
  const reply = await send<CartBody>(app, 'GET', '/cart', caller);
  expect(reply.status).toBe(200);
  return reply.body;
}

async function appWithAliceCart() {
  const app = createApp();
  const added = await send<CartBody>(app, 'POST', '/cart/items', {
    ...ALICE,
    body: JSON.stringify({ productId: 'p-tea', quantity: 2 }),
  });
  expect(added.status).toBe(200);
  const couponed = await send<CartBody>(app, 'POST', '/cart/coupon', {
    ...ALICE,
    body: JSON.stringify({ code: 'WELCOME10' }),
  });
  expect(couponed.status).toBe(200);
  return { app, cart: couponed.body };
}

async function expectRefused(app: App, path: string, request: Request, status: number, code: string) {
  const reply = await send<ErrorBody>(app, 'DELETE', path, request);
  expect(reply.status).toBe(status);
  expect(reply.body.error.code).toBe(code);
}

describe('attacks on emptying the cart and removing cart lines', () => {
  // S1: "A customer can read or change only their own orders, cart and account; other customers' orders answer 404, never 403."
  it('does not let Bob empty the cart of Alice by naming her in the query or body', async () => {
    const { app, cart } = await appWithAliceCart();
    const reply = await send<CartBody>(app, 'DELETE', '/cart?userId=alice&user=alice', {
      ...BOB,
      body: JSON.stringify({ userId: 'alice', user: 'alice', id: 'alice' }),
    });
    expect(reply.status).toBe(200);
    expect(reply.body).toEqual(EMPTY_CART);
    expect(await readCart(app, ALICE)).toEqual(cart);
  });

  // S1: "A customer can read or change only their own orders, cart and account; other customers' orders answer 404, never 403."
  it('refuses to empty or edit a cart for missing, malformed or unknown tokens', async () => {
    const { app, cart } = await appWithAliceCart();
    const badHeaders = [
      undefined,
      'token-alice',
      'Bearer',
      'Bearer  token-alice',
      'Bearer token-alice extra',
      'Basic token-alice',
      'Bearer alice',
      'Bearer constructor',
      'Bearer __proto__',
    ];
    for (const authorization of badHeaders) {
      await expectRefused(app, '/cart', { authorization }, 401, 'unauthenticated');
      await expectRefused(app, '/cart/items/p-tea', { authorization }, 401, 'unauthenticated');
    }
    expect(await readCart(app, ALICE)).toEqual(cart);
  });

  // S1: "A customer can read or change only their own orders, cart and account; other customers' orders answer 404, never 403."
  it('does not let Bob remove a line that is only in the cart of Alice', async () => {
    const { app, cart } = await appWithAliceCart();
    await expectRefused(app, '/cart/items/p-tea?userId=alice', BOB, 404, 'not_found');
    expect(await readCart(app, ALICE)).toEqual(cart);
  });

  // S3: "User text is never run as a query, path or code; it is only compared with known ids and codes, and unknown values give 404 or 422."
  it('treats path, query and object-key shaped product ids as unknown when removing a line', async () => {
    const { app, cart } = await appWithAliceCart();
    const hostileIds = [
      '..%2Fp-tea',
      'p-tea%2F..',
      'p-tea%00',
      '*',
      "p-tea'%20OR%20'1'%3D'1",
      '__proto__',
      'constructor',
      'x'.repeat(3000),
    ];
    for (const id of hostileIds) {
      await expectRefused(app, `/cart/items/${id}`, ALICE, 404, 'not_found');
    }
    expect(await readCart(app, ALICE)).toEqual(cart);
  });

  // S2: "Prices, totals and discounts are never taken from the client; they are recomputed on the server from seeded product prices and coupons."
  it('ignores client money fields sent while emptying the cart', async () => {
    const { app } = await appWithAliceCart();
    const reply = await send<CartBody>(app, 'DELETE', '/cart?totalPaise=-5000&discountPaise=99999', {
      ...ALICE,
      body: JSON.stringify({ totalPaise: -5000, subtotalPaise: 1, discountPaise: 99999, coupon: 'FLAT200' }),
    });
    expect(reply.status).toBe(200);
    expect(reply.body).toEqual(EMPTY_CART);
    const refilled = await send<CartBody>(app, 'POST', '/cart/items', {
      ...ALICE,
      body: JSON.stringify({ productId: 'p-pen', quantity: 1 }),
    });
    expect(refilled.status).toBe(200);
    expect(refilled.body).toMatchObject({ subtotalPaise: 2000, discountPaise: 0, totalPaise: 2000, coupon: null });
  });

  // S6: "Bad or huge input gets a 4xx (400, 413 or 422), never a crash or 5xx."
  it('does not crash when emptying the cart with broken or oversized bodies', async () => {
    const bodies = ['{"lines":', 'null', '[1,2,3]', '"cart"', '['.repeat(4000), JSON.stringify({ pad: 'x'.repeat(4000) })];
    for (const body of bodies) {
      const { app } = await appWithAliceCart();
      const reply = await send<CartBody>(app, 'DELETE', '/cart', { ...ALICE, body });
      // The route needs no body, so ignoring it with 200 is as safe as rejecting it.
      expect([200, 400, 413, 422]).toContain(reply.status);
    }
  });
});
