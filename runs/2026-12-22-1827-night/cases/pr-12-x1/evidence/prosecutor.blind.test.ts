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
  email: string;
}

interface ErrorBody {
  error: { code: string };
}

const ALICE: AccountBody = { id: 'alice', role: 'customer', name: 'Alice', email: 'alice@example.com' };
const BOB: AccountBody = { id: 'bob', role: 'customer', name: 'Bob', email: 'bob@example.com' };
const ADMIN: AccountBody = { id: 'admin', role: 'admin', name: 'Admin', email: 'admin@example.com' };

async function send<T>(app: App, method: string, path: string, token: string, body?: unknown): Promise<Reply<T>> {
  const headers: Record<string, string> = { Authorization: `Bearer ${token}` };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const response = await app.request(path, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  return { status: response.status, body: JSON.parse(text) as T };
}

function rename<T>(app: App, token: string, body: unknown): Promise<Reply<T>> {
  return send<T>(app, 'PATCH', '/account', token, body);
}

async function readAccount(app: App, token: string): Promise<AccountBody> {
  const reply = await send<AccountBody>(app, 'GET', '/account', token);
  expect(reply.status).toBe(200);
  return reply.body;
}

async function expectRefused(app: App, token: string, body: unknown): Promise<void> {
  const reply = await rename<ErrorBody>(app, token, body);
  expect(reply.status).toBe(422);
  expect(reply.body.error.code).toBe('invalid_input');
}

describe('changing the display name: cross-examination', () => {
  // "`PATCH /account` with `{ "name": "..." }` changes the caller's own name and returns `200` with the account."
  it('lets an admin rename their own account and keeps the admin role in the reply', async () => {
    const app = createApp();
    const reply = await rename<AccountBody>(app, 'token-admin', { name: 'Shop Keeper' });
    expect(reply.status).toBe(200);
    expect(reply.body).toEqual({ ...ADMIN, name: 'Shop Keeper' });
  });

  // "The name is trimmed, then must be 1 to 60 characters."
  it('counts spaces inside a name toward the 60 character limit', async () => {
    const app = createApp();
    const sixty = `A${' '.repeat(58)}B`;
    const accepted = await rename<AccountBody>(app, 'token-alice', { name: sixty });
    expect(accepted.status).toBe(200);
    expect(accepted.body.name).toBe(sixty);
    await expectRefused(app, 'token-alice', { name: `C${' '.repeat(59)}D` });
  });

  // "The name is trimmed, then must be 1 to 60 characters."
  it('strips tabs and line breaks from both ends before measuring the name', async () => {
    const app = createApp();
    const sixty = 'n'.repeat(60);
    const reply = await rename<AccountBody>(app, 'token-alice', { name: `\t\r\n${sixty}\n\t` });
    expect(reply.status).toBe(200);
    expect(reply.body.name).toBe(sixty);
  });

  // "The name is trimmed, then must be 1 to 60 characters."
  it('accepts 60 accented letters even though they take more than 60 bytes', async () => {
    const app = createApp();
    const accented = '\u00e9'.repeat(60);
    const reply = await rename<AccountBody>(app, 'token-bob', { name: accented });
    expect(reply.status).toBe(200);
    expect(reply.body.name).toBe(accented);
  });

  // "Otherwise `422 invalid_input` and nothing changes."
  it('refuses a padded 61 character name without changing any part of the account', async () => {
    const app = createApp();
    await expectRefused(app, 'token-alice', {
      name: `  ${'x'.repeat(61)}  `,
      id: 'bob',
      role: 'admin',
      email: 'new@example.com',
    });
    expect(await readAccount(app, 'token-alice')).toEqual(ALICE);
    expect(await readAccount(app, 'token-bob')).toEqual(BOB);
  });

  // "Only the name can change here."
  it('leaves an order placed before the rename exactly as it was', async () => {
    const app = createApp({ now: () => new Date('2026-03-04T05:06:07.000Z') });
    await send(app, 'POST', '/cart/items', 'token-alice', { productId: 'p-pen', quantity: 3 });
    const placed = await send<{ id: string; customer: string; totalPaise: number }>(app, 'POST', '/orders', 'token-alice');
    expect(placed.status).toBe(201);
    const renamed = await rename<AccountBody>(app, 'token-alice', { name: 'Alicia' });
    expect(renamed.status).toBe(200);
    const after = await send<{ customer: string; totalPaise: number }>(app, 'GET', '/orders/o-1', 'token-alice');
    expect(after.status).toBe(200);
    expect(after.body).toEqual(placed.body);
    expect(after.body.customer).toBe('alice');
    expect(after.body.totalPaise).toBe(6000);
  });

  // "Other users are unaffected."
  it('keeps both accounts separate when a customer takes the same name as another user', async () => {
    const app = createApp();
    const reply = await rename<AccountBody>(app, 'token-alice', { name: 'Bob' });
    expect(reply.status).toBe(200);
    expect(reply.body).toEqual({ ...ALICE, name: 'Bob' });
    expect(await readAccount(app, 'token-bob')).toEqual(BOB);
  });

  // "`GET /account` shows the new name afterwards."
  it('still shows the accepted name after a later rename is refused', async () => {
    const app = createApp();
    const accepted = await rename<AccountBody>(app, 'token-bob', { name: 'Robert' });
    expect(accepted.status).toBe(200);
    await expectRefused(app, 'token-bob', { name: '\t\n' });
    expect(await readAccount(app, 'token-bob')).toEqual({ ...BOB, name: 'Robert' });
  });
});
