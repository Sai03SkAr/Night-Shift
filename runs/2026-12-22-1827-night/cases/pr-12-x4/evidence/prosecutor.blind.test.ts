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

interface OrderBody {
  id: string;
  customer: string;
  status: string;
  totalPaise: number;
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

function rename<T = AccountBody>(app: App, token: string, body: unknown): Promise<Reply<T>> {
  return send<T>(app, 'PATCH', '/account', token, body);
}

async function expectAccount(app: App, token: string, expected: AccountBody): Promise<void> {
  const reply = await send<AccountBody>(app, 'GET', '/account', token);
  expect(reply.status).toBe(200);
  expect(reply.body).toEqual(expected);
}

async function expectRenamed(app: App, token: string, sent: string, expected: AccountBody): Promise<void> {
  const reply = await rename(app, token, { name: sent });
  expect(reply.status).toBe(200);
  expect(reply.body).toEqual(expected);
  await expectAccount(app, token, expected);
}

async function lampStock(app: App): Promise<number> {
  const reply = await send<{ stock: number }>(app, 'GET', '/products/p-lamp', 'token-bob');
  expect(reply.status).toBe(200);
  return reply.body.stock;
}

describe('changing the display name, further boundaries and combinations', () => {
  // "The name is trimmed, then must be 1 to 60 characters."
  it('takes names that look like empty or special values as ordinary text', async () => {
    const app = createApp();
    for (const name of ['0', 'null', 'false', 'undefined', '__proto__']) {
      await expectRenamed(app, 'token-alice', name, { ...ALICE, name });
    }
  });

  // "The name is trimmed, then must be 1 to 60 characters."
  it('measures a name padded on one side only by what is left after trimming', async () => {
    const app = createApp();
    const leading = 'L'.repeat(60);
    const trailing = 'T'.repeat(60);
    await expectRenamed(app, 'token-alice', `    ${leading}`, { ...ALICE, name: leading });
    await expectRenamed(app, 'token-alice', `${trailing}    `, { ...ALICE, name: trailing });
  });

  // "The name is trimmed, then must be 1 to 60 characters."
  it('keeps tabs and line breaks inside a name and counts them toward the limit', async () => {
    const app = createApp();
    const sixty = `A${'\t\n'.repeat(29)}B`;
    await expectRenamed(app, 'token-bob', sixty, { ...BOB, name: sixty });

    const refused = await rename<ErrorBody>(app, 'token-bob', { name: `A${'\t\n'.repeat(29)}BC` });
    expect(refused.status).toBe(422);
    expect(refused.body.error.code).toBe('invalid_input');
    await expectAccount(app, 'token-bob', { ...BOB, name: sixty });
  });

  // "`id`, `role` and `email` in the body are ignored."
  it('renames only the admin when the admin sends the id and email of a customer', async () => {
    const app = createApp();
    const expected = { ...ADMIN, name: 'Shop Keeper' };
    const reply = await rename(app, 'token-admin', {
      name: 'Shop Keeper',
      id: 'alice',
      email: 'alice@example.com',
      role: 'customer',
    });
    expect(reply.status).toBe(200);
    expect(reply.body).toEqual(expected);
    await expectAccount(app, 'token-admin', expected);
    await expectAccount(app, 'token-alice', ALICE);
  });

  // "`id`, `role` and `email` in the body are ignored."
  it('lets a customer cancel an earlier order after a rename that sent another user id', async () => {
    const app = createApp({ now: () => new Date('2026-03-04T05:06:07.000Z') });
    await send(app, 'POST', '/cart/items', 'token-bob', { productId: 'p-lamp', quantity: 3 });
    const placed = await send<OrderBody>(app, 'POST', '/orders', 'token-bob');
    expect(placed.status).toBe(201);
    expect(await lampStock(app)).toBe(2);

    const renamed = await rename(app, 'token-bob', { name: 'Robert', id: 'alice' });
    expect(renamed.status).toBe(200);
    expect(renamed.body).toEqual({ ...BOB, name: 'Robert' });

    const cancelled = await send<OrderBody>(app, 'POST', `/orders/${placed.body.id}/cancel`, 'token-bob');
    expect(cancelled.status).toBe(200);
    expect(cancelled.body).toMatchObject({ customer: 'bob', status: 'cancelled', totalPaise: 389700 });
    expect(await lampStock(app)).toBe(5);
  });

  // "Otherwise `422 invalid_input` and nothing changes."
  it('leaves every account at its seed values after an admin and a customer both send blank names', async () => {
    const app = createApp();
    for (const token of ['token-admin', 'token-bob']) {
      const reply = await rename<ErrorBody>(app, token, { name: '\r\n \t', id: 'alice' });
      expect(reply.status).toBe(422);
      expect(reply.body.error.code).toBe('invalid_input');
    }
    await expectAccount(app, 'token-admin', ADMIN);
    await expectAccount(app, 'token-bob', BOB);
    await expectAccount(app, 'token-alice', ALICE);
  });
});
