import { describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.ts';

type App = ReturnType<typeof createApp>;

interface AddressBody {
  id: string;
}

interface ListBody {
  addresses: AddressBody[];
}

interface ErrorBody {
  error: { code: string };
}

interface Reply {
  status: number;
  text: string;
}

const VALID = { label: 'Home', line1: '12 Hill Road', city: 'Pune', pincode: '411001' };
const ROUTE = '/account/addresses';
const ALICE = 'token-alice';
const BOB = 'token-bob';
const ADMIN = 'token-admin';

async function send(app: App, method: string, path: string, token: string, body?: unknown): Promise<Reply> {
  const headers: Record<string, string> = { Authorization: `Bearer ${token}` };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const response = await app.request(path, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: response.status, text: await response.text() };
}

function parse<T>(reply: Reply): T {
  return JSON.parse(reply.text) as T;
}

function post(app: App, token: string, body: unknown = VALID): Promise<Reply> {
  return send(app, 'POST', ROUTE, token, body);
}

function remove(app: App, token: string, id: string): Promise<Reply> {
  return send(app, 'DELETE', `${ROUTE}/${id}`, token);
}

async function savedId(app: App, token: string): Promise<string> {
  const reply = await post(app, token);
  expect(reply.status).toBe(201);
  return parse<AddressBody>(reply).id;
}

async function saveMany(app: App, token: string, count: number): Promise<string[]> {
  const ids: string[] = [];
  for (let index = 0; index < count; index += 1) {
    ids.push(await savedId(app, token));
  }
  return ids;
}

async function listedIds(app: App, token: string): Promise<string[]> {
  const reply = await send(app, 'GET', ROUTE, token);
  expect(reply.status).toBe(200);
  return parse<ListBody>(reply).addresses.map((address) => address.id);
}

function expectError(reply: Reply, status: number, code: string): void {
  expect(reply.status).toBe(status);
  expect(parse<ErrorBody>(reply).error.code).toBe(code);
}

describe('address book boundaries and combinations', () => {
  // "`GET /account/addresses` returns `200 { "addresses": [...] }`, only the caller's, oldest first."
  it('shows an admin only the addresses the admin saved, starting from an empty list', async () => {
    const app = createApp();
    await saveMany(app, ALICE, 1);
    await saveMany(app, BOB, 1);
    expect(await listedIds(app, ADMIN)).toEqual([]);
    await saveMany(app, ADMIN, 1);
    expect(await listedIds(app, ADMIN)).toEqual(['a-3']);
  });

  // "`GET /account/addresses` returns `200 { "addresses": [...] }`, only the caller's, oldest first."
  it('keeps oldest first order when ids grow from one digit to two', async () => {
    const app = createApp();
    await saveMany(app, BOB, 5);
    await saveMany(app, ALICE, 5);
    expect(await listedIds(app, ALICE)).toEqual(['a-6', 'a-7', 'a-8', 'a-9', 'a-10']);
  });

  // "`POST /account/addresses` with `{ "label", "line1", "city", "pincode" }` returns `201` with the saved address, including an `id` (`a-1`, `a-2`, ... across all users)."
  it('spends no id on an invalid address or on a sixth address', async () => {
    const app = createApp();
    expectError(await post(app, ALICE, { ...VALID, pincode: '011001' }), 422, 'invalid_input');
    expect(await saveMany(app, ALICE, 5)).toEqual(['a-1', 'a-2', 'a-3', 'a-4', 'a-5']);
    expectError(await post(app, ALICE), 409, 'address_limit');
    expect(await savedId(app, BOB)).toBe('a-6');
  });

  // "`pincode` is a string of exactly 6 digits that does not start with 0. Otherwise `422 invalid_input`."
  it('rejects a pincode with a space or a newline around its six digits', async () => {
    const app = createApp();
    for (const pincode of [' 411001', '411001 ', '411001\n', '411 001']) {
      expectError(await post(app, ALICE, { ...VALID, pincode }), 422, 'invalid_input');
    }
    expect(await listedIds(app, ALICE)).toEqual([]);
  });

  // "`label` is 1 to 20 characters, `line1` 1 to 100, `city` 1 to 50, all after trimming." "Otherwise `422 invalid_input`."
  it('rejects an address that leaves out any one of the four fields', async () => {
    const app = createApp();
    for (const field of Object.keys(VALID)) {
      const body = Object.fromEntries(Object.entries(VALID).filter(([key]) => key !== field));
      expectError(await post(app, ALICE, body), 422, 'invalid_input');
    }
    expect(await listedIds(app, ALICE)).toEqual([]);
  });

  // "A user can have at most 5 addresses."
  it('does not count a rejected address toward the five a user can have', async () => {
    const app = createApp();
    await saveMany(app, ALICE, 4);
    expectError(await post(app, ALICE, { ...VALID, city: '   ' }), 422, 'invalid_input');
    await saveMany(app, ALICE, 1);
    expect(await listedIds(app, ALICE)).toHaveLength(5);
  });

  // "A sixth gives `409 address_limit`."
  it('refuses a sixth address again once a freed place has been filled', async () => {
    const app = createApp();
    await saveMany(app, ALICE, 5);
    expect((await remove(app, ALICE, 'a-3')).status).toBe(204);
    await saveMany(app, ALICE, 1);
    expectError(await post(app, ALICE), 409, 'address_limit');
    expect(await listedIds(app, ALICE)).toEqual(['a-1', 'a-2', 'a-4', 'a-5', 'a-6']);
  });

  // "An unknown id, or another user's address, gives `404 not_found`."
  it('answers not found when an admin tries to delete the address of a customer', async () => {
    const app = createApp();
    await saveMany(app, ALICE, 1);
    expectError(await remove(app, ADMIN, 'a-1'), 404, 'not_found');
    expect(await listedIds(app, ALICE)).toEqual(['a-1']);
  });

  // "An unknown id, or another user's address, gives `404 not_found`."
  it('answers not found on a second delete of the same id and removes nothing more', async () => {
    const app = createApp();
    await saveMany(app, ALICE, 2);
    const first = await remove(app, ALICE, 'a-1');
    expect(first.status).toBe(204);
    expect(first.text).toBe('');
    expectError(await remove(app, ALICE, 'a-1'), 404, 'not_found');
    expect(await listedIds(app, ALICE)).toEqual(['a-2']);
  });

  // "Ids are never reused."
  it('never hands out the newest id again after it was deleted, even to another user', async () => {
    const app = createApp();
    await saveMany(app, ALICE, 1);
    await saveMany(app, BOB, 1);
    expect((await remove(app, BOB, 'a-2')).status).toBe(204);
    expect(await savedId(app, ALICE)).toBe('a-3');
    expect((await remove(app, ALICE, 'a-1')).status).toBe(204);
    expect((await remove(app, ALICE, 'a-3')).status).toBe(204);
    expect(await savedId(app, ALICE)).toBe('a-4');
  });
});
