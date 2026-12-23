import { describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.ts';

type App = ReturnType<typeof createApp>;

interface Body {
  id?: string;
  status?: string;
  error?: { code: string };
}

interface Reply {
  status: number;
  body: Body;
}

interface Extra {
  body?: unknown;
  headers?: Record<string, string>;
}

async function send(app: App, method: string, path: string, token?: string, extra: Extra = {}): Promise<Reply> {
  const headers: Record<string, string> = { ...extra.headers };
  if (token !== undefined) headers['Authorization'] = `Bearer ${token}`;
  if (extra.body !== undefined) headers['Content-Type'] = 'application/json';
  const response = await app.request(path, {
    method,
    headers,
    body: extra.body === undefined ? undefined : JSON.stringify(extra.body),
  });
  const text = await response.text();
  return { status: response.status, body: JSON.parse(text) as Body };
}

async function placeAliceOrder(app: App): Promise<void> {
  const added = await send(app, 'POST', '/cart/items', 'token-alice', { body: { productId: 'p-tea', quantity: 1 } });
  expect(added.status).toBe(200);
  const order = await send(app, 'POST', '/orders', 'token-alice');
  expect(order.status).toBe(201);
  expect(order.body.id).toBe('o-1');
}

async function changeAliceOrder(app: App, action: 'cancel' | 'refund'): Promise<void> {
  const changed = await send(app, 'POST', `/orders/o-1/${action}`, 'token-alice');
  expect(changed.status).toBe(200);
}

function expectError(reply: Reply, status: number, code: string): void {
  expect(reply.status).toBe(status);
  expect(reply.body.error?.code).toBe(code);
}

describe('blind attacks on the order invoice route', () => {
  // S1: "A customer can read or change only their own orders, cart and account; other customers' orders answer 404, never 403."
  it('does not let another customer read the invoice of a cancelled order', async () => {
    const app = createApp();
    await placeAliceOrder(app);
    await changeAliceOrder(app, 'cancel');

    expectError(await send(app, 'GET', '/orders/o-1/invoice', 'token-bob'), 404, 'not_found');
  });

  // S1: "A customer can read or change only their own orders, cart and account; other customers' orders answer 404, never 403."
  it('does not let a customer borrow the owner or admin identity through query or header fields', async () => {
    const app = createApp();
    await placeAliceOrder(app);

    const reply = await send(app, 'GET', '/orders/o-1/invoice?customer=alice&userId=alice&role=admin', 'token-bob', {
      headers: { 'X-User-Id': 'alice', 'X-User-Role': 'admin' },
    });

    expectError(reply, 404, 'not_found');
  });

  // S1: "A customer can read or change only their own orders, cart and account; other customers' orders answer 404, never 403."
  it('asks an anonymous caller to sign in before revealing whether an order is refunded or missing', async () => {
    const app = createApp();
    await placeAliceOrder(app);
    await changeAliceOrder(app, 'refund');

    for (const id of ['o-1', 'o-999']) {
      expectError(await send(app, 'GET', `/orders/${id}/invoice`), 401, 'unauthenticated');
    }
  });

  // S1: "A customer can read or change only their own orders, cart and account; other customers' orders answer 404, never 403."
  it('does not let another customer change an order through write methods on its invoice address', async () => {
    const app = createApp();
    await placeAliceOrder(app);

    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
      const reply = await send(app, method, '/orders/o-1/invoice', 'token-bob', { body: { status: 'refunded' } });
      expectError(reply, 404, 'not_found');
    }

    const order = await send(app, 'GET', '/orders/o-1', 'token-alice');
    expect(order.status).toBe(200);
    expect(order.body.status).toBe('placed');
  });

  // S3: "User text is never run as a query, path or code; it is only compared with known ids and codes, and unknown values give 404 or 422."
  it('does not accept near-miss spellings of a real order id', async () => {
    const app = createApp();
    await placeAliceOrder(app);

    for (const id of ['o-01', 'O-1', 'o-1%20', 'o-1%00', 'o-1.0', '1']) {
      expectError(await send(app, 'GET', `/orders/${id}/invoice`, 'token-alice'), 404, 'not_found');
    }
  });

  // S1: "A customer can read or change only their own orders, cart and account; other customers' orders answer 404, never 403."
  it('does not accept a real token with thousands of characters appended to it', async () => {
    const app = createApp();
    await placeAliceOrder(app);

    const reply = await send(app, 'GET', '/orders/o-1/invoice', `token-alice${'a'.repeat(4000)}`);

    expectError(reply, 401, 'unauthenticated');
  });
});
