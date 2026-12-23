import { describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.ts';

type App = ReturnType<typeof createApp>;

interface Body {
  lines?: { productId: string; quantity: number; unitPaise: number; linePaise: number }[];
  subtotalPaise?: number;
  discountPaise?: number;
  totalPaise?: number;
  error?: { code: string };
}

interface Reply {
  status: number;
  body: Body;
}

async function send(app: App, method: string, path: string, authorization?: string, raw?: string): Promise<Reply> {
  const headers: Record<string, string> = {};
  if (authorization !== undefined) headers['Authorization'] = authorization;
  if (raw !== undefined) headers['Content-Type'] = 'application/json';
  const response = await app.request(path, { method, headers, body: raw });
  return { status: response.status, body: (await response.json()) as Body };
}

const ALICE = 'Bearer token-alice';
const TEA_LINE = '/cart/items/p-tea';

async function appWithAliceTea(): Promise<App> {
  const app = createApp();
  const added = await send(app, 'POST', '/cart/items', ALICE, JSON.stringify({ productId: 'p-tea', quantity: 2 }));
  expect(added.status).toBe(200);
  return app;
}

function patchTea(app: App, raw: string, authorization: string | undefined = ALICE): Promise<Reply> {
  return send(app, 'PATCH', TEA_LINE, authorization, raw);
}

function expectError(reply: Reply, status: number, code: string): void {
  expect(reply.status).toBe(status);
  expect(reply.body.error?.code).toBe(code);
}

async function expectAliceTeaUnchanged(app: App): Promise<void> {
  const cart = await send(app, 'GET', '/cart', ALICE);
  expect(cart.body.lines?.map((line) => [line.productId, line.quantity])).toEqual([['p-tea', 2]]);
  expect(cart.body.totalPaise).toBe(50000);
}

describe('attacks on changing the quantity of a cart line', () => {
  // S1: "A customer can read or change only their own orders, cart and account; other customers' orders answer 404, never 403."
  it('does not let another signed-in user change or remove a line in the cart of Alice', async () => {
    const app = await appWithAliceTea();
    for (const intruder of ['Bearer token-bob', 'Bearer token-admin']) {
      for (const quantity of [7, 0]) {
        expectError(await patchTea(app, JSON.stringify({ quantity, userId: 'alice' }), intruder), 404, 'not_found');
      }
    }
    await expectAliceTeaUnchanged(app);
  });

  // S1: "A customer can read or change only their own orders, cart and account; other customers' orders answer 404, never 403."
  it('refuses a quantity change with a missing or malformed token', async () => {
    const app = await appWithAliceTea();
    const credentials = ['', 'token-alice', 'Basic token-alice', 'Bearer  token-alice', 'Bearer token-mallory'];
    for (const authorization of credentials) {
      expectError(await patchTea(app, '{"quantity":0}', authorization), 401, 'unauthenticated');
    }
    expectError(await send(app, 'PATCH', TEA_LINE, undefined, '{"quantity":0}'), 401, 'unauthenticated');
    await expectAliceTeaUnchanged(app);
  });

  // S2: "Prices, totals and discounts are never taken from the client; they are recomputed on the server from seeded product prices and coupons."
  it('ignores prices, totals and discounts sent with a quantity change', async () => {
    const app = await appWithAliceTea();
    const forged = { quantity: 3, unitPaise: 1, linePaise: 1, subtotalPaise: 1, discountPaise: 74999, totalPaise: 1 };
    const reply = await patchTea(app, JSON.stringify(forged));
    expect(reply.status).toBe(200);
    expect(reply.body.lines).toMatchObject([{ productId: 'p-tea', quantity: 3, unitPaise: 25000, linePaise: 75000 }]);
    expect(reply.body).toMatchObject({ subtotalPaise: 75000, discountPaise: 0, totalPaise: 75000 });
  });

  // S3: "User text is never run as a query, path or code; it is only compared with known ids and codes, and unknown values give 404 or 422."
  it('treats product ids that look like paths, queries or code as unknown', async () => {
    const app = await appWithAliceTea();
    const ids = ['../p-tea', 'p-tea/../p-tea', "p-tea' OR '1'='1", '*', '__proto__', 'constructor', 'x'.repeat(3000)];
    for (const id of ids) {
      const path = `/cart/items/${encodeURIComponent(id)}`;
      expectError(await send(app, 'PATCH', path, ALICE, '{"quantity":0}'), 404, 'not_found');
    }
    await expectAliceTeaUnchanged(app);
  });

  // S6: "Bad or huge input gets a 4xx (400, 413 or 422), never a crash or 5xx."
  it('rejects quantities and bodies of the wrong type or range as invalid input', async () => {
    const app = await appWithAliceTea();
    const quantities = ['-1', '51', '1.5', '1e309', '"3"', 'null', 'true', '[3]', '{"value":3}'];
    const bodies = [...quantities.map((value) => `{"quantity":${value}}`), '{}', '[]', 'null', '7', '"quantity"'];
    for (const raw of bodies) {
      expectError(await patchTea(app, raw), 422, 'invalid_input');
    }
    await expectAliceTeaUnchanged(app);
  });

  // S6: "Bad or huge input gets a 4xx (400, 413 or 422), never a crash or 5xx."
  it('rejects unparseable and oversized quantity change bodies with a client error', async () => {
    const app = await appWithAliceTea();
    expectError(await patchTea(app, '{"quantity":'), 400, 'bad_json');
    const huge = JSON.stringify({ quantity: 3, padding: 'x'.repeat(10_000) });
    expectError(await patchTea(app, huge), 413, 'payload_too_large');
    await expectAliceTeaUnchanged(app);
  });
});
