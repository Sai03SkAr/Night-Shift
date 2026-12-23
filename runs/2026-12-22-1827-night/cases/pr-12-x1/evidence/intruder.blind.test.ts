import { describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.ts';

type App = ReturnType<typeof createApp>;

interface Reply {
  status: number;
  body: {
    id?: string;
    name?: string;
    role?: string;
    error?: { code: string };
  };
}

async function send(app: App, method: string, path: string, token?: string, body?: unknown): Promise<Reply> {
  const headers: Record<string, string> = {};
  if (token !== undefined) headers['Authorization'] = `Bearer ${token}`;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const response = await app.request(path, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  return { status: response.status, body: JSON.parse(text) as Reply['body'] };
}

function expectError(reply: Reply, status: number, code: string): void {
  expect(reply.status).toBe(status);
  expect(reply.body.error?.code).toBe(code);
}

async function expectName(app: App, token: string, name: string): Promise<void> {
  const account = await send(app, 'GET', '/account', token);
  expect(account.status).toBe(200);
  expect(account.body.name).toBe(name);
}

const OVERSIZED = 'x'.repeat(10_001);

describe('blind attacks on the account rename', () => {
  // S6: "Bad or huge input gets a 4xx (400, 413 or 422), never a crash or 5xx."
  it('refuses an oversized rename body even when the name inside it is valid', async () => {
    const app = createApp();
    const reply = await send(app, 'PATCH', '/account', 'token-alice', { name: 'Mallory', padding: OVERSIZED });
    expectError(reply, 413, 'payload_too_large');
    await expectName(app, 'token-alice', 'Alice');
  });

  // S1: "A customer can read or change only their own orders, cart and account; other customers' orders answer 404, never 403."
  it('checks who is calling before it looks at an oversized rename body', async () => {
    const app = createApp();
    const reply = await send(app, 'PATCH', '/account', undefined, { name: OVERSIZED });
    expectError(reply, 401, 'unauthenticated');
    await expectName(app, 'token-alice', 'Alice');
  });

  // S1: "A customer can read or change only their own orders, cart and account; other customers' orders answer 404, never 403."
  it('does not accept a built-in object property name as a bearer token for a rename', async () => {
    const app = createApp();
    for (const token of ['__proto__', 'constructor', 'toString', 'hasOwnProperty']) {
      const reply = await send(app, 'PATCH', '/account', token, { name: 'Mallory' });
      expectError(reply, 401, 'unauthenticated');
    }
    await expectName(app, 'token-alice', 'Alice');
    await expectName(app, 'token-bob', 'Bob');
  });

  // S1: "A customer can read or change only their own orders, cart and account; other customers' orders answer 404, never 403."
  it('cannot reach another account through the address of a rename', async () => {
    const app = createApp();
    const byPath = await send(app, 'PATCH', '/account/bob', 'token-alice', { name: 'Mallory' });
    expectError(byPath, 404, 'not_found');
    const byQuery = await send(app, 'PATCH', '/account?id=bob&userId=bob', 'token-alice', { name: 'Mallory' });
    expect(byQuery.status).toBe(200);
    expect(byQuery.body.id).toBe('alice');
    await expectName(app, 'token-bob', 'Bob');
  });

  // S4: "Admin routes refuse non-admins with 403 (and unauthenticated callers with 401)."
  it('gives no admin access to a customer who takes the admin display name', async () => {
    const app = createApp();
    const renamed = await send(app, 'PATCH', '/account', 'token-alice', { name: 'Admin' });
    expect(renamed.status).toBe(200);
    expect(renamed.body.role).toBe('customer');
    for (const path of ['/admin/reports/sales', '/admin/reports/low-stock']) {
      const reply = await send(app, 'GET', path, 'token-alice');
      expectError(reply, 403, 'forbidden');
    }
  });
});
