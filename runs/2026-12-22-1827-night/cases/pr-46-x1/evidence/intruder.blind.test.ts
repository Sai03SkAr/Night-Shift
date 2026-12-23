import { describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.ts';

type App = ReturnType<typeof createApp>;

interface Reply {
  status: number;
  text: string;
}

interface ErrorBody {
  error: { code: string };
}

interface CategoriesBody {
  categories: { category: string; units: number; revenuePaise: number }[];
}

const REPORT = '/admin/reports/categories';

const REFUSAL_CODES: Record<number, string> = {
  400: 'bad_json',
  403: 'forbidden',
  404: 'not_found',
  413: 'payload_too_large',
};

async function call(app: App, method: string, path: string, authorization?: string, body?: string): Promise<Reply> {
  const headers: Record<string, string> = {};
  if (authorization !== undefined) headers['Authorization'] = authorization;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const response = await app.request(path, { method, headers, body });
  return { status: response.status, text: await response.text() };
}

function errorCode(reply: Reply): string {
  return (JSON.parse(reply.text) as ErrorBody).error.code;
}

async function placeOrder(app: App, token: string, productId: string, quantity: number): Promise<string> {
  const auth = `Bearer ${token}`;
  const added = await call(app, 'POST', '/cart/items', auth, JSON.stringify({ productId, quantity }));
  expect(added.status).toBe(200);
  const order = await call(app, 'POST', '/orders', auth);
  expect(order.status).toBe(201);
  return (JSON.parse(order.text) as { id: string }).id;
}

function expectRefusal(reply: Reply, allowed: number[]): void {
  expect(allowed).toContain(reply.status);
  expect(errorCode(reply)).toBe(REFUSAL_CODES[reply.status]);
  expect(reply.text).not.toContain('revenuePaise');
}

describe('blind attacks on the category sales report', () => {
  // S4: "Admin routes refuse non-admins with 403 (and unauthenticated callers with 401)."
  it('does not accept near misses of the admin token on the category report', async () => {
    const app = createApp();
    await placeOrder(app, 'token-alice', 'p-pen', 1);
    const nearMisses = [
      'Bearer TOKEN-ADMIN',
      'Bearer token-admin2',
      'Bearer token-admi',
      'Bearer token-admin token-alice',
      'Bearer token-alice, Bearer token-admin',
      'Bearer token-admin, Bearer token-alice',
      'Bearer  token-admin',
    ];
    for (const authorization of nearMisses) {
      const reply = await call(app, 'GET', REPORT, authorization);
      expect(reply.status, authorization).toBe(401);
      expect(errorCode(reply), authorization).toBe('unauthenticated');
    }
  });

  // S4: "Admin routes refuse non-admins with 403 (and unauthenticated callers with 401)."
  it('gives a customer no category figures through disguised spellings of the report path', async () => {
    const app = createApp();
    await placeOrder(app, 'token-bob', 'p-lamp', 1);
    const disguised = [
      '/admin/reports/categories/',
      '//admin/reports/categories',
      '/ADMIN/REPORTS/CATEGORIES',
      '/admin/reports/%63ategories',
      '/admin/reports/categories%2F',
      '/admin/reports/sales/../categories',
    ];
    for (const path of disguised) {
      const reply = await call(app, 'GET', path, 'Bearer token-alice');
      expectRefusal(reply, [403, 404]);
    }
  });

  // S5: "Errors never reveal secrets, tokens or stack traces; unexpected failures return a fixed `internal_error` body."
  it('does not echo the presented token when refusing the category report', async () => {
    const app = createApp();
    const secret = 'leaked-secret-7f3a9c';
    const unknown = await call(app, 'GET', REPORT, `Bearer ${secret}`);
    expect(unknown.status).toBe(401);
    expect(errorCode(unknown)).toBe('unauthenticated');
    expect(unknown.text).not.toContain(secret);

    const customer = await call(app, 'GET', REPORT, 'bearer token-alice');
    expect(customer.status).toBe(403);
    expect(errorCode(customer)).toBe('forbidden');
    expect(customer.text).not.toContain('token-alice');
  });

  // S3: "User text is never run as a query, path or code; it is only compared with known ids and codes, and unknown values give 404 or 422."
  it('does not let query filters pull refunded sales or a chosen customer into the category report', async () => {
    const app = createApp();
    await placeOrder(app, 'token-alice', 'p-pen', 2);
    const refundedId = await placeOrder(app, 'token-bob', 'p-lamp', 1);
    const refund = await call(app, 'POST', `/orders/${refundedId}/refund`, 'Bearer token-bob');
    expect(refund.status).toBe(200);

    const query = '?status=refunded&includeRefunded=true&customer=bob&category=home&filter[status]=refunded';
    const reply = await call(app, 'GET', REPORT + query, 'Bearer token-admin');
    expect(reply.status).toBe(200);
    expect((JSON.parse(reply.text) as CategoriesBody).categories).toEqual([
      { category: 'stationery', units: 2, revenuePaise: 4000 },
    ]);
  });

  // S6: "Bad or huge input gets a 4xx (400, 413 or 422), never a crash or 5xx."
  it('refuses broken and oversized bodies sent with write methods to the category report path', async () => {
    const app = createApp();
    const bodies = ['{"categories":', JSON.stringify({ categories: 'x'.repeat(10000) })];
    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
      for (const body of bodies) {
        const reply = await call(app, method, REPORT, 'Bearer token-alice', body);
        expectRefusal(reply, [400, 403, 404, 413]);
      }
    }
  });
});
