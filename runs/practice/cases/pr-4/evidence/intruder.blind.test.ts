import { describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.ts';

type App = ReturnType<typeof createApp>;

interface Line {
  productId: string;
  quantity: number;
  unitPaise: number;
  linePaise: number;
}

interface Body {
  lines?: Line[];
  subtotalPaise?: number;
  discountPaise?: number;
  totalPaise?: number;
  coupon?: string | null;
  error?: { code: string };
}

interface Reply {
  status: number;
  body: Body;
}

interface Options {
  authorization?: string;
  raw?: string;
}

const ALICE = 'Bearer token-alice';
const BOB = 'Bearer token-bob';
const TEA_PATH = '/cart/items/p-tea';

async function send(app: App, method: string, path: string, options: Options = {}): Promise<Reply> {
  const headers: Record<string, string> = {};
  if (options.authorization !== undefined) headers['Authorization'] = options.authorization;
  if (options.raw !== undefined) headers['Content-Type'] = 'application/json';
  const response = await app.request(path, { method, headers, body: options.raw });
  return { status: response.status, body: JSON.parse(await response.text()) as Body };
}

function patch(app: App, path: string, body: unknown, authorization?: string): Promise<Reply> {
  return send(app, 'PATCH', path, { authorization, raw: JSON.stringify(body) });
}

async function addLine(app: App, authorization: string, productId: string, quantity: number): Promise<void> {
  const reply = await send(app, 'POST', '/cart/items', { authorization, raw: JSON.stringify({ productId, quantity }) });
  expect(reply.status).toBe(200);
}

async function appWithAliceTea(): Promise<App> {
  const app = createApp();
  await addLine(app, ALICE, 'p-tea', 2);
  return app;
}

async function quantities(app: App, authorization: string): Promise<[string, number][]> {
  const cart = await send(app, 'GET', '/cart', { authorization });
  expect(cart.status).toBe(200);
  return (cart.body.lines ?? []).map((line) => [line.productId, line.quantity]);
}

function expectError(reply: Reply, status: number, code: string): void {
  expect(reply.status).toBe(status);
  expect(reply.body.error?.code).toBe(code);
}

describe('security attacks on changing the quantity of a cart line', () => {
  // S1: "A customer can read or change only their own orders, cart and account; other customers' orders answer 404, never 403."
  it('does not let one customer change or remove the cart line of another customer', async () => {
    const app = await appWithAliceTea();
    expectError(await patch(app, TEA_PATH, { quantity: 9, userId: 'alice' }, BOB), 404, 'not_found');
    expectError(await patch(app, TEA_PATH, { quantity: 0, customer: 'alice' }, BOB), 404, 'not_found');

    await addLine(app, BOB, 'p-tea', 1);
    const own = await patch(app, '/cart/items/p-tea?userId=alice', { quantity: 7, userId: 'alice' }, BOB);
    expect(own.status).toBe(200);

    expect(await quantities(app, ALICE)).toEqual([['p-tea', 2]]);
    expect(await quantities(app, BOB)).toEqual([['p-tea', 7]]);
  });

  // S1: "A customer can read or change only their own orders, cart and account; other customers' orders answer 404, never 403."
  it('refuses a quantity change that arrives without a valid bearer token', async () => {
    const app = await appWithAliceTea();
    const headers = [undefined, 'Bearer', 'Bearer token-mallory', 'Basic token-alice', 'token-alice', 'Bearer  token-alice'];
    for (const authorization of headers) {
      expectError(await patch(app, TEA_PATH, { quantity: 0 }, authorization), 401, 'unauthenticated');
    }
    expect(await quantities(app, ALICE)).toEqual([['p-tea', 2]]);
  });

  // S2: "Prices, totals and discounts are never taken from the client; they are recomputed on the server from seeded product prices and coupons."
  it('ignores prices totals and discounts sent along with a new quantity', async () => {
    const app = createApp();
    await addLine(app, ALICE, 'p-lamp', 1);
    const coupon = await send(app, 'POST', '/cart/coupon', { authorization: ALICE, raw: JSON.stringify({ code: 'WELCOME10' }) });
    expect(coupon.status).toBe(200);

    const forged = {
      quantity: 2,
      unitPaise: 1,
      pricePaise: 1,
      linePaise: 1,
      subtotalPaise: 1,
      discountPaise: 999999,
      totalPaise: 0,
      coupon: 'FREE100',
    };
    const reply = await patch(app, '/cart/items/p-lamp', forged, ALICE);

    expect(reply.status).toBe(200);
    expect(reply.body.lines).toMatchObject([{ productId: 'p-lamp', quantity: 2, unitPaise: 129900, linePaise: 259800 }]);
    expect(reply.body).toMatchObject({ subtotalPaise: 259800, discountPaise: 25980, totalPaise: 233820, coupon: 'WELCOME10' });
  });

  // S3: "User text is never run as a query, path or code; it is only compared with known ids and codes, and unknown values give 404 or 422."
  it('treats product ids that look like paths queries or object keys as unknown lines', async () => {
    const app = await appWithAliceTea();
    const ids = [
      '__proto__',
      'constructor',
      'toString',
      '..%2F..%2Forders',
      'p-tea%2F..',
      'p-tea%27%20OR%20%271%27%3D%271',
      '*',
      'P-TEA',
      'p-tea%00',
      '%E0%A4%A',
      'x'.repeat(3000),
    ];
    for (const id of ids) {
      expectError(await patch(app, '/cart/items/' + id, { quantity: 0 }, ALICE), 404, 'not_found');
    }
    expect(await quantities(app, ALICE)).toEqual([['p-tea', 2]]);
  });

  // S6: "Bad or huge input gets a 4xx (400, 413 or 422), never a crash or 5xx."
  it('rejects quantities of the wrong type or size without touching the cart', async () => {
    const app = await appWithAliceTea();
    const values: unknown[] = ['0', '3', null, true, false, [], [3], {}, -1, 51, 1.5, 1e308, '9'.repeat(3000)];
    for (const quantity of values) {
      expectError(await patch(app, TEA_PATH, { quantity }, ALICE), 422, 'invalid_input');
    }
    expectError(await patch(app, TEA_PATH, {}, ALICE), 422, 'invalid_input');
    expect(await quantities(app, ALICE)).toEqual([['p-tea', 2]]);
  });

  // S6: "Bad or huge input gets a 4xx (400, 413 or 422), never a crash or 5xx."
  it('answers broken or non object quantity bodies with a client error', async () => {
    const app = await appWithAliceTea();
    const cases: [string, number, string][] = [
      ['', 400, 'bad_json'],
      ['{"quantity":', 400, 'bad_json'],
      ['['.repeat(4000), 400, 'bad_json'],
      ['null', 422, 'invalid_input'],
      ['7', 422, 'invalid_input'],
      ['"quantity"', 422, 'invalid_input'],
      ['[{"quantity":3}]', 422, 'invalid_input'],
      ['{"quantity":1e999}', 422, 'invalid_input'],
      ['{"__proto__":{"quantity":3}}', 422, 'invalid_input'],
    ];
    for (const [raw, status, code] of cases) {
      expectError(await send(app, 'PATCH', TEA_PATH, { authorization: ALICE, raw }), status, code);
    }
    expect(await quantities(app, ALICE)).toEqual([['p-tea', 2]]);
  });
});
