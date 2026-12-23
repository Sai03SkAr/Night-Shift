import { describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.ts';

type App = ReturnType<typeof createApp>;

interface ReportBody {
  categories?: { category: string; units: number; revenuePaise: number }[];
  error?: { code: string };
}

interface Call {
  method?: string;
  authorization?: string;
  body?: unknown;
}

const REPORT = '/admin/reports/categories';
const ADMIN = 'Bearer token-admin';
const ALICE = 'Bearer token-alice';

async function send(app: App, path: string, call: Call = {}): Promise<{ status: number; body: ReportBody }> {
  const headers: Record<string, string> = {};
  if (call.authorization !== undefined) headers['Authorization'] = call.authorization;
  if (call.body !== undefined) headers['Content-Type'] = 'application/json';
  const response = await app.request(path, {
    method: call.method ?? 'GET',
    headers,
    body: call.body === undefined ? undefined : JSON.stringify(call.body),
  });
  return { status: response.status, body: JSON.parse(await response.text()) as ReportBody };
}

async function placeTeaOrder(app: App, spoofed: Record<string, unknown> = {}): Promise<void> {
  const added = await send(app, '/cart/items', {
    method: 'POST',
    authorization: ALICE,
    body: { ...spoofed, productId: 'p-tea', quantity: 2 },
  });
  expect(added.status).toBe(200);
  const order = await send(app, '/orders', { method: 'POST', authorization: ALICE, body: spoofed });
  expect(order.status).toBe(201);
}

async function expectRefused(app: App, path: string, authorization: string | undefined, status: number, code: string): Promise<void> {
  const reply = await send(app, path, { authorization });
  expect(reply.status).toBe(status);
  expect(reply.body.error?.code).toBe(code);
  expect(reply.body.categories).toBeUndefined();
}

describe('attacks on the sales by category report', () => {
  // S4: "Admin routes refuse non-admins with 403 (and unauthenticated callers with 401)."
  it('refuses a customer who asks for the category sales report', async () => {
    const app = createApp();
    await placeTeaOrder(app);
    await expectRefused(app, REPORT, ALICE, 403, 'forbidden');
    await expectRefused(app, REPORT, 'Bearer token-bob', 403, 'forbidden');
  });

  // S4: "Admin routes refuse non-admins with 403 (and unauthenticated callers with 401)."
  it('refuses a customer who claims to be an admin in the query string', async () => {
    const path = REPORT + '?role=admin&userId=admin&token=token-admin';
    await expectRefused(createApp(), path, ALICE, 403, 'forbidden');
  });

  // S4: "Admin routes refuse non-admins with 403 (and unauthenticated callers with 401)."
  it('refuses the category report without any token', async () => {
    const app = createApp();
    await placeTeaOrder(app);
    await expectRefused(app, REPORT, undefined, 401, 'unauthenticated');
  });

  // S4: "Admin routes refuse non-admins with 403 (and unauthenticated callers with 401)."
  it('refuses the category report for malformed or unknown admin credentials', async () => {
    const app = createApp();
    const forged = ['token-admin', 'Basic token-admin', 'Bearer  token-admin', 'Bearer TOKEN-ADMIN', 'Bearer token-admin x', 'Bearer'];
    for (const authorization of forged) {
      await expectRefused(app, REPORT, authorization, 401, 'unauthenticated');
    }
  });

  // S2: "Prices, totals and discounts are never taken from the client; they are recomputed on the server from seeded product prices and coupons."
  it('reports category revenue from server prices despite client money fields', async () => {
    const app = createApp();
    await placeTeaOrder(app, { pricePaise: 1, unitPaise: 1, linePaise: 1, totalPaise: 1, discountPaise: 49999 });
    const report = await send(app, REPORT + '?revenuePaise=1&units=999', { authorization: ADMIN });
    expect(report.status).toBe(200);
    expect(report.body.categories).toEqual([{ category: 'grocery', units: 2, revenuePaise: 50000 }]);
  });

  // S6: "Bad or huge input gets a 4xx (400, 413 or 422), never a crash or 5xx."
  it('does not crash on a huge or broken query string for the category report', async () => {
    const app = createApp();
    await placeTeaOrder(app);
    const queries = ['?filter=' + 'a'.repeat(4000), '?from=%E0%A4%A&to=%', '?__proto__=x&constructor=y&category[]=1'];
    for (const query of queries) {
      const reply = await send(app, REPORT + query, { authorization: ADMIN });
      expect(reply.status).toBeLessThan(500);
    }
  });
});
