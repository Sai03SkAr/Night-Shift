import { describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.ts';

type App = ReturnType<typeof createApp>;

interface Reply {
  status: number;
  body: {
    error?: { code: string };
    categories?: { category: string; units: number; revenuePaise: number }[];
  };
}

interface Call {
  method?: string;
  headers?: Record<string, string>;
  body?: unknown;
}

const REPORT = '/admin/reports/categories';

async function send(app: App, path: string, call: Call = {}): Promise<Reply> {
  const headers: Record<string, string> = { ...call.headers };
  if (call.body !== undefined) headers['Content-Type'] = 'application/json';
  const response = await app.request(path, {
    method: call.method ?? 'GET',
    headers,
    body: call.body === undefined ? undefined : JSON.stringify(call.body),
  });
  return { status: response.status, body: JSON.parse(await response.text()) as Reply['body'] };
}

function bearer(token: string): Record<string, string> {
  return { Authorization: `Bearer ${token}` };
}

function expectRefused(reply: Reply, status: number, code: string): void {
  expect(reply.status).toBe(status);
  expect(reply.body.error?.code).toBe(code);
  expect(reply.body.categories).toBeUndefined();
}

async function expectUnauthenticated(app: App, headerSets: Record<string, string>[]): Promise<void> {
  for (const headers of headerSets) {
    expectRefused(await send(app, REPORT, { headers }), 401, 'unauthenticated');
  }
}

async function buyThreePens(app: App, forged: Record<string, number>): Promise<void> {
  const headers = bearer('token-alice');
  const item = { productId: 'p-pen', quantity: 3, ...forged };
  const added = await send(app, '/cart/items', { method: 'POST', headers, body: item });
  expect(added.status).toBe(200);
  const ordered = await send(app, '/orders', { method: 'POST', headers, body: forged });
  expect(ordered.status).toBe(201);
}

describe('attacks on the sales by category report', () => {
  // S4: "Admin routes refuse non-admins with 403 (and unauthenticated callers with 401)."
  it('refuses customers who ask for the category report after a sale exists', async () => {
    const app = createApp();
    await buyThreePens(app, {});
    for (const token of ['token-alice', 'token-bob']) {
      expectRefused(await send(app, REPORT, { headers: bearer(token) }), 403, 'forbidden');
    }
  });

  // S4: "Admin routes refuse non-admins with 403 (and unauthenticated callers with 401)."
  it('ignores a customer claiming the admin role in the query and headers', async () => {
    const headers = { ...bearer('token-bob'), 'X-Role': 'admin', 'X-User-Id': 'admin' };
    const reply = await send(createApp(), `${REPORT}?role=admin&userId=admin&token=token-admin`, { headers });
    expectRefused(reply, 403, 'forbidden');
  });

  // S4: "Admin routes refuse non-admins with 403 (and unauthenticated callers with 401)."
  it('rejects missing and malformed credentials on the category report', async () => {
    await expectUnauthenticated(createApp(), [
      {},
      { Authorization: 'token-admin' },
      { Authorization: 'Basic token-admin' },
      { Authorization: 'Bearer  token-admin' },
      bearer('TOKEN-ADMIN'),
    ]);
  });

  // S3: "User text is never run as a query, path or code; it is only compared with known ids and codes, and unknown values give 404 or 422."
  it('treats tokens shaped like object keys, paths or queries as unknown on the category report', async () => {
    const tokens = ['__proto__', 'constructor', 'toString', '../token-admin', "' OR '1'='1", 'a'.repeat(4000)];
    await expectUnauthenticated(createApp(), tokens.map(bearer));
  });

  // S2: "Prices, totals and discounts are never taken from the client; they are recomputed on the server from seeded product prices and coupons."
  it('reports category revenue from server prices despite forged money fields', async () => {
    const app = createApp();
    await buyThreePens(app, { pricePaise: 1, unitPaise: 1, linePaise: 1, totalPaise: 1, revenuePaise: 999999 });
    const reply = await send(app, `${REPORT}?revenuePaise=1&units=999`, { headers: bearer('token-admin') });
    expect(reply.status).toBe(200);
    expect(reply.body.categories).toEqual([{ category: 'stationery', units: 3, revenuePaise: 6000 }]);
  });

  // S6: "Bad or huge input gets a 4xx (400, 413 or 422), never a crash or 5xx."
  it('survives huge and broken query strings on the category report', async () => {
    const app = createApp();
    const queries = [`category=${'a'.repeat(4000)}`, 'from=not-a-date&limit=-1', 'q=%E0%A4%A', '__proto__[x]=1'];
    for (const query of queries) {
      const reply = await send(app, `${REPORT}?${query}`, { headers: bearer('token-admin') });
      expect(reply.status).toBeLessThan(500);
    }
  });
});
