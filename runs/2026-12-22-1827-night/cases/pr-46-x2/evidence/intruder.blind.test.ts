import { describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.ts';

type App = ReturnType<typeof createApp>;

interface Body {
  categories?: { category: string; units: number; revenuePaise: number }[];
  error?: { code: string };
}

interface Reply {
  status: number;
  body: Body;
}

const REPORT = '/admin/reports/categories';

async function send(app: App, method: string, path: string, token?: string, body?: unknown): Promise<Reply> {
  const headers: Record<string, string> = {};
  if (token !== undefined) headers['Authorization'] = `Bearer ${token}`;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const response = await app.request(path, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: response.status, body: (await response.json()) as Body };
}

async function buy(app: App, token: string, productId: string, quantity: number): Promise<void> {
  const added = await send(app, 'POST', '/cart/items', token, { productId, quantity });
  expect(added.status).toBe(200);
  const order = await send(app, 'POST', '/orders', token);
  expect(order.status).toBe(201);
}

function expectRefusal(reply: Reply, status: number, code: string): void {
  expect(reply.status).toBe(status);
  expect(reply.body.error?.code).toBe(code);
}

async function expectReport(app: App, categories: NonNullable<Body['categories']>): Promise<void> {
  const report = await send(app, 'GET', REPORT, 'token-admin');
  expect(report.status).toBe(200);
  expect(report.body.categories).toEqual(categories);
}

describe('attacks on the category sales report', () => {
  // S1: "A customer can read or change only their own orders, cart and account; other customers' orders answer 404, never 403."
  it('stops one customer from erasing the category sales of another by refunding or cancelling', async () => {
    const app = createApp();
    await buy(app, 'token-alice', 'p-tea', 2);

    expectRefusal(await send(app, 'POST', '/orders/o-1/refund', 'token-bob'), 404, 'not_found');
    expectRefusal(await send(app, 'POST', '/orders/o-1/cancel', 'token-bob'), 404, 'not_found');

    await expectReport(app, [{ category: 'grocery', units: 2, revenuePaise: 50000 }]);
  });

  // S4: "Admin routes refuse non-admins with 403 (and unauthenticated callers with 401)."
  it('keeps category revenue at the seeded price after a customer and a stranger try to reprice a product', async () => {
    const app = createApp();
    const path = '/admin/products/p-lamp/price';

    expectRefusal(await send(app, 'PATCH', path, 'token-bob', { pricePaise: 1 }), 403, 'forbidden');
    expectRefusal(await send(app, 'PATCH', path, undefined, { pricePaise: 1 }), 401, 'unauthenticated');
    await buy(app, 'token-bob', 'p-lamp', 1);

    await expectReport(app, [{ category: 'home', units: 1, revenuePaise: 129900 }]);
  });

  // S4: "Admin routes refuse non-admins with 403 (and unauthenticated callers with 401)."
  it('refuses a category report request carrying both a customer and an admin authorization header', async () => {
    const app = createApp();
    const tokenPairs: [string, string][] = [
      ['token-alice', 'token-admin'],
      ['token-admin', 'token-alice'],
    ];

    for (const [first, second] of tokenPairs) {
      const response = await app.request(REPORT, {
        headers: [
          ['Authorization', `Bearer ${first}`],
          ['Authorization', `Bearer ${second}`],
        ],
      });
      const reply: Reply = { status: response.status, body: (await response.json()) as Body };
      expectRefusal(reply, 401, 'unauthenticated');
    }
  });

  // S6: "Bad or huge input gets a 4xx (400, 413 or 422), never a crash or 5xx."
  it('rejects a bearer token of several thousand characters that begins with the admin token', async () => {
    const app = createApp();
    const token = `token-admin${'n'.repeat(8000)}`;

    expectRefusal(await send(app, 'GET', REPORT, token), 401, 'unauthenticated');
  });

  // S6: "Bad or huge input gets a 4xx (400, 413 or 422), never a crash or 5xx."
  it('lets no negative, fractional, textual or enormous quantity reach the category figures', async () => {
    const app = createApp();
    const quantities: unknown[] = [-5, 0, 1.5, '3', null, 51, 1e308];

    for (const quantity of quantities) {
      const added = await send(app, 'POST', '/cart/items', 'token-alice', { productId: 'p-soap', quantity });
      expectRefusal(added, 422, 'invalid_input');
    }
    expectRefusal(await send(app, 'POST', '/orders', 'token-alice'), 409, 'empty_cart');

    await expectReport(app, []);
  });
});
