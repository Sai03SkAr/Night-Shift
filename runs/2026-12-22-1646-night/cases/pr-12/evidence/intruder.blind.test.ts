import { describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.ts';

type App = ReturnType<typeof createApp>;

interface AccountBody {
  id: string;
  role: string;
  name: string;
  email: string;
}

interface ErrorBody {
  error: { code: string };
}

interface Reply<T> {
  status: number;
  body: T;
}

const ALICE = { id: 'alice', role: 'customer', name: 'Alice', email: 'alice@example.com' };
const BOB = { id: 'bob', role: 'customer', name: 'Bob', email: 'bob@example.com' };

// `rawBody` is sent exactly as given, so that broken JSON and `__proto__` keys reach the server.
async function send<T>(app: App, method: string, path: string, token?: string, rawBody?: string): Promise<Reply<T>> {
  const headers: Record<string, string> = {};
  if (token !== undefined) headers['Authorization'] = `Bearer ${token}`;
  if (rawBody !== undefined) headers['Content-Type'] = 'application/json';
  const response = await app.request(path, { method, headers, body: rawBody });
  const text = await response.text();
  return { status: response.status, body: JSON.parse(text) as T };
}

async function expectAccount(app: App, token: string, account: AccountBody): Promise<void> {
  const reply = await send<AccountBody>(app, 'GET', '/account', token);
  expect(reply.status).toBe(200);
  expect(reply.body).toEqual(account);
}

async function expectRefusedRename(app: App, rawBody: string, status: number, code: string): Promise<void> {
  const reply = await send<ErrorBody>(app, 'PATCH', '/account', 'token-alice', rawBody);
  expect(reply.status).toBe(status);
  expect(reply.body.error.code).toBe(code);
}

describe('attacks on changing the display name', () => {
  // S1: "A customer can read or change only their own orders, cart and account; other customers' orders answer 404, never 403."
  it('does not let a customer rename another customer by naming them in the body or query', async () => {
    const app = createApp();
    const body = JSON.stringify({ name: 'Mallory', id: 'bob', userId: 'bob', email: 'bob@example.com' });
    const reply = await send<AccountBody>(app, 'PATCH', '/account?id=bob&userId=bob', 'token-alice', body);
    expect(reply.status).toBe(200);
    expect(reply.body).toEqual({ ...ALICE, name: 'Mallory' });
    await expectAccount(app, 'token-bob', BOB);
    await expectAccount(app, 'token-alice', { ...ALICE, name: 'Mallory' });
  });

  // S1: "A customer can read or change only their own orders, cart and account; other customers' orders answer 404, never 403."
  it('does not expose another account through an id in the rename path', async () => {
    const app = createApp();
    const body = JSON.stringify({ name: 'Mallory' });
    for (const path of ['/account/bob', '/account/..%2Fbob']) {
      const reply = await send<ErrorBody>(app, 'PATCH', path, 'token-alice', body);
      expect(reply.status).toBe(404);
      expect(reply.body.error.code).toBe('not_found');
    }
    await expectAccount(app, 'token-bob', BOB);
  });

  // S1: "A customer can read or change only their own orders, cart and account; other customers' orders answer 404, never 403."
  it('refuses to rename anyone when the token is missing, malformed or unknown', async () => {
    const app = createApp();
    const body = JSON.stringify({ name: 'Mallory', id: 'bob' });
    const tokens = [undefined, '', ' token-bob', 'token-bob extra', 'TOKEN-BOB', '__proto__', 'constructor'];
    for (const token of tokens) {
      const reply = await send<ErrorBody>(app, 'PATCH', '/account', token, body);
      expect(reply.status).toBe(401);
      expect(reply.body.error.code).toBe('unauthenticated');
    }
    await expectAccount(app, 'token-alice', ALICE);
    await expectAccount(app, 'token-bob', BOB);
  });

  // S4: "Admin routes refuse non-admins with 403 (and unauthenticated callers with 401)."
  it('does not turn a customer into an admin through extra fields in a rename', async () => {
    const app = createApp();
    const body = '{"name":"Alice","role":"admin","id":"admin","__proto__":{"role":"admin"}}';
    const renamed = await send<AccountBody>(app, 'PATCH', '/account', 'token-alice', body);
    expect(renamed.status).toBe(200);
    await expectAccount(app, 'token-alice', ALICE);
    const report = await send<ErrorBody>(app, 'GET', '/admin/reports/sales', 'token-alice');
    expect(report.status).toBe(403);
    expect(report.body.error.code).toBe('forbidden');
  });

  // S6: "Bad or huge input gets a 4xx (400, 413 or 422), never a crash or 5xx."
  it('answers wrongly typed, empty or overlong display names with invalid input', async () => {
    const app = createApp();
    const names = [undefined, null, 42, true, ['Mallory'], { trim: 'Mallory' }, '', '   ', 'x'.repeat(61), 'x'.repeat(5000)];
    for (const name of names) {
      await expectRefusedRename(app, JSON.stringify({ name }), 422, 'invalid_input');
    }
  });

  // S6: "Bad or huge input gets a 4xx (400, 413 or 422), never a crash or 5xx."
  it('answers broken, non-object or oversized rename bodies with a client error', async () => {
    const app = createApp();
    for (const rawBody of ['{"name":', 'name=Mallory', '']) {
      await expectRefusedRename(app, rawBody, 400, 'bad_json');
    }
    for (const rawBody of ['null', '[]', '"Mallory"', '7']) {
      await expectRefusedRename(app, rawBody, 422, 'invalid_input');
    }
    const oversized = JSON.stringify({ name: 'Mallory', padding: 'x'.repeat(10_000) });
    await expectRefusedRename(app, oversized, 413, 'payload_too_large');
  });
});
