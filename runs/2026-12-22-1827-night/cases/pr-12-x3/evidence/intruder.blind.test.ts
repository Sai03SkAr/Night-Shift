import { describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.ts';

type App = ReturnType<typeof createApp>;

interface Body {
  id?: string;
  role?: string;
  name?: string;
  status?: string;
  lines?: unknown[];
  error?: { code: string };
}

interface Reply {
  status: number;
  text: string;
  body: Body;
}

const ALICE = 'token-alice';
const BOB = 'token-bob';

async function send(app: App, method: string, path: string, token: string, raw?: string): Promise<Reply> {
  const headers: Record<string, string> = { Authorization: `Bearer ${token}` };
  if (raw !== undefined) headers['Content-Type'] = 'application/json';
  const response = await app.request(path, { method, headers, body: raw });
  const text = await response.text();
  return { status: response.status, text, body: JSON.parse(text) as Body };
}

function rename(app: App, token: string, name: string): Promise<Reply> {
  return send(app, 'PATCH', '/account', token, JSON.stringify({ name }));
}

function expectError(reply: Reply, status: number, code: string): void {
  expect(reply.status).toBe(status);
  expect(reply.body.error?.code).toBe(code);
}

describe('blind attacks on changing the display name', () => {
  // S4: "Admin routes refuse non-admins with 403 (and unauthenticated callers with 401)."
  it('does not turn a chosen display name into a working bearer token', async () => {
    const app = createApp();
    const chosen = 'token-root';
    expect((await rename(app, ALICE, chosen)).status).toBe(200);
    expectError(await send(app, 'GET', '/admin/reports/sales', chosen), 401, 'unauthenticated');
    expectError(await rename(app, chosen, 'Taken Over'), 401, 'unauthenticated');
  });

  // S1: "A customer can read or change only their own orders, cart and account; other customers' orders answer 404, never 403."
  it('gives no hold on the cart or order of the user whose id is taken as a display name', async () => {
    const app = createApp();
    const item = JSON.stringify({ productId: 'p-pen', quantity: 2 });
    expect((await send(app, 'POST', '/cart/items', BOB, item)).status).toBe(200);
    const order = await send(app, 'POST', '/orders', BOB);
    expect(order.status).toBe(201);
    expect((await send(app, 'POST', '/cart/items', BOB, item)).status).toBe(200);
    expect((await rename(app, ALICE, 'bob')).status).toBe(200);
    const orderPath = `/orders/${order.body.id}`;
    expectError(await send(app, 'POST', `${orderPath}/cancel`, ALICE), 404, 'not_found');
    expectError(await send(app, 'POST', `${orderPath}/refund`, ALICE), 404, 'not_found');
    const cart = await send(app, 'GET', '/cart', ALICE);
    expect(cart.body.lines).toEqual([]);
    expect((await send(app, 'GET', orderPath, BOB)).body.status).toBe('placed');
  });

  // S1: "A customer can read or change only their own orders, cart and account"
  it('offers no other write method on the account that could change its identity', async () => {
    const app = createApp();
    const forged = JSON.stringify({ id: 'bob', role: 'admin', name: 'Forged' });
    for (const method of ['PUT', 'POST', 'DELETE']) {
      expectError(await send(app, method, '/account', ALICE, forged), 404, 'not_found');
    }
    const alice = await send(app, 'GET', '/account', ALICE);
    expect(alice.body).toMatchObject({ id: 'alice', role: 'customer', name: 'Alice' });
    expect((await send(app, 'GET', '/account', BOB)).body.name).toBe('Bob');
  });

  // S5: "Errors never reveal secrets, tokens or stack traces"
  it('refuses a broken rename from an unknown token without echoing the token back', async () => {
    const app = createApp();
    const secret = 'token-mallory-secret';
    const reply = await send(app, 'PATCH', '/account', secret, `{"name":"${secret}`);
    expectError(reply, 401, 'unauthenticated');
    expect(reply.text).not.toContain(secret);
  });

  // S6: "Bad or huge input gets a 4xx (400, 413 or 422), never a crash or 5xx."
  it('answers a rename body that is both huge and unparseable as too large', async () => {
    const app = createApp();
    const huge = `{"name":"${'x'.repeat(11_000)}`;
    expectError(await send(app, 'PATCH', '/account', ALICE, huge), 413, 'payload_too_large');
    expect((await send(app, 'GET', '/account', ALICE)).body.name).toBe('Alice');
  });
});
