import { describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.ts';

type App = ReturnType<typeof createApp>;

interface Account {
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

interface SendOptions {
  authorization?: string;
  rawBody?: string;
}

const ALICE = 'Bearer token-alice';
const BOB = 'Bearer token-bob';

const ALICE_SEED: Account = { id: 'alice', role: 'customer', name: 'Alice', email: 'alice@example.com' };
const BOB_SEED: Account = { id: 'bob', role: 'customer', name: 'Bob', email: 'bob@example.com' };

async function send<T>(app: App, method: string, path: string, options: SendOptions): Promise<Reply<T>> {
  const headers: Record<string, string> = {};
  if (options.authorization !== undefined) headers['Authorization'] = options.authorization;
  if (options.rawBody !== undefined) headers['Content-Type'] = 'application/json';
  const response = await app.request(path, { method, headers, body: options.rawBody });
  const text = await response.text();
  return { status: response.status, body: JSON.parse(text) as T };
}

function patchAccount<T>(app: App, rawBody: string, authorization?: string): Promise<Reply<T>> {
  return send<T>(app, 'PATCH', '/account', { authorization, rawBody });
}

async function expectAccount(app: App, authorization: string, expected: Account): Promise<void> {
  const reply = await send<Account>(app, 'GET', '/account', { authorization });
  expect(reply.status).toBe(200);
  expect(reply.body).toEqual(expected);
}

async function expectRefusal(app: App, rawBody: string, status: number, code: string, authorization?: string): Promise<void> {
  const reply = await patchAccount<ErrorBody>(app, rawBody, authorization);
  expect(reply.status).toBe(status);
  expect(reply.body.error.code).toBe(code);
}

async function expectAdminRouteForbidden(app: App, authorization: string): Promise<void> {
  const reply = await send<ErrorBody>(app, 'GET', '/admin/reports/sales', { authorization });
  expect(reply.status).toBe(403);
  expect(reply.body.error.code).toBe('forbidden');
}

describe('blind attacks on changing the display name', () => {
  // S1: "A customer can read or change only their own orders, cart and account"
  it('keeps another account untouched when the rename body names that account', async () => {
    const app = createApp();
    const body = JSON.stringify({ name: 'Mallory', id: 'bob', userId: 'bob', email: 'bob@example.com' });
    const reply = await patchAccount<Account>(app, body, ALICE);
    expect(reply.status).toBe(200);
    expect(reply.body).toEqual({ ...ALICE_SEED, name: 'Mallory' });
    await expectAccount(app, BOB, BOB_SEED);
    await expectAccount(app, ALICE, { ...ALICE_SEED, name: 'Mallory' });
  });

  // S1: "A customer can read or change only their own orders, cart and account"
  it('refuses a rename from a caller without a valid bearer token', async () => {
    const app = createApp();
    const body = JSON.stringify({ name: 'Mallory', id: 'alice' });
    const credentials = [undefined, 'Bearer token-nobody', 'Bearer  token-alice', 'token-alice', 'Basic token-alice'];
    for (const authorization of credentials) {
      await expectRefusal(app, body, 401, 'unauthenticated', authorization);
    }
    await expectAccount(app, ALICE, ALICE_SEED);
  });

  // S4: "Admin routes refuse non-admins with 403 (and unauthenticated callers with 401)."
  it('does not let a customer become an admin by sending a role with the new name', async () => {
    const app = createApp();
    const reply = await patchAccount<Account>(app, JSON.stringify({ name: 'Mallory', role: 'admin' }), ALICE);
    expect(reply.status).toBe(200);
    expect(reply.body.role).toBe('customer');
    await expectAccount(app, ALICE, { ...ALICE_SEED, name: 'Mallory' });
    await expectAdminRouteForbidden(app, ALICE);
  });

  // S3: "User text is never run as a query, path or code"
  it('does not let prototype keys in the rename body grant admin rights', async () => {
    const app = createApp();
    const body = '{"name":"Mallory","__proto__":{"role":"admin"},"constructor":{"prototype":{"role":"admin"}}}';
    const reply = await patchAccount<Account>(app, body, ALICE);
    expect(reply.status).toBe(200);
    expect(reply.body).toEqual({ ...ALICE_SEED, name: 'Mallory' });
    await expectAccount(app, BOB, BOB_SEED);
    await expectAdminRouteForbidden(app, ALICE);
    await expectAdminRouteForbidden(app, BOB);
  });

  // S6: "Bad or huge input gets a 4xx (400, 413 or 422), never a crash or 5xx."
  it('rejects a display name of the wrong type or size and changes nothing', async () => {
    const app = createApp();
    const names: unknown[] = [42, true, null, ['Mallory'], { toString: 'Mallory' }, '   ', 'x'.repeat(61), 'x'.repeat(5000)];
    for (const name of names) {
      await expectRefusal(app, JSON.stringify({ name }), 422, 'invalid_input', ALICE);
    }
    await expectAccount(app, ALICE, ALICE_SEED);
  });

  // S6: "Bad or huge input gets a 4xx (400, 413 or 422), never a crash or 5xx."
  it('answers a broken or non-object rename body with a client error', async () => {
    const app = createApp();
    await expectRefusal(app, '{"name":"Mallory"', 400, 'bad_json', ALICE);
    for (const rawBody of ['null', '"Mallory"', '["Mallory"]', '7']) {
      await expectRefusal(app, rawBody, 422, 'invalid_input', ALICE);
    }
    await expectAccount(app, ALICE, ALICE_SEED);
  });
});
