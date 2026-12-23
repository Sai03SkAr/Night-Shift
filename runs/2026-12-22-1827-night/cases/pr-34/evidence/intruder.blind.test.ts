import { describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.ts';

type App = ReturnType<typeof createApp>;

interface Body {
  error?: { code: string };
  pricePaise?: number;
  stock?: number;
}

interface Reply {
  status: number;
  body: Body;
}

const ADMIN = 'Bearer token-admin';
const TEA_RESTOCK = '/admin/products/p-tea/restock';
const FIVE = JSON.stringify({ quantity: 5 });

async function read(response: Response): Promise<Reply> {
  return { status: response.status, body: JSON.parse(await response.text()) as Body };
}

async function restock(app: App, rawBody: string, authorization?: string, path = TEA_RESTOCK): Promise<Reply> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (authorization !== undefined) headers['Authorization'] = authorization;
  return read(await app.request(path, { method: 'POST', headers, body: rawBody }));
}

function expectError(reply: Reply, status: number, code: string): void {
  expect(reply.status).toBe(status);
  expect(reply.body.error?.code).toBe(code);
}

async function expectTeaUntouched(app: App): Promise<void> {
  const tea = await read(await app.request('/products/p-tea'));
  expect(tea.body.stock).toBe(40);
  expect(tea.body.pricePaise).toBe(25000);
}

describe('blind attacks on the admin restock route', () => {
  // S4: "Admin routes refuse non-admins with 403 (and unauthenticated callers with 401)."
  it('refuses a customer who tries to restock, whatever the body or product', async () => {
    const app = createApp();
    expectError(await restock(app, FIVE, 'Bearer token-alice'), 403, 'forbidden');
    expectError(await restock(app, '{"quantity":', 'Bearer token-bob'), 403, 'forbidden');
    expectError(await restock(app, FIVE, 'Bearer token-bob', '/admin/products/p-none/restock'), 403, 'forbidden');
    await expectTeaUntouched(app);
  });

  // S4: "Admin routes refuse non-admins with 403 (and unauthenticated callers with 401)."
  it('refuses a restock with a missing or malformed token', async () => {
    const app = createApp();
    const attempts = [undefined, 'token-admin', 'Basic token-admin', 'Bearer  token-admin', 'Bearer token-admin x', 'Bearer __proto__'];
    for (const authorization of attempts) {
      expectError(await restock(app, FIVE, authorization), 401, 'unauthenticated');
    }
    await expectTeaUntouched(app);
  });

  // S2: "Prices, totals and discounts are never taken from the client; they are recomputed on the server from seeded product prices and coupons."
  it('ignores a price smuggled into a restock body', async () => {
    const app = createApp();
    const body = JSON.stringify({ quantity: 5, pricePaise: 1, stock: 9999, id: 'p-pen', product: { pricePaise: 1 } });
    const reply = await restock(app, body, ADMIN);
    expect(reply.status).toBe(200);
    expect(reply.body.pricePaise).toBe(25000);
    expect(reply.body.stock).toBe(45);
    const stored = await read(await app.request('/products/p-tea'));
    expect(stored.body.pricePaise).toBe(25000);
    expect(stored.body.stock).toBe(45);
  });

  // S3: "User text is never run as a query, path or code; it is only compared with known ids and codes, and unknown values give 404 or 422."
  it('treats path-like and code-like product ids as unknown products', async () => {
    const app = createApp();
    const ids = ['__proto__', 'constructor', 'toString', '..%2Fp-tea', 'p-tea%00', 'p-tea%3Fadmin%3D1', 'P-TEA', '*'];
    for (const id of ids) {
      expectError(await restock(app, FIVE, ADMIN, `/admin/products/${id}/restock`), 404, 'not_found');
    }
    await expectTeaUntouched(app);
  });

  // S6: "Bad or huge input gets a 4xx (400, 413 or 422), never a crash or 5xx."
  it('rejects restock quantities of the wrong type or size', async () => {
    const app = createApp();
    const nested = '['.repeat(2000) + ']'.repeat(2000);
    const longText = JSON.stringify('9'.repeat(5000));
    const values = ['"5"', 'null', 'true', '[5]', '{"valueOf":5}', '1.5', '0', '-5', '1001', '1e400', '-1e400', nested, longText];
    for (const value of values) {
      expectError(await restock(app, `{"quantity":${value}}`, ADMIN), 422, 'invalid_input');
    }
    await expectTeaUntouched(app);
  });

  // S6: "Bad or huge input gets a 4xx (400, 413 or 422), never a crash or 5xx."
  it('rejects restock bodies that are not a JSON object', async () => {
    const app = createApp();
    for (const body of ['null', '5', '"quantity"', '[{"quantity":5}]', '{}']) {
      expectError(await restock(app, body, ADMIN), 422, 'invalid_input');
    }
    expectError(await restock(app, '{"quantity":5', ADMIN), 400, 'bad_json');
    await expectTeaUntouched(app);
  });
});
