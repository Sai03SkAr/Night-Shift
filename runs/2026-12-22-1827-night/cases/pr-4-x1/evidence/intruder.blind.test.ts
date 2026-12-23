import { describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.ts';

type App = ReturnType<typeof createApp>;

interface Body {
  lines: { productId: string; quantity: number }[];
  subtotalPaise: number;
  discountPaise: number;
  totalPaise: number;
  coupon: string | null;
  error: { code: string };
}

const ALICE = 'token-alice';
const BOB = 'token-bob';
const ADMIN = 'token-admin';
const TEA_PATH = '/cart/items/p-tea';

async function send(app: App, method: string, path: string, token: string, raw?: string) {
  const headers: Record<string, string> = { Authorization: `Bearer ${token}` };
  if (raw !== undefined) headers['Content-Type'] = 'application/json';
  const response = await app.request(path, { method, headers, body: raw });
  return { status: response.status, body: (await response.json()) as Body };
}

async function addLine(app: App, token: string, productId: string, quantity: number): Promise<void> {
  const added = await send(app, 'POST', '/cart/items', token, JSON.stringify({ productId, quantity }));
  expect(added.status).toBe(200);
}

async function appWithAliceTea(): Promise<App> {
  const app = createApp();
  await addLine(app, ALICE, 'p-tea', 2);
  return app;
}

async function expectRefused(app: App, path: string, token: string, raw: string, status: number, code: string) {
  const reply = await send(app, 'PATCH', path, token, raw);
  expect(reply.status).toBe(status);
  expect(reply.body.error.code).toBe(code);
}

async function expectQuantities(app: App, token: string, expected: [string, number][]): Promise<void> {
  const cart = await send(app, 'GET', '/cart', token);
  expect(cart.status).toBe(200);
  expect(cart.body.lines.map((line) => [line.productId, line.quantity])).toEqual(expected);
}

describe('blind attacks on changing the quantity of a cart line', () => {
  // S6: "Bad or huge input gets a 4xx (400, 413 or 422), never a crash or 5xx."
  it('refuses bodies that are not objects or hide the quantity under a prototype key', async () => {
    const app = await appWithAliceTea();
    const bodies = ['null', '[]', '[{"quantity":5}]', '5', '"quantity"', 'true', '{"__proto__":{"quantity":5}}'];
    for (const raw of bodies) {
      await expectRefused(app, TEA_PATH, ALICE, raw, 422, 'invalid_input');
    }
    await expectQuantities(app, ALICE, [['p-tea', 2]]);
  });

  // S6: "Bad or huge input gets a 4xx (400, 413 or 422), never a crash or 5xx."
  it('refuses a deeply nested quantity without crashing', async () => {
    const app = await appWithAliceTea();
    const depth = 2000;
    const raw = '{"quantity":' + '['.repeat(depth) + ']'.repeat(depth) + '}';
    await expectRefused(app, TEA_PATH, ALICE, raw, 422, 'invalid_input');
    await expectQuantities(app, ALICE, [['p-tea', 2]]);
  });

  // S6: "Bad or huge input gets a 4xx (400, 413 or 422), never a crash or 5xx."
  it('refuses a quantity change whose body is just over the size limit', async () => {
    const app = await appWithAliceTea();
    const shell = JSON.stringify({ quantity: 5, note: '' });
    const raw = JSON.stringify({ quantity: 5, note: 'x'.repeat(10_001 - shell.length) });
    await expectRefused(app, TEA_PATH, ALICE, raw, 413, 'payload_too_large');
    await expectQuantities(app, ALICE, [['p-tea', 2]]);
  });

  // S3: "User text is never run as a query, path or code; it is only compared with known ids and codes, and unknown values give 404 or 422."
  it('treats very long, badly encoded or near miss product ids as not in the cart', async () => {
    const app = await appWithAliceTea();
    const ids = ['p'.repeat(3000), '%E0%A4%A', '%zz', 'P-TEA', 'p-tea%00', 'p-tea%20'];
    for (const id of ids) {
      await expectRefused(app, '/cart/items/' + id, ALICE, JSON.stringify({ quantity: 0 }), 404, 'not_found');
    }
    await expectQuantities(app, ALICE, [['p-tea', 2]]);
  });

  // S1: "A customer can read or change only their own orders, cart and account; other customers' orders answer 404, never 403."
  it('keeps the cart of alice untouched when other users name her in the query and body', async () => {
    const app = await appWithAliceTea();
    await addLine(app, BOB, 'p-tea', 7);
    const path = TEA_PATH + '?userId=alice&customer=alice';
    const raw = JSON.stringify({ quantity: 0, userId: 'alice', customer: 'alice' });
    const removed = await send(app, 'PATCH', path, BOB, raw);
    expect(removed.status).toBe(200);
    expect(removed.body.lines).toEqual([]);
    await expectRefused(app, path, ADMIN, raw, 404, 'not_found');
    await expectQuantities(app, ALICE, [['p-tea', 2]]);
  });

  // S2: "Prices, totals and discounts are never taken from the client; they are recomputed on the server from seeded product prices and coupons."
  it('reprices a couponed cart and its order from server data despite smuggled fields', async () => {
    const app = createApp();
    await addLine(app, ALICE, 'p-lamp', 1);
    const coupon = await send(app, 'POST', '/cart/coupon', ALICE, JSON.stringify({ code: 'WELCOME10' }));
    expect(coupon.status).toBe(200);
    const raw = JSON.stringify({
      quantity: 3,
      productId: 'p-pen',
      unitPaise: 1,
      pricePaise: 1,
      discountPaise: 389700,
      coupon: 'FREE100',
    });
    const changed = await send(app, 'PATCH', '/cart/items/p-lamp', ALICE, raw);
    expect(changed.status).toBe(200);
    const priced = { subtotalPaise: 389700, discountPaise: 38970, totalPaise: 350730 };
    expect(changed.body).toMatchObject({ ...priced, coupon: 'WELCOME10' });
    const order = await send(app, 'POST', '/orders', ALICE);
    expect(order.status).toBe(201);
    expect(order.body).toMatchObject(priced);
  });
});
