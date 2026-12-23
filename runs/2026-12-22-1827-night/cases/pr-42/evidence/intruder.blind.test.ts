import { describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.ts';

type App = ReturnType<typeof createApp>;

interface Reply {
  status: number;
  body: {
    error?: { code: string };
    lines?: { productId: string; quantity: number }[];
    subtotalPaise?: number;
    discountPaise?: number;
    totalPaise?: number;
    coupon?: string | null;
    products?: { id: string; stock: number }[];
    total?: number;
  };
}

const ALICE = 'Bearer token-alice';
const BOB = 'Bearer token-bob';
const BEFORE_EXPIRY = '2026-12-31T12:00:00.000Z';
const AFTER_EXPIRY = '2027-01-06T00:00:00.000Z';
const FORGED_MONEY = { subtotalPaise: 1, discountPaise: 129900, totalPaise: 0, unitPaise: 1, pricePaise: 1 };
const FORGED_CLOCK = { now: BEFORE_EXPIRY, appliedAt: BEFORE_EXPIRY, expiresAt: '2099-01-01T00:00:00.000Z' };

function appAt(start: string): { app: App; setTime: (iso: string) => void } {
  let current = start;
  const app = createApp({ now: () => new Date(current) });
  const setTime = (iso: string): void => {
    current = iso;
  };
  return { app, setTime };
}

async function sendRaw(app: App, method: string, path: string, authorization?: string, raw?: string): Promise<Reply> {
  const headers: Record<string, string> = {};
  if (authorization !== undefined) headers['Authorization'] = authorization;
  if (raw !== undefined) headers['Content-Type'] = 'application/json';
  const response = await app.request(path, { method, headers, body: raw });
  const text = await response.text();
  return { status: response.status, body: JSON.parse(text) as Reply['body'] };
}

function send(app: App, method: string, path: string, authorization?: string, body?: unknown): Promise<Reply> {
  return sendRaw(app, method, path, authorization, body === undefined ? undefined : JSON.stringify(body));
}

async function addLamp(app: App, authorization: string): Promise<void> {
  const added = await send(app, 'POST', '/cart/items', authorization, { productId: 'p-lamp', quantity: 1 });
  expect(added.status).toBe(200);
}

function applyCoupon(app: App, authorization: string | undefined, code: unknown, extra: object = {}): Promise<Reply> {
  return send(app, 'POST', '/cart/coupon', authorization, { code, ...extra });
}

function expectError(reply: Reply, status: number, code: string): void {
  expect(reply.status).toBe(status);
  expect(reply.body.error?.code).toBe(code);
}

async function expectCart(app: App, coupon: string | null, discountPaise: number, totalPaise: number): Promise<void> {
  const cart = await send(app, 'GET', '/cart', ALICE);
  expect(cart.status).toBe(200);
  expect(cart.body).toMatchObject({ coupon, discountPaise, totalPaise, subtotalPaise: 129900 });
}

describe('blind attacks on the expiring coupon', () => {
  // S2: "Prices, totals and discounts are never taken from the client; they are recomputed on the server from seeded product prices and coupons."
  it('refuses checkout with an expired coupon even when the client sends its own discount and date', async () => {
    const { app, setTime } = appAt(BEFORE_EXPIRY);
    await addLamp(app, ALICE);
    expect((await applyCoupon(app, ALICE, 'NEWYEAR25')).status).toBe(200);
    setTime(AFTER_EXPIRY);

    const order = await send(app, 'POST', '/orders', ALICE, { ...FORGED_MONEY, ...FORGED_CLOCK });

    expectError(order, 409, 'coupon_expired');
    await expectCart(app, 'NEWYEAR25', 0, 129900);
    const orders = await send(app, 'GET', '/orders', ALICE);
    expect(orders.body.total).toBe(0);
    const catalogue = await send(app, 'GET', '/products');
    expect(catalogue.body.products?.find((product) => product.id === 'p-lamp')?.stock).toBe(5);
  });

  // S2: "Prices, totals and discounts are never taken from the client; they are recomputed on the server from seeded product prices and coupons."
  it('refuses to apply an expired coupon when the request claims an earlier date', async () => {
    const { app } = appAt(AFTER_EXPIRY);
    await addLamp(app, ALICE);

    const applied = await applyCoupon(app, ALICE, 'NEWYEAR25', { ...FORGED_CLOCK, ...FORGED_MONEY });

    expectError(applied, 409, 'coupon_expired');
    await expectCart(app, null, 0, 129900);
  });

  // S2: "Prices, totals and discounts are never taken from the client; they are recomputed on the server from seeded product prices and coupons."
  it('computes the new year discount on the server when the client sends money fields', async () => {
    const { app } = appAt(BEFORE_EXPIRY);
    await addLamp(app, ALICE);

    const applied = await applyCoupon(app, ALICE, 'NEWYEAR25', FORGED_MONEY);
    expect(applied.status).toBe(200);
    await expectCart(app, 'NEWYEAR25', 32475, 97425);
    const order = await send(app, 'POST', '/orders', ALICE, FORGED_MONEY);

    expect(order.status).toBe(201);
    expect(order.body).toMatchObject({ subtotalPaise: 129900, discountPaise: 32475, totalPaise: 97425 });
  });

  // S1: "A customer can read or change only their own orders, cart and account; other customers' orders answer 404, never 403."
  it('keeps the coupon of one customer out of reach of other callers', async () => {
    const { app } = appAt(BEFORE_EXPIRY);
    await addLamp(app, ALICE);

    const byBob = await applyCoupon(app, BOB, 'NEWYEAR25', { userId: 'alice', customer: 'alice' });
    expect(byBob.status).toBe(200);
    expect(byBob.body.lines).toEqual([]);
    for (const authorization of [undefined, 'Bearer token-mallory', 'Token token-alice', 'Bearer  token-alice']) {
      expectError(await applyCoupon(app, authorization, 'NEWYEAR25'), 401, 'unauthenticated');
    }

    await expectCart(app, null, 0, 129900);
  });

  // S3: "User text is never run as a query, path or code; it is only compared with known ids and codes, and unknown values give 404 or 422."
  it('treats coupon codes that look like paths, queries or object keys as unknown', async () => {
    const { app } = appAt(BEFORE_EXPIRY);
    await addLamp(app, ALICE);
    const lookalikes = ['__proto__', 'constructor', 'toString', '../NEWYEAR25', "' OR '1'='1", 'NEWYEAR.*', 'newyear25'];

    for (const code of lookalikes) {
      expectError(await applyCoupon(app, ALICE, code), 404, 'coupon_not_found');
    }

    await expectCart(app, null, 0, 129900);
  });

  // S6: "Bad or huge input gets a 4xx (400, 413 or 422), never a crash or 5xx."
  it('rejects wrongly typed, oversized and unparseable coupon requests with a client error', async () => {
    const { app } = appAt(BEFORE_EXPIRY);
    await addLamp(app, ALICE);
    const badCodes = [25, null, true, ['NEWYEAR25'], { toString: 'NEWYEAR25' }, '', 'N'.repeat(5000)];

    for (const code of badCodes) {
      expectError(await applyCoupon(app, ALICE, code), 422, 'invalid_input');
    }
    expectError(await send(app, 'POST', '/cart/coupon', ALICE, ['NEWYEAR25']), 422, 'invalid_input');
    expectError(await sendRaw(app, 'POST', '/cart/coupon', ALICE, '{"code":"NEWYEAR25"'), 400, 'bad_json');

    await expectCart(app, null, 0, 129900);
  });
});
