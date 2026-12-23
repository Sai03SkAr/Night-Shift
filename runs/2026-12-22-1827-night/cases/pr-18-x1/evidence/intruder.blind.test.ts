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

interface ProductBody {
  pricePaise: number;
}

interface TotalsBody {
  lines: { unitPaise: number; linePaise: number }[];
  subtotalPaise: number;
  discountPaise: number;
  totalPaise: number;
}

async function sendRaw<T>(app: App, method: string, path: string, token?: string, raw?: string): Promise<Reply<T>> {
  const headers: Record<string, string> = {};
  if (token !== undefined) headers['Authorization'] = `Bearer ${token}`;
  if (raw !== undefined) headers['Content-Type'] = 'application/json';
  const response = await app.request(path, { method, headers, body: raw });
  const text = await response.text();
  return { status: response.status, body: JSON.parse(text) as T };
}

function send<T>(app: App, method: string, path: string, token: string, body?: unknown): Promise<Reply<T>> {
  return sendRaw<T>(app, method, path, token, body === undefined ? undefined : JSON.stringify(body));
}

function pricePath(id: string): string {
  return `/admin/products/${id}/price`;
}

async function priceOf(app: App, id: string): Promise<number> {
  const reply = await sendRaw<ProductBody>(app, 'GET', `/products/${id}`);
  return reply.body.pricePaise;
}

async function fillCartWithCoupon(app: App, productId: string, quantity: number, code: string): Promise<void> {
  const added = await send<TotalsBody>(app, 'POST', '/cart/items', 'token-alice', { productId, quantity });
  expect(added.status).toBe(200);
  const applied = await send<TotalsBody>(app, 'POST', '/cart/coupon', 'token-alice', { code });
  expect(applied.status).toBe(200);
}

async function reprice(app: App, id: string, pricePaise: number): Promise<void> {
  const reply = await send<ProductBody>(app, 'PATCH', pricePath(id), 'token-admin', { pricePaise });
  expect(reply.status).toBe(200);
}

describe('blind attacks on the admin price route', () => {
  // S4: "Admin routes refuse non-admins with 403 (and unauthenticated callers with 401)."
  it('checks who is calling before looking at a broken, oversized or misaddressed price change', async () => {
    const app = createApp();
    const oversized = JSON.stringify({ pricePaise: 1, note: 'x'.repeat(10_000) });
    const attempts = [
      { id: 'p-tea', raw: '{"pricePaise":' },
      { id: 'p-tea', raw: oversized },
      { id: 'p-ghost', raw: '{"pricePaise":1}' },
    ];
    for (const { id, raw } of attempts) {
      const customer = await sendRaw<ErrorBody>(app, 'PATCH', pricePath(id), 'token-bob', raw);
      expect(customer.status).toBe(403);
      expect(customer.body.error.code).toBe('forbidden');
      const anonymous = await sendRaw<ErrorBody>(app, 'PATCH', pricePath(id), undefined, raw);
      expect(anonymous.status).toBe(401);
      expect(anonymous.body.error.code).toBe('unauthenticated');
    }
    expect(await priceOf(app, 'p-tea')).toBe(25_000);
  });

  // S2: "Prices, totals and discounts are never taken from the client; they are recomputed on the server from seeded product prices and coupons."
  it('drops the flat discount at checkout once a price cut takes the cart below the coupon minimum', async () => {
    const app = createApp();
    await fillCartWithCoupon(app, 'p-lamp', 1, 'FLAT200');
    await reprice(app, 'p-lamp', 99_999);
    const order = await send<TotalsBody>(app, 'POST', '/orders', 'token-alice', {
      discountPaise: 20_000,
      totalPaise: 79_999,
    });
    expect(order.status).toBe(201);
    expect(order.body.subtotalPaise).toBe(99_999);
    expect(order.body.discountPaise).toBe(0);
    expect(order.body.totalPaise).toBe(99_999);
  });

  // S2: "Prices, totals and discounts are never taken from the client; they are recomputed on the server from seeded product prices and coupons."
  it('charges the raised price and a freshly rounded discount when checkout sends the old price', async () => {
    const app = createApp();
    await fillCartWithCoupon(app, 'p-pen', 3, 'WELCOME10');
    await reprice(app, 'p-pen', 3_333);
    const order = await send<TotalsBody>(app, 'POST', '/orders', 'token-alice', {
      lines: [{ productId: 'p-pen', quantity: 3, unitPaise: 2_000, linePaise: 6_000 }],
      totalPaise: 5_400,
    });
    expect(order.status).toBe(201);
    expect(order.body.lines[0]?.unitPaise).toBe(3_333);
    expect(order.body.lines[0]?.linePaise).toBe(9_999);
    expect(order.body.discountPaise).toBe(999);
    expect(order.body.totalPaise).toBe(9_000);
  });

  // S6: "Bad or huge input gets a 4xx (400, 413 or 422), never a crash or 5xx."
  it('rejects an oversized or unparseable price change from an admin and keeps the price', async () => {
    const app = createApp();
    const oversized = JSON.stringify({ pricePaise: 500, note: 'x'.repeat(10_000) });
    const huge = await sendRaw<ErrorBody>(app, 'PATCH', pricePath('p-tea'), 'token-admin', oversized);
    expect(huge.status).toBe(413);
    expect(huge.body.error.code).toBe('payload_too_large');
    const broken = await sendRaw<ErrorBody>(app, 'PATCH', pricePath('p-tea'), 'token-admin', '{"pricePaise":500');
    expect(broken.status).toBe(400);
    expect(broken.body.error.code).toBe('bad_json');
    expect(await priceOf(app, 'p-tea')).toBe(25_000);
  });

  // S6: "Bad or huge input gets a 4xx (400, 413 or 422), never a crash or 5xx."
  it('rejects an overflowing number or a price hidden under a prototype key', async () => {
    const app = createApp();
    const bodies = ['{"pricePaise":1e400}', '{"__proto__":{"pricePaise":1}}'];
    for (const raw of bodies) {
      const reply = await sendRaw<ErrorBody>(app, 'PATCH', pricePath('p-tea'), 'token-admin', raw);
      expect(reply.status).toBe(422);
      expect(reply.body.error.code).toBe('invalid_input');
    }
    expect(await priceOf(app, 'p-tea')).toBe(25_000);
  });
});
