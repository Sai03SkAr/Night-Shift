import { describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.ts';

type App = ReturnType<typeof createApp>;

interface Address {
  id: string;
  label: string;
  line1: string;
  city: string;
  pincode: string;
}

interface AddressList {
  addresses: Address[];
}

interface ErrorBody {
  error: { code: string };
}

const ALICE = 'token-alice';
const BOB = 'token-bob';
const PATH = '/account/addresses';
const VALID = { label: 'Home', line1: '12 Main Road', city: 'Pune', pincode: '411001' };

async function send(app: App, method: string, path: string, token: string, body?: unknown) {
  const headers: Record<string, string> = { Authorization: `Bearer ${token}` };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const response = await app.request(path, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: response.status, text: await response.text() };
}

function parse<T>(text: string): T {
  return JSON.parse(text) as T;
}

function post(app: App, token: string, fields: Record<string, unknown> = {}) {
  return send(app, 'POST', PATH, token, { ...VALID, ...fields });
}

async function add(app: App, token: string, label: string): Promise<Address> {
  const reply = await post(app, token, { label });
  expect(reply.status).toBe(201);
  return parse<Address>(reply.text);
}

async function addMany(app: App, token: string, labels: string[]): Promise<string[]> {
  const ids: string[] = [];
  for (const label of labels) {
    ids.push((await add(app, token, label)).id);
  }
  return ids;
}

async function list(app: App, token: string): Promise<Address[]> {
  const reply = await send(app, 'GET', PATH, token);
  expect(reply.status).toBe(200);
  return parse<AddressList>(reply.text).addresses;
}

async function listIds(app: App, token: string): Promise<string[]> {
  return (await list(app, token)).map((address) => address.id);
}

async function expectError(reply: { status: number; text: string }, status: number, code: string) {
  expect(reply.status).toBe(status);
  expect(parse<ErrorBody>(reply.text).error.code).toBe(code);
}

async function expectAllInvalid(app: App, cases: Record<string, unknown>[]) {
  for (const fields of cases) {
    await expectError(await post(app, ALICE, fields), 422, 'invalid_input');
  }
  expect(await list(app, ALICE)).toEqual([]);
}

async function otherData(app: App): Promise<string[]> {
  const paths = ['/products', '/cart', '/account', '/orders'];
  const replies = await Promise.all(paths.map((path) => send(app, 'GET', path, ALICE)));
  return replies.map((reply) => reply.text);
}

describe('address book', () => {
  // "`GET /account/addresses` returns `200 { "addresses": [...] }`, only the caller's, oldest first."
  it('lists only the caller addresses with the oldest first', async () => {
    const app = createApp();
    expect(await list(app, ALICE)).toEqual([]);
    await add(app, ALICE, 'Zulu');
    await add(app, BOB, 'Bob flat');
    await add(app, ALICE, 'Alpha');
    expect((await list(app, ALICE)).map((address) => address.label)).toEqual(['Zulu', 'Alpha']);
    expect((await list(app, BOB)).map((address) => address.label)).toEqual(['Bob flat']);
    expect(await list(app, 'token-admin')).toEqual([]);
  });

  // "`POST /account/addresses` with `{ "label", "line1", "city", "pincode" }` returns `201` with the saved address, including an `id` (`a-1`, `a-2`, ... across all users)."
  it('returns each saved address with an id counted across all users and changes nothing else', async () => {
    const app = createApp();
    expect((await send(app, 'POST', '/cart/items', ALICE, { productId: 'p-pen', quantity: 3 })).status).toBe(200);
    const before = await otherData(app);
    expect(await add(app, ALICE, 'Home')).toMatchObject({ ...VALID, id: 'a-1' });
    expect(await add(app, BOB, 'Office')).toMatchObject({ ...VALID, label: 'Office', id: 'a-2' });
    expect(await add(app, ALICE, 'Gym')).toMatchObject({ ...VALID, label: 'Gym', id: 'a-3' });
    expect(await otherData(app)).toEqual(before);
  });

  // "`label` is 1 to 20 characters, `line1` 1 to 100, `city` 1 to 50, all after trimming."
  it('accepts text fields at their shortest and longest lengths measured after trimming', async () => {
    const app = createApp();
    const shortest = { label: 'a', line1: 'b', city: 'c' };
    const longest = { label: 'a'.repeat(20), line1: 'b'.repeat(100), city: 'c'.repeat(50) };
    const padded = {
      label: '   '.concat(longest.label, '   '),
      line1: '   '.concat(longest.line1, '   '),
      city: '   '.concat(longest.city, '   '),
    };
    for (const fields of [shortest, longest, padded]) {
      expect((await post(app, ALICE, fields)).status).toBe(201);
    }
    expect(await list(app, ALICE)).toHaveLength(3);
  });

  // "Otherwise `422 invalid_input`."
  it('rejects text fields that are empty or too long after trimming and saves nothing', async () => {
    await expectAllInvalid(createApp(), [
      { label: '' },
      { label: '   ' },
      { label: 'a'.repeat(21) },
      { line1: '' },
      { line1: '   ' },
      { line1: 'b'.repeat(101) },
      { city: '' },
      { city: '   ' },
      { city: 'c'.repeat(51) },
    ]);
  });

  // "`pincode` is a string of exactly 6 digits that does not start with 0."
  it('accepts only a six digit pincode string that does not start with zero', async () => {
    const app = createApp();
    await expectAllInvalid(app, [
      { pincode: '012345' },
      { pincode: '41100' },
      { pincode: '4110011' },
      { pincode: '41100a' },
      { pincode: ' 411001 ' },
      { pincode: 411001 },
      { pincode: undefined },
    ]);
    for (const pincode of ['100000', '999999']) {
      expect((await post(app, ALICE, { pincode })).status).toBe(201);
    }
  });

  // "A user can have at most 5 addresses. A sixth gives `409 address_limit`."
  it('refuses a sixth address for one user while another user can still add', async () => {
    const app = createApp();
    const ids = await addMany(app, ALICE, ['one', 'two', 'three', 'four', 'five']);
    await expectError(await post(app, ALICE), 409, 'address_limit');
    expect(await listIds(app, ALICE)).toEqual(ids);
    expect((await post(app, BOB)).status).toBe(201);
  });

  // "`DELETE /account/addresses/:id` returns `204` with no body."
  it('deletes one address with an empty 204 reply and leaves the rest alone', async () => {
    const app = createApp();
    await addMany(app, ALICE, ['one', 'two', 'three']);
    await add(app, BOB, 'Bob flat');
    const before = await otherData(app);
    const reply = await send(app, 'DELETE', PATH.concat('/a-2'), ALICE);
    expect(reply).toEqual({ status: 204, text: '' });
    expect(await listIds(app, ALICE)).toEqual(['a-1', 'a-3']);
    expect(await listIds(app, BOB)).toEqual(['a-4']);
    expect(await otherData(app)).toEqual(before);
  });

  // "An unknown id, or another user's address, gives `404 not_found`."
  it('answers not found when deleting an unknown id or an address of another user', async () => {
    const app = createApp();
    await add(app, ALICE, 'Home');
    await expectError(await send(app, 'DELETE', PATH.concat('/a-99'), ALICE), 404, 'not_found');
    await expectError(await send(app, 'DELETE', PATH.concat('/a-1'), BOB), 404, 'not_found');
    await expectError(await send(app, 'DELETE', PATH.concat('/a-1'), 'token-admin'), 404, 'not_found');
    expect(await listIds(app, ALICE)).toEqual(['a-1']);
  });

  // "Ids are never reused."
  it('gives a fresh id after a deletion frees a place in a full address book', async () => {
    const app = createApp();
    await addMany(app, ALICE, ['one', 'two', 'three', 'four', 'five']);
    expect((await send(app, 'DELETE', PATH.concat('/a-5'), ALICE)).status).toBe(204);
    expect((await add(app, ALICE, 'six')).id).toBe('a-6');
    expect(await listIds(app, ALICE)).toEqual(['a-1', 'a-2', 'a-3', 'a-4', 'a-6']);
  });
});
