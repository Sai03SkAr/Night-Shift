import { describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.ts';

type App = ReturnType<typeof createApp>;

interface Reply {
  status: number;
  body: { status?: string; error?: { code: string } };
}

async function send(
  app: App,
  method: string,
  path: string,
  headers: Record<string, string> = {},
  body?: string,
): Promise<Reply> {
  const response = await app.request(path, { method, headers, body });
  return { status: response.status, body: (await response.json()) as Reply['body'] };
}

function as(token: string): Record<string, string> {
  return { Authorization: `Bearer ${token}` };
}

async function appWithAliceOrder(): Promise<App> {
  const app = createApp();
  const headers = { ...as('token-alice'), 'Content-Type': 'application/json' };
  const added = await send(app, 'POST', '/cart/items', headers, JSON.stringify({ productId: 'p-lamp', quantity: 2 }));
  expect(added.status).toBe(200);
  const order = await send(app, 'POST', '/orders', as('token-alice'));
  expect(order.status).toBe(201);
  return app;
}

function expectRefusal(reply: Reply, status: number, code: string): void {
  expect(reply.status).toBe(status);
  expect(reply.body.error?.code).toBe(code);
}

async function expectStillPlaced(app: App): Promise<void> {
  const order = await send(app, 'GET', '/orders/o-1', as('token-alice'));
  expect(order.status).toBe(200);
  expect(order.body.status).toBe('placed');
}

describe('blind attacks on cancellation, refund and the sales report', () => {
  // S4: "Admin routes refuse non-admins with 403 (and unauthenticated callers with 401)."
  it('refuses the sales report to near miss forms of the admin credential', async () => {
    const app = await appWithAliceOrder();
    const cancelled = await send(app, 'POST', '/orders/o-1/cancel', as('token-alice'));
    expect(cancelled.status).toBe(200);
    const forms = [
      'token-admin',
      'Basic token-admin',
      'Bearer  token-admin',
      'Bearer TOKEN-ADMIN',
      'Bearer token-admin extra',
      'Bearer token-alice, Bearer token-admin',
    ];
    for (const form of forms) {
      const report = await send(app, 'GET', '/admin/reports/sales', { Authorization: form });
      expectRefusal(report, 401, 'unauthenticated');
    }
  });

  // S4: "Admin routes refuse non-admins with 403 (and unauthenticated callers with 401)."
  it('keeps the sales report forbidden to a customer who claims the admin role in headers or query', async () => {
    const app = await appWithAliceOrder();
    const claims = { ...as('token-bob'), 'X-Role': 'admin', 'X-User-Id': 'admin', Cookie: 'role=admin' };
    const report = await send(app, 'GET', '/admin/reports/sales?role=admin&user=admin&token=token-admin', claims);
    expectRefusal(report, 403, 'forbidden');
  });

  // S1: "A customer can read or change only their own orders, cart and account; other customers' orders answer 404, never 403."
  it('rejects a refund from unauthenticated and prototype named tokens before reading its broken body', async () => {
    const app = await appWithAliceOrder();
    const callers: Record<string, string>[] = [{}, as('__proto__'), as('constructor'), as('toString')];
    for (const caller of callers) {
      const headers = { ...caller, 'Content-Type': 'application/json' };
      const refund = await send(app, 'POST', '/orders/o-1/refund', headers, '{"status":');
      expectRefusal(refund, 401, 'unauthenticated');
    }
    await expectStillPlaced(app);
  });

  // S1: "A customer can read or change only their own orders, cart and account; other customers' orders answer 404, never 403."
  it('does not let a stranger cancel or refund an order by switching the request method', async () => {
    const app = await appWithAliceOrder();
    for (const method of ['GET', 'PUT', 'PATCH', 'DELETE']) {
      for (const action of ['cancel', 'refund']) {
        const reply = await send(app, method, `/orders/o-1/${action}`, as('token-bob'));
        expectRefusal(reply, 404, 'not_found');
      }
    }
    await expectStillPlaced(app);
  });
});
