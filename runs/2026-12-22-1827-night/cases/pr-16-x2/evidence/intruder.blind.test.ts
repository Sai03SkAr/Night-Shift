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

interface Body {
  addresses?: Address[];
  error?: { code: string };
}

interface Reply {
  status: number;
  body: Body;
}

const BOOK = '/account/addresses';
const ALICE = 'token-alice';
const BOB = 'token-bob';
const HOME = { label: 'Home', line1: '1 Main Street', city: 'Pune', pincode: '411001' };

async function sendRaw(app: App, method: string, path: string, token?: string, raw?: string): Promise<Reply> {
  const headers: Record<string, string> = {};
  if (token !== undefined) headers['Authorization'] = `Bearer ${token}`;
  if (raw !== undefined) headers['Content-Type'] = 'application/json';
  const response = await app.request(path, { method, headers, body: raw });
  const text = await response.text();
  return { status: response.status, body: text === '' ? {} : (JSON.parse(text) as Body) };
}

async function save(app: App, token: string): Promise<void> {
  const reply = await sendRaw(app, 'POST', BOOK, token, JSON.stringify(HOME));
  expect(reply.status).toBe(201);
}

async function listOf(app: App, token: string): Promise<Address[] | undefined> {
  const reply = await sendRaw(app, 'GET', BOOK, token);
  expect(reply.status).toBe(200);
  return reply.body.addresses;
}

function expectError(reply: Reply, status: number, code: string): void {
  expect(reply.status).toBe(status);
  expect(reply.body.error?.code).toBe(code);
}

async function expectOnlyHome(app: App): Promise<void> {
  expect(await listOf(app, ALICE)).toEqual([{ id: 'a-1', ...HOME }]);
}

describe('address book attacks', () => {
  // S1: "A customer can read or change only their own orders, cart and account; other customers' orders answer 404, never 403."
  it('ignores a query string in which Bob names Alice as the address owner', async () => {
    const app = createApp();
    await save(app, ALICE);
    const owner = '?userId=alice&user=alice&customer=alice';

    const listed = await sendRaw(app, 'GET', BOOK + owner, BOB);
    expect(listed.status).toBe(200);
    expect(listed.body.addresses).toEqual([]);

    expectError(await sendRaw(app, 'DELETE', `${BOOK}/a-1${owner}`, BOB), 404, 'not_found');
    await expectOnlyHome(app);
  });

  // S1: "A customer can read or change only their own orders, cart and account; other customers' orders answer 404, never 403."
  it('offers Bob no other method that reaches the address of Alice', async () => {
    const app = createApp();
    await save(app, ALICE);
    const forged = JSON.stringify({ ...HOME, label: 'Taken', userId: 'alice' });

    expectError(await sendRaw(app, 'GET', `${BOOK}/a-1`, BOB), 404, 'not_found');
    expectError(await sendRaw(app, 'PUT', `${BOOK}/a-1`, BOB, forged), 404, 'not_found');
    expectError(await sendRaw(app, 'PATCH', `${BOOK}/a-1`, BOB, forged), 404, 'not_found');
    expectError(await sendRaw(app, 'DELETE', BOOK, BOB), 404, 'not_found');
    await expectOnlyHome(app);
  });

  // S1: "A customer can read or change only their own orders, cart and account; other customers' orders answer 404, never 403."
  it('checks the token before looking at a broken or oversized address body', async () => {
    const app = createApp();
    await save(app, ALICE);
    const bodies = ['{"label":', '[]', JSON.stringify({ ...HOME, note: 'x'.repeat(10_500) })];

    for (const raw of bodies) {
      expectError(await sendRaw(app, 'POST', BOOK, undefined, raw), 401, 'unauthenticated');
      expectError(await sendRaw(app, 'POST', BOOK, 'token-mallory', raw), 401, 'unauthenticated');
    }
    await expectOnlyHome(app);
  });

  // S3: "User text is never run as a query, path or code; it is only compared with known ids and codes, and unknown values give 404 or 422."
  it('treats built-in property names and broken escapes as unknown address ids', async () => {
    const app = createApp();
    await save(app, ALICE);
    const ids = ['__proto__', 'constructor', 'toString', 'length', '0', '%E0%A4%A', '%00', 'a'.repeat(3000)];

    for (const id of ids) {
      expectError(await sendRaw(app, 'DELETE', `${BOOK}/${id}`, ALICE), 404, 'not_found');
    }
    await expectOnlyHome(app);
  });

  // S6: "Bad or huge input gets a 4xx (400, 413 or 422), never a crash or 5xx."
  it('rejects deeply nested values in an address body without crashing', async () => {
    const app = createApp();
    const nested = '['.repeat(4000) + ']'.repeat(4000);
    const inLabel = '{"label":' + nested + ',"line1":"1 Main Street","city":"Pune","pincode":"411001"}';

    expectError(await sendRaw(app, 'POST', BOOK, ALICE, inLabel), 422, 'invalid_input');
    expectError(await sendRaw(app, 'POST', BOOK, ALICE, nested), 422, 'invalid_input');
    expect(await listOf(app, ALICE)).toEqual([]);
  });

  // S6: "Bad or huge input gets a 4xx (400, 413 or 422), never a crash or 5xx."
  it('reports bad input ahead of the limit when the address book is already full', async () => {
    const app = createApp();
    for (let count = 0; count < 5; count += 1) {
      await save(app, ALICE);
    }
    const huge = JSON.stringify({ ...HOME, note: 'x'.repeat(10_500) });
    const wrongType = JSON.stringify({ ...HOME, pincode: 411001 });

    expectError(await sendRaw(app, 'POST', BOOK, ALICE, '{"label":'), 400, 'bad_json');
    expectError(await sendRaw(app, 'POST', BOOK, ALICE, huge), 413, 'payload_too_large');
    expectError(await sendRaw(app, 'POST', BOOK, ALICE, wrongType), 422, 'invalid_input');
    expectError(await sendRaw(app, 'POST', BOOK, ALICE, 'null'), 422, 'invalid_input');
    expect(await listOf(app, ALICE)).toHaveLength(5);
  });
});
