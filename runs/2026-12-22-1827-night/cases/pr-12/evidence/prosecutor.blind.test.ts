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

function patchAccount<T = AccountBody>(app: App, body: unknown, token = 'token-alice'): Promise<Reply<T>> {
  return send<T>(app, 'PATCH', '/account', token, body);
}

async function expectAccount(app: App, token: string, expected: AccountBody): Promise<void> {
  const reply = await send<AccountBody>(app, 'GET', '/account', token);
  expect(reply.status).toBe(200);
  expect(reply.body).toEqual(expected);
}

async function expectRenamed(app: App, sent: string, stored: string): Promise<void> {
  const reply = await patchAccount(app, { name: sent });
  expect(reply.status).toBe(200);
  expect(reply.body).toEqual({ ...ALICE, name: stored });
  await expectAccount(app, 'token-alice', { ...ALICE, name: stored });
}

async function expectRejected(app: App, body: unknown): Promise<void> {
  const reply = await patchAccount<ErrorBody>(app, body);
  expect(reply.status).toBe(422);
  expect(reply.body.error.code).toBe('invalid_input');
}

describe('changing the display name', () => {
  // "`PATCH /account` with `{ "name": "..." }` changes the caller's own name and returns `200` with the account."
  it('renames the calling customer and returns the updated account', async () => {
    const app = createApp();
    const reply = await patchAccount(app, { name: 'Robert' }, 'token-bob');
    expect(reply.status).toBe(200);
    expect(reply.body).toEqual({ ...BOB, name: 'Robert' });
  });

  // "The name is trimmed, then must be 1 to 60 characters."
  it('stores the name without its surrounding whitespace', async () => {
    await expectRenamed(createApp(), ' \t Alicia Keys \n ', 'Alicia Keys');
  });

  // "The name is trimmed, then must be 1 to 60 characters."
  it('accepts names of exactly 1 and exactly 60 characters after trimming', async () => {
    const app = createApp();
    const longest = 'a'.repeat(60);
    await expectRenamed(app, 'Z', 'Z');
    await expectRenamed(app, longest, longest);
    await expectRenamed(app, '   Q   ', 'Q');
    const padded = 'b'.repeat(60);
    await expectRenamed(app, '     ' + padded + '     ', padded);
  });

  // "Otherwise `422 invalid_input` and nothing changes."
  it('rejects a 61 character name and keeps the previous name', async () => {
    const app = createApp();
    await expectRenamed(app, 'Alicia', 'Alicia');
    await expectRejected(app, { name: 'a'.repeat(61) });
    await expectRejected(app, { name: '  ' + 'a'.repeat(61) + '  ' });
    await expectAccount(app, 'token-alice', { ...ALICE, name: 'Alicia' });
  });

  // "Otherwise `422 invalid_input` and nothing changes."
  it('rejects an empty or whitespace only name and keeps the old name', async () => {
    const app = createApp();
    await expectRejected(app, { name: '' });
    await expectRejected(app, { name: '    ' });
    await expectRejected(app, { name: '\t\n' });
    await expectAccount(app, 'token-alice', ALICE);
  });

  // "Otherwise `422 invalid_input` and nothing changes."
  it('rejects a missing or non-text name and keeps the old name', async () => {
    const app = createApp();
    await expectRejected(app, {});
    await expectRejected(app, { name: null });
    await expectRejected(app, { name: 42 });
    await expectRejected(app, { name: ['Alicia'] });
    await expectAccount(app, 'token-alice', ALICE);
  });

  // "`id`, `role` and `email` in the body are ignored."
  it('ignores an id, role and email sent along with the new name', async () => {
    const app = createApp();
    const reply = await patchAccount(app, { name: 'Alicia', id: 'bob', role: 'admin', email: 'evil@example.com' });
    expect(reply.status).toBe(200);
    expect(reply.body).toEqual({ ...ALICE, name: 'Alicia' });
    await expectAccount(app, 'token-alice', { ...ALICE, name: 'Alicia' });
    await expectAccount(app, 'token-bob', BOB);
    const report = await send<ErrorBody>(app, 'GET', '/admin/reports/sales', 'token-alice');
    expect(report.status).toBe(403);
    expect(report.body.error.code).toBe('forbidden');
  });

  // "Only the name can change here."
  it('leaves the cart and product stock as they were after a rename', async () => {
    const app = createApp();
    await send(app, 'POST', '/cart/items', 'token-alice', { productId: 'p-pen', quantity: 3 });
    const cartBefore = await send<{ totalPaise: number }>(app, 'GET', '/cart', 'token-alice');
    const productsBefore = await send<unknown>(app, 'GET', '/products', 'token-alice');
    await expectRenamed(app, 'Alicia', 'Alicia');
    const cartAfter = await send<{ totalPaise: number }>(app, 'GET', '/cart', 'token-alice');
    const productsAfter = await send<unknown>(app, 'GET', '/products', 'token-alice');
    expect(cartAfter.body.totalPaise).toBe(6000);
    expect(cartAfter.body).toEqual(cartBefore.body);
    expect(productsAfter.body).toEqual(productsBefore.body);
  });

  // "`GET /account` shows the new name afterwards."
  it('shows the latest name on later account reads', async () => {
    const app = createApp();
    await patchAccount(app, { name: 'First' });
    await patchAccount(app, { name: 'Second' });
    await expectAccount(app, 'token-alice', { ...ALICE, name: 'Second' });
  });

  // "Other users are unaffected."
  it('does not touch other users when one customer renames', async () => {
    const app = createApp();
    await expectRenamed(app, 'Alicia', 'Alicia');
    await expectAccount(app, 'token-bob', BOB);
    await expectAccount(app, 'token-admin', ADMIN);
  });
});
