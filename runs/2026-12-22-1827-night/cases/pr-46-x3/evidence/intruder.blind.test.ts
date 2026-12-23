import { describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.ts';

type App = ReturnType<typeof createApp>;

interface ReplyBody {
  categories?: { category: string; units: number; revenuePaise: number }[];
  error?: { code: string };
}

interface Reply {
  status: number;
  body: ReplyBody;
}

const REPORT = '/admin/reports/categories';

function authHeaders(token?: string): Record<string, string> {
  return token === undefined ? {} : { Authorization: `Bearer ${token}` };
}

async function send(app: App, method: string, path: string, token?: string, body?: unknown): Promise<Reply> {
  const headers = authHeaders(token);
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const response = await app.request(path, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: response.status, body: (await response.json()) as ReplyBody };
}

function outcome(reply: Reply): [number, string | undefined] {
  return [reply.status, reply.body.error?.code];
}

async function expectNoSales(app: App): Promise<void> {
  const report = await send(app, 'GET', REPORT, 'token-admin');
  expect(report.status).toBe(200);
  expect(report.body.categories).toEqual([]);
}

describe('blind attacks on the category sales report', () => {
  // S4: "Admin routes refuse non-admins with 403 (and unauthenticated callers with 401)."
  it('does not let a HEAD request slip past the admin check on the category report', async () => {
    const app = createApp();
    const asCustomer = await app.request(REPORT, { method: 'HEAD', headers: authHeaders('token-alice') });
    const anonymous = await app.request(REPORT, { method: 'HEAD' });
    // A 404 is also safe: the app may not serve HEAD at all.
    expect([403, 404]).toContain(asCustomer.status);
    expect([401, 404]).toContain(anonymous.status);
  });

  // S4: "Admin routes refuse non-admins with 403 (and unauthenticated callers with 401)."
  it('does not replay the report an admin just read to the next caller', async () => {
    const app = createApp();
    await send(app, 'POST', '/cart/items', 'token-bob', { productId: 'p-lamp', quantity: 1 });
    await send(app, 'POST', '/orders', 'token-bob');
    const asAdmin = await send(app, 'GET', REPORT, 'token-admin');
    expect(asAdmin.status).toBe(200);

    const asCustomer = await send(app, 'GET', REPORT, 'token-alice');
    expect(outcome(asCustomer)).toEqual([403, 'forbidden']);
    expect(asCustomer.body.categories).toBeUndefined();

    const anonymous = await send(app, 'GET', REPORT);
    expect(outcome(anonymous)).toEqual([401, 'unauthenticated']);
    expect(anonymous.body.categories).toBeUndefined();
  });

  // S4: "Admin routes refuse non-admins with 403 (and unauthenticated callers with 401)."
  it('keeps a customer out of the report after they rename themselves to admin', async () => {
    const app = createApp();
    await send(app, 'PATCH', '/account', 'token-alice', { name: 'admin', id: 'admin', role: 'admin' });
    const reply = await send(app, 'GET', REPORT, 'token-alice');
    expect(outcome(reply)).toEqual([403, 'forbidden']);
  });

  // S2: "Prices, totals and discounts are never taken from the client; they are recomputed on the server from seeded product prices and coupons."
  it('does not let a buyer move their sale into another category with forged fields', async () => {
    const app = createApp();
    const forged = { category: 'home', units: 500, revenuePaise: 9999999 };
    await send(app, 'POST', '/cart/items?category=home', 'token-alice', { productId: 'p-pen', quantity: 2, ...forged });
    await send(app, 'POST', '/orders', 'token-alice', { ...forged, lines: [{ productId: 'p-lamp', ...forged }] });

    const report = await send(app, 'GET', REPORT, 'token-admin');
    expect(report.status).toBe(200);
    expect(report.body.categories).toEqual([{ category: 'stationery', units: 2, revenuePaise: 4000 }]);
  });

  // S3: "User text is never run as a query, path or code; it is only compared with known ids and codes, and unknown values give 404 or 422."
  it('records no category sale for product ids shaped like paths, queries or object keys', async () => {
    const app = createApp();
    const hostileIds = ['__proto__', 'constructor', 'toString', '../p-pen', 'p-pen?category=home', "p-pen' OR '1'='1"];
    for (const productId of hostileIds) {
      const reply = await send(app, 'POST', '/cart/items', 'token-alice', { productId, quantity: 1 });
      expect(outcome(reply), productId).toEqual([404, 'product_not_found']);
    }
    await send(app, 'POST', '/orders', 'token-alice');
    await expectNoSales(app);
  });

  // S6: "Bad or huge input gets a 4xx (400, 413 or 422), never a crash or 5xx."
  it('refuses wrongly typed product ids and order notes without adding to the report', async () => {
    const app = createApp();
    const badIds: unknown[] = [['p-pen'], { id: 'p-pen' }, 7, null, 'p'.repeat(5000)];
    for (const productId of badIds) {
      const reply = await send(app, 'POST', '/cart/items', 'token-alice', { productId, quantity: 1 });
      expect(outcome(reply)).toEqual([422, 'invalid_input']);
    }
    await send(app, 'POST', '/cart/items', 'token-alice', { productId: 'p-pen', quantity: 1 });
    const badNotes: unknown[] = [['leave at door'], { toString: 'x' }, null, 'n'.repeat(5000)];
    for (const note of badNotes) {
      const reply = await send(app, 'POST', '/orders', 'token-alice', { note });
      expect(outcome(reply)).toEqual([422, 'invalid_input']);
    }
    await expectNoSales(app);
  });
});
