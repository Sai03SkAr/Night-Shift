import { describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.ts';

type App = ReturnType<typeof createApp>;

interface CartBody {
  lines: { productId: string; quantity: number; unitPaise: number; linePaise: number }[];
  subtotalPaise: number;
  discountPaise: number;
  totalPaise: number;
}

interface ErrorBody {
  error: { code: string };
}

interface Reply<T> {
  status: number;
  body: T;
}

const ALICE = 'Bearer token-alice';
const BOB = 'Bearer token-bob';
const TEA_LINE = '/cart/items/p-tea';

async function send<T>(app: App, method: string, path: string, authorization?: string, raw?: string): Promise<Reply<T>> {
  const headers: Record<string, string> = {};
  if (authorization !== undefined) headers['Authorization'] = authorization;
  if (raw !== undefined) headers['Content-Type'] = 'application/json';
  const response = await app.request(path, { method, headers, body: raw });
  const text = await response.text();
  return { status: response.status, body: JSON.parse(text) as T };
}

async function appWithTea(): Promise<App> {
  const app = createApp();
  const body = JSON.stringify({ productId: 'p-tea', quantity: 3 });
  const added = await send<CartBody>(app, 'POST', '/cart/items', ALICE, body);
  expect(added.status).toBe(200);
  return app;
}

async function expectRefusal(app: App, path: string, authorization: string | undefined, raw: string, status: number, code: string): Promise<void> {
  const reply = await send<ErrorBody>(app, 'PATCH', path, authorization, raw);
  expect({ status: reply.status, code: reply.body.error.code }).toEqual({ status, code });
}

async function expectAliceTeaUntouched(app: App): Promise<void> {
  const cart = await send<CartBody>(app, 'GET', '/cart', ALICE);
  expect(cart.body.lines.map((line) => [line.productId, line.quantity])).toEqual([['p-tea', 3]]);
}

describe('attacks on changing the quantity of a cart line', () => {
  // S1: "A customer can read or change only their own orders, cart and account; other customers' orders answer 404, never 403."
  it('does not let another customer change or remove a line in the cart of alice', async () => {
    const app = await appWithTea();
    for (const quantity of [1, 0]) {
      const body = JSON.stringify({ quantity, userId: 'alice', customer: 'alice' });
      await expectRefusal(app, TEA_LINE, BOB, body, 404, 'not_found');
    }
    await expectAliceTeaUntouched(app);
  });

  // S1: "A customer can read or change only their own orders, cart and account; other customers' orders answer 404, never 403."
  it('does not let a caller without a valid token change a cart line', async () => {
    const app = await appWithTea();
    const forged = [undefined, 'Bearer token-mallory', 'Bearer  token-alice', 'Basic token-alice', 'token-alice'];
    for (const authorization of forged) {
      await expectRefusal(app, TEA_LINE, authorization, '{"quantity":0}', 401, 'unauthenticated');
    }
    await expectAliceTeaUntouched(app);
  });

  // S2: "Prices, totals and discounts are never taken from the client; they are recomputed on the server from seeded product prices and coupons."
  it('ignores prices, totals and discounts sent along with a new quantity', async () => {
    const app = await appWithTea();
    const body = JSON.stringify({
      quantity: 2,
      unitPaise: 1,
      linePaise: 1,
      pricePaise: 1,
      subtotalPaise: 1,
      discountPaise: 49999,
      totalPaise: 1,
      coupon: 'WELCOME10',
    });
    const reply = await send<CartBody>(app, 'PATCH', TEA_LINE, ALICE, body);
    expect(reply.status).toBe(200);
    expect(reply.body).toMatchObject({
      lines: [{ productId: 'p-tea', quantity: 2, unitPaise: 25000, linePaise: 50000 }],
      subtotalPaise: 50000,
      discountPaise: 0,
      totalPaise: 50000,
    });
  });

  // S3: "User text is never run as a query, path or code; it is only compared with known ids and codes, and unknown values give 404 or 422."
  it('treats product ids shaped like paths, queries or object keys as unknown', async () => {
    const app = await appWithTea();
    const ids = ['__proto__', 'constructor', 'toString', '../../admin/reports/sales', "p-tea' OR '1'='1", 'p-tea\u0000', '*'];
    for (const id of ids) {
      const path = '/cart/items/' + encodeURIComponent(id);
      await expectRefusal(app, path, ALICE, '{"quantity":1}', 404, 'not_found');
    }
    await expectAliceTeaUntouched(app);
  });

  // S6: "Bad or huge input gets a 4xx (400, 413 or 422), never a crash or 5xx."
  it('refuses wrong types and out of range quantities as invalid input', async () => {
    const app = await appWithTea();
    const bodies = [
      '{}',
      'null',
      '[1]',
      '5',
      '{"quantity":null}',
      '{"quantity":"2"}',
      '{"quantity":true}',
      '{"quantity":[2]}',
      '{"quantity":{"valueOf":2}}',
      '{"quantity":1.5}',
      '{"quantity":-1}',
      '{"quantity":51}',
      '{"quantity":1e400}',
      '{"quantity":' + '['.repeat(2000) + ']'.repeat(2000) + '}',
    ];
    for (const body of bodies) {
      await expectRefusal(app, TEA_LINE, ALICE, body, 422, 'invalid_input');
    }
  });

  // S6: "Bad or huge input gets a 4xx (400, 413 or 422), never a crash or 5xx."
  it('refuses unparseable bodies and a huge number with a client error', async () => {
    const app = await appWithTea();
    for (const body of ['', '{"quantity":', '{"quantity":NaN}']) {
      await expectRefusal(app, TEA_LINE, ALICE, body, 400, 'bad_json');
    }
    const huge = '{"quantity":' + '9'.repeat(4000) + '}';
    await expectRefusal(app, TEA_LINE, ALICE, huge, 422, 'invalid_input');
  });
});
