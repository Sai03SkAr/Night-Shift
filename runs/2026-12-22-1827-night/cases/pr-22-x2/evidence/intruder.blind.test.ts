import { describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.ts';

type App = ReturnType<typeof createApp>;

interface ErrorBody {
  error: { code: string };
}

interface Reply {
  status: number;
  text: string;
}

async function request(app: App, method: string, path: string, token: string, body?: unknown): Promise<Reply> {
  const headers: Record<string, string> = { Authorization: `Bearer ${token}` };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const response = await app.request(path, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: response.status, text: await response.text() };
}

async function appWithAliceOrder(): Promise<App> {
  const app = createApp();
  const added = await request(app, 'POST', '/cart/items', 'token-alice', { productId: 'p-pen', quantity: 2 });
  expect(added.status).toBe(200);
  const order = await request(app, 'POST', '/orders', 'token-alice');
  expect(order.status).toBe(201);
  return app;
}

function expectRefusal(reply: Reply, status: number, code: string): void {
  expect(reply.status).toBe(status);
  const body = JSON.parse(reply.text) as ErrorBody;
  expect(body.error.code).toBe(code);
  expect(Object.keys(body)).toEqual(['error']);
}

describe('blind attacks on the order invoice', () => {
  // S1: "A customer can read or change only their own orders, cart and account; other customers' orders answer 404, never 403."
  it('still hides an invoice from another customer after the owner and an admin have read it', async () => {
    const app = await appWithAliceOrder();
    for (const token of ['token-alice', 'token-admin']) {
      const allowed = await request(app, 'GET', '/orders/o-1/invoice', token);
      expect(allowed.status).toBe(200);
    }
    const stolen = await request(app, 'GET', '/orders/o-1/invoice', 'token-bob');
    expectRefusal(stolen, 404, 'not_found');
  });

  // S1: "A customer can read or change only their own orders, cart and account; other customers' orders answer 404, never 403."
  it('does not confirm another customer’s invoice to a HEAD request', async () => {
    const app = await appWithAliceOrder();
    const probe = await request(app, 'HEAD', '/orders/o-1/invoice', 'token-bob');
    expect(probe.status).toBe(404);
  });

  // S1: "A customer can read or change only their own orders, cart and account; other customers' orders answer 404, never 403."
  it('does not let an encoded order id or a trailing slash get round invoice ownership', async () => {
    const app = await appWithAliceOrder();
    for (const path of ['/orders/o%2D1/invoice', '/orders/%6F-1/invoice', '/orders/o-1/invoice/']) {
      const stolen = await request(app, 'GET', path, 'token-bob');
      expectRefusal(stolen, 404, 'not_found');
    }
  });

  // S3: "User text is never run as a query, path or code; it is only compared with known ids and codes, and unknown values give 404 or 422."
  it('does not accept built-in object property names as a token for an invoice', async () => {
    const app = await appWithAliceOrder();
    for (const token of ['__proto__', 'constructor', 'toString', 'hasOwnProperty']) {
      const reply = await request(app, 'GET', '/orders/o-1/invoice', token);
      expectRefusal(reply, 401, 'unauthenticated');
    }
  });
});
