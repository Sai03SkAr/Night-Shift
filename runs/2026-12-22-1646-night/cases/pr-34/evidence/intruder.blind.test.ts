import { describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.ts';

type App = ReturnType<typeof createApp>;

interface ReplyBody {
  stock?: number;
  pricePaise?: number;
  error?: { code: string };
}

interface Reply {
  status: number;
  body: ReplyBody;
}

const ADMIN = 'Bearer token-admin';
const TEA_RESTOCK = '/admin/products/p-tea/restock';
const ONE_UNIT = '{"quantity":1}';

async function send(app: App, method: string, path: string, authorization?: string, rawBody?: string): Promise<Reply> {
  const headers: Record<string, string> = {};
  if (authorization !== undefined) headers['Authorization'] = authorization;
  if (rawBody !== undefined) headers['Content-Type'] = 'application/json';
  const response = await app.request(path, { method, headers, body: rawBody });
  const text = await response.text();
  return { status: response.status, body: JSON.parse(text) as ReplyBody };
}

function expectError(reply: Reply, status: number, code: string): void {
  expect(reply.status).toBe(status);
  expect(reply.body.error?.code).toBe(code);
}

async function expectTeaUntouched(app: App): Promise<void> {
  const tea = await send(app, 'GET', '/products/p-tea');
  expect(tea.body.stock).toBe(40);
  expect(tea.body.pricePaise).toBe(25000);
}

describe('blind attacks on the admin restock route', () => {
  // S4: "Admin routes refuse non-admins with 403 (and unauthenticated callers with 401)."
  it('refuses customers who try to restock, whatever body or product they send', async () => {
    const app = createApp();
    const valid = await send(app, 'POST', TEA_RESTOCK, 'Bearer token-alice', ONE_UNIT);
    expectError(valid, 403, 'forbidden');
    const invalid = await send(app, 'POST', '/admin/products/p-none/restock', 'Bearer token-bob', '{"quantity":"x"}');
    expectError(invalid, 403, 'forbidden');
    await expectTeaUntouched(app);
  });

  // S4: "Admin routes refuse non-admins with 403 (and unauthenticated callers with 401)."
  it('refuses restock calls with a missing, malformed or unknown token', async () => {
    const app = createApp();
    const attempts = [
      undefined,
      'Bearer',
      'token-admin',
      'Basic token-admin',
      'Bearer  token-admin',
      'Bearer token-admin extra',
      'Bearer TOKEN-ADMIN',
      'Bearer constructor',
      'Bearer __proto__',
    ];
    for (const authorization of attempts) {
      const reply = await send(app, 'POST', TEA_RESTOCK, authorization, ONE_UNIT);
      expectError(reply, 401, 'unauthenticated');
    }
    await expectTeaUntouched(app);
  });

  // S2: "Prices, totals and discounts are never taken from the client; they are recomputed on the server from seeded product prices and coupons."
  it('ignores a price smuggled into a restock request', async () => {
    const app = createApp();
    const body = JSON.stringify({ quantity: 1, pricePaise: 1, totalPaise: 1, discountPaise: 25000 });
    const reply = await send(app, 'POST', TEA_RESTOCK, ADMIN, body);
    expect(reply.status).toBe(200);
    expect(reply.body.pricePaise).toBe(25000);
    const tea = await send(app, 'GET', '/products/p-tea');
    expect(tea.body.pricePaise).toBe(25000);
  });

  // S3: "User text is never run as a query, path or code; it is only compared with known ids and codes, and unknown values give 404 or 422."
  it('treats path-like, query-like and prototype product ids as unknown on restock', async () => {
    const app = createApp();
    const ids = [
      '__proto__',
      'constructor',
      'toString',
      'hasOwnProperty',
      'P-TEA',
      encodeURIComponent('../products/p-tea'),
      encodeURIComponent("p-tea' OR '1'='1"),
      encodeURIComponent('p-tea?x=1'),
      'p-tea%00',
    ];
    for (const id of ids) {
      const reply = await send(app, 'POST', `/admin/products/${id}/restock`, ADMIN, ONE_UNIT);
      expectError(reply, 404, 'not_found');
    }
    await expectTeaUntouched(app);
  });

  // S6: "Bad or huge input gets a 4xx (400, 413 or 422), never a crash or 5xx."
  it('rejects wrong-typed and out-of-range restock quantities without changing stock', async () => {
    const app = createApp();
    const quantities = [
      '"5"',
      '1.5',
      '0',
      '-5',
      '1001',
      '1e308',
      '1e999',
      '-1e999',
      'null',
      'true',
      '[5]',
      '{"valueOf":5}',
    ];
    const bodies = quantities.map((quantity) => `{"quantity":${quantity}}`);
    for (const body of [...bodies, '{}']) {
      const reply = await send(app, 'POST', TEA_RESTOCK, ADMIN, body);
      expectError(reply, 422, 'invalid_input');
    }
    await expectTeaUntouched(app);
  });

  // S6: "Bad or huge input gets a 4xx (400, 413 or 422), never a crash or 5xx."
  it('answers broken, non-object and oversized restock bodies with a client error', async () => {
    const app = createApp();
    const cases = [
      { body: '{"quantity":', status: 400, code: 'bad_json' },
      { body: 'null', status: 422, code: 'invalid_input' },
      { body: '[{"quantity":1}]', status: 422, code: 'invalid_input' },
      { body: '5', status: 422, code: 'invalid_input' },
      { body: JSON.stringify({ quantity: 1, pad: 'x'.repeat(10000) }), status: 413, code: 'payload_too_large' },
    ];
    for (const { body, status, code } of cases) {
      const reply = await send(app, 'POST', TEA_RESTOCK, ADMIN, body);
      expectError(reply, status, code);
    }
    await expectTeaUntouched(app);
  });
});
