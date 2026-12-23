import { describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.ts';

type App = ReturnType<typeof createApp>;

interface Reply<T> {
  status: number;
  body: T;
}

interface AccountBody {
  id: string;
  role: string;
  name: string;
}

interface ErrorBody {
  error: { code: string };
}

interface OrderBody {
  id: string;
  customer: string;
  subtotalPaise: number;
  discountPaise: number;
  totalPaise: number;
}

async function sendRaw<T>(app: App, method: string, path: string, token: string, body?: string): Promise<Reply<T>> {
  const headers: Record<string, string> = { Authorization: `Bearer ${token}` };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const response = await app.request(path, { method, headers, body });
  const text = await response.text();
  return { status: response.status, body: JSON.parse(text) as T };
}

function send<T>(app: App, method: string, path: string, token: string, body?: unknown): Promise<Reply<T>> {
  return sendRaw<T>(app, method, path, token, body === undefined ? undefined : JSON.stringify(body));
}

async function expectRejectedRename(rawBody: string): Promise<void> {
  const app = createApp();
  const reply = await sendRaw<ErrorBody>(app, 'PATCH', '/account', 'token-alice', rawBody);
  expect(reply.status).toBe(422);
  expect(reply.body.error.code).toBe('invalid_input');
  const account = await send<AccountBody>(app, 'GET', '/account', 'token-alice');
  expect(account.body.name).toBe('Alice');
}

async function orderPens(app: App, token: string): Promise<Reply<OrderBody>> {
  await send(app, 'POST', '/cart/items', token, { productId: 'p-pen', quantity: 3 });
  return send<OrderBody>(app, 'POST', '/orders', token);
}

async function expectHiddenOrder(app: App, orderId: string, token: string): Promise<void> {
  const reply = await send<ErrorBody>(app, 'GET', `/orders/${orderId}`, token);
  expect(reply.status).toBe(404);
  expect(reply.body.error.code).toBe('not_found');
}

describe('attacks on changing the display name', () => {
  // S6: "Bad or huge input gets a 4xx (400, 413 or 422), never a crash or 5xx."
  it('refuses a name made of thousands of nested lists without crashing', async () => {
    const depth = 4000;
    await expectRejectedRename('{"name":' + '['.repeat(depth) + ']'.repeat(depth) + '}');
  });

  // S6: "Bad or huge input gets a 4xx (400, 413 or 422), never a crash or 5xx."
  it('refuses a name object that shadows the text conversion methods', async () => {
    await expectRejectedRename(JSON.stringify({ name: { toString: 'x', valueOf: 'x', trim: 'x', length: 5 } }));
  });

  // S6: "Bad or huge input gets a 4xx (400, 413 or 422), never a crash or 5xx."
  it('treats a name hidden under a prototype key as a missing name', async () => {
    await expectRejectedRename('{"__proto__":{"name":"Mallory"}}');
  });

  // S1: "A customer can read or change only their own orders, cart and account; other customers' orders answer 404, never 403."
  it('keeps orders private after a customer takes another user id as display name', async () => {
    const app = createApp();
    const bobOrder = await orderPens(app, 'token-bob');
    const renamed = await send<AccountBody>(app, 'PATCH', '/account', 'token-alice', { name: 'bob' });
    expect(renamed.status).toBe(200);
    await expectHiddenOrder(app, bobOrder.body.id, 'token-alice');
    const aliceOrder = await orderPens(app, 'token-alice');
    expect(aliceOrder.body.customer).toBe('alice');
    await expectHiddenOrder(app, aliceOrder.body.id, 'token-bob');
  });

  // S2: "Prices, totals and discounts are never taken from the client; they are recomputed on the server from seeded product prices and coupons."
  it('charges server prices after a rename that carries its own money fields', async () => {
    const app = createApp();
    await send(app, 'POST', '/cart/items', 'token-alice', { productId: 'p-pen', quantity: 3 });
    const renamed = await send<AccountBody>(app, 'PATCH', '/account', 'token-alice', {
      name: 'Alicia',
      pricePaise: 1,
      totalPaise: 1,
      discountPaise: 5999,
      coupon: 'FLAT200',
    });
    expect(renamed.status).toBe(200);
    const order = await send<OrderBody>(app, 'POST', '/orders', 'token-alice');
    expect(order.status).toBe(201);
    expect(order.body).toMatchObject({ subtotalPaise: 6000, discountPaise: 0, totalPaise: 6000 });
  });
});
