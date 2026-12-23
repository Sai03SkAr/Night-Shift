import { describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.ts';

type App = ReturnType<typeof createApp>;

interface Body {
  lines?: { productId: string; quantity: number; unitPaise: number; linePaise: number }[];
  subtotalPaise?: number;
  discountPaise?: number;
  totalPaise?: number;
  coupon?: string | null;
  error?: { code: string };
}

interface Reply {
  status: number;
  body: Body;
}

const EMPTY_CART = { lines: [], subtotalPaise: 0, discountPaise: 0, totalPaise: 0, coupon: null };

async function sendRaw(app: App, method: string, path: string, authorization?: string, body?: string): Promise<Reply> {
  const headers: Record<string, string> = {};
  if (authorization !== undefined) headers['Authorization'] = authorization;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const response = await app.request(path, { method, headers, body });
  return { status: response.status, body: JSON.parse(await response.text()) as Body };
}

function send(app: App, method: string, path: string, token: string, body?: unknown): Promise<Reply> {
  const text = body === undefined ? undefined : JSON.stringify(body);
  return sendRaw(app, method, path, `Bearer ${token}`, text);
}

async function appWithAliceCart(): Promise<{ app: App; cart: Body }> {
  const app = createApp();
  const added = await send(app, 'POST', '/cart/items', 'token-alice', { productId: 'p-tea', quantity: 2 });
  expect(added.status).toBe(200);
  const discounted = await send(app, 'POST', '/cart/coupon', 'token-alice', { code: 'WELCOME10' });
  expect(discounted.status).toBe(200);
  expect(discounted.body.totalPaise).toBe(45000);
  return { app, cart: discounted.body };
}

async function expectAliceCart(app: App, cart: Body): Promise<void> {
  const after = await send(app, 'GET', '/cart', 'token-alice');
  expect(after.status).toBe(200);
  expect(after.body).toEqual(cart);
}

function outcome(reply: Reply): string {
  return reply.status === 200 ? '200' : `${reply.status} ${reply.body.error?.code}`;
}

describe('attacks on emptying the cart and removing cart lines', () => {
  // S1: "A customer can read or change only their own orders, cart and account"
  it('does not let Bob empty the cart of Alice by naming her in the query or body', async () => {
    const { app, cart } = await appWithAliceCart();
    const reply = await send(app, 'DELETE', '/cart?userId=alice&user=alice', 'token-bob', {
      userId: 'alice',
      customer: 'alice',
      id: 'alice',
    });
    expect(reply.status).toBe(200);
    expect(reply.body).toEqual(EMPTY_CART);
    await expectAliceCart(app, cart);
  });

  // S1: "A customer can read or change only their own orders, cart and account"
  it('refuses to empty a cart for a missing, malformed or unknown token', async () => {
    const { app, cart } = await appWithAliceCart();
    const attempts = [undefined, '', 'token-alice', 'Bearer', 'Bearer  token-alice', 'Basic token-alice', 'Bearer alice'];
    for (const authorization of attempts) {
      const reply = await sendRaw(app, 'DELETE', '/cart', authorization);
      expect(outcome(reply)).toBe('401 unauthenticated');
    }
    await expectAliceCart(app, cart);
  });

  // S1: "A customer can read or change only their own orders, cart and account"
  it('does not let Bob remove a line from the cart of Alice', async () => {
    const { app, cart } = await appWithAliceCart();
    const reply = await send(app, 'DELETE', '/cart/items/p-tea?userId=alice', 'token-bob', { userId: 'alice' });
    expect(outcome(reply)).toBe('404 not_found');
    await expectAliceCart(app, cart);
  });

  // S2: "Prices, totals and discounts are never taken from the client; they are recomputed on the server from seeded product prices and coupons."
  it('ignores forged totals, discounts and prices sent while emptying the cart', async () => {
    const { app } = await appWithAliceCart();
    const reply = await send(app, 'DELETE', '/cart', 'token-alice', {
      lines: [{ productId: 'p-lamp', quantity: 1, unitPaise: 1, linePaise: 1 }],
      subtotalPaise: -100000,
      discountPaise: 100000,
      totalPaise: -100000,
      coupon: 'FLAT200',
    });
    expect(reply.status).toBe(200);
    expect(reply.body).toEqual(EMPTY_CART);
    const next = await send(app, 'POST', '/cart/items', 'token-alice', { productId: 'p-pen', quantity: 1 });
    expect(next.status).toBe(200);
    expect(next.body).toMatchObject({ subtotalPaise: 2000, discountPaise: 0, totalPaise: 2000, coupon: null });
  });

  // S3: "User text is never run as a query, path or code; it is only compared with known ids and codes, and unknown values give 404 or 422."
  it('treats path-like, query-like and huge product ids as unknown when removing a line', async () => {
    const { app, cart } = await appWithAliceCart();
    const ids = [
      'p-tea/../p-tea',
      '../../cart',
      '*',
      "p-tea' OR '1'='1",
      '{"$ne":null}',
      '__proto__',
      'constructor',
      'x'.repeat(4000),
    ];
    for (const id of ids) {
      const reply = await send(app, 'DELETE', `/cart/items/${encodeURIComponent(id)}`, 'token-alice');
      expect(outcome(reply)).toBe('404 not_found');
    }
    await expectAliceCart(app, cart);
  });

  // S6: "Bad or huge input gets a 4xx (400, 413 or 422), never a crash or 5xx."
  it('survives broken encoding and a large broken body on the cart delete routes', async () => {
    const { app } = await appWithAliceCart();
    const badId = await sendRaw(app, 'DELETE', '/cart/items/%E0%A4%A', 'Bearer token-alice');
    expect(['404 not_found', '400 bad_json', '422 invalid_input']).toContain(outcome(badId));
    const badBody = await sendRaw(app, 'DELETE', '/cart', 'Bearer token-alice', '{"a":['.repeat(700));
    expect(['200', '400 bad_json']).toContain(outcome(badBody));
  });
});
