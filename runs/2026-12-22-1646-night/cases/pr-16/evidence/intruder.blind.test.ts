import { describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.ts';

type App = ReturnType<typeof createApp>;

interface Body {
  id?: string;
  addresses?: { id: string }[];
  error?: { code: string };
}

interface Reply {
  status: number;
  body: Body;
}

const ADDRESSES = '/account/addresses';
const ALICE = 'token-alice';
const BOB = 'token-bob';
const HOME = { label: 'Home', line1: '12 Lake Road', city: 'Pune', pincode: '411001' };

async function sendRaw(app: App, method: string, path: string, token?: string, raw?: string): Promise<Reply> {
  const headers: Record<string, string> = {};
  if (token !== undefined) headers['Authorization'] = `Bearer ${token}`;
  if (raw !== undefined) headers['Content-Type'] = 'application/json';
  const response = await app.request(path, { method, headers, body: raw });
  const text = await response.text();
  return { status: response.status, body: text === '' ? {} : (JSON.parse(text) as Body) };
}

function send(app: App, method: string, path: string, token?: string, body?: unknown): Promise<Reply> {
  return sendRaw(app, method, path, token, body === undefined ? undefined : JSON.stringify(body));
}

async function addAddress(app: App, token: string, extra: Record<string, string> = {}): Promise<string> {
  const reply = await send(app, 'POST', ADDRESSES, token, { ...HOME, ...extra });
  expect(reply.status).toBe(201);
  return String(reply.body.id);
}

async function listIds(app: App, token: string): Promise<string[] | undefined> {
  const reply = await send(app, 'GET', ADDRESSES, token);
  expect(reply.status).toBe(200);
  return reply.body.addresses?.map((address) => address.id);
}

function expectError(reply: Reply, status: number, code: string): void {
  expect(reply.status).toBe(status);
  expect(reply.body.error?.code).toBe(code);
}

describe('address book attacks', () => {
  // S1: "A customer can read or change only their own orders, cart and account; other customers' orders answer 404, never 403."
  it('does not let one customer delete the address of another', async () => {
    const app = createApp();
    const victimId = await addAddress(app, ALICE);
    const attack = await send(app, 'DELETE', `${ADDRESSES}/${victimId}`, BOB);
    expectError(attack, 404, 'not_found');
    expect(await listIds(app, ALICE)).toEqual([victimId]);
  });

  // S1: "A customer can read or change only their own orders, cart and account; other customers' orders answer 404, never 403."
  it('ignores owner and id fields that try to plant or reveal addresses across customers', async () => {
    const app = createApp();
    const victimId = await addAddress(app, ALICE);
    const plantedId = await addAddress(app, BOB, { id: victimId, userId: 'alice', customer: 'alice', owner: 'alice' });
    expect(plantedId).not.toBe(victimId);
    expect(await listIds(app, ALICE)).toEqual([victimId]);
    expect(await listIds(app, BOB)).toEqual([plantedId]);
  });

  // S1: "A customer can read or change only their own orders, cart and account; other customers' orders answer 404, never 403."
  it('refuses address reads and changes without a valid bearer token', async () => {
    const app = createApp();
    const victimId = await addAddress(app, ALICE);
    const badTokens = [undefined, '', 'alice', 'token-mallory', '__proto__', 'constructor', ' token-alice'];
    for (const token of badTokens) {
      expectError(await send(app, 'GET', ADDRESSES, token), 401, 'unauthenticated');
      expectError(await send(app, 'POST', ADDRESSES, token, HOME), 401, 'unauthenticated');
      expectError(await send(app, 'DELETE', `${ADDRESSES}/${victimId}`, token), 401, 'unauthenticated');
    }
    expect(await listIds(app, ALICE)).toEqual([victimId]);
  });

  // S3: "User text is never run as a query, path or code; it is only compared with known ids and codes, and unknown values give 404 or 422."
  it('treats path, query and prototype shaped address ids as unknown', async () => {
    const app = createApp();
    const victimId = await addAddress(app, ALICE);
    const hostileIds = [
      '__proto__',
      'constructor',
      'toString',
      '0',
      '-1',
      '%2A',
      'A-1',
      '..%2Fa-1',
      'a-1%00',
      'a-1%27%20OR%20%271%27%3D%271',
    ];
    for (const hostileId of hostileIds) {
      expectError(await send(app, 'DELETE', `${ADDRESSES}/${hostileId}`, ALICE), 404, 'not_found');
    }
    expect(await listIds(app, ALICE)).toEqual([victimId]);
  });

  // S6: "Bad or huge input gets a 4xx (400, 413 or 422), never a crash or 5xx."
  it('rejects wrongly typed, huge and unparseable address bodies without saving them', async () => {
    const app = createApp();
    const huge = 'x'.repeat(5000);
    const badBodies: unknown[] = [
      null,
      [],
      [HOME],
      'Home',
      42,
      {},
      { ...HOME, label: 7 },
      { ...HOME, label: null },
      { ...HOME, line1: ['12 Lake Road'] },
      { ...HOME, city: { toString: 'Pune' } },
      { ...HOME, pincode: 411001 },
      { ...HOME, pincode: ['411001'] },
      { ...HOME, pincode: '411001\n' },
      { ...HOME, label: huge },
      { ...HOME, line1: huge },
      { ...HOME, city: huge },
      { ...HOME, pincode: '4'.repeat(5000) },
    ];
    for (const body of badBodies) {
      expectError(await send(app, 'POST', ADDRESSES, ALICE, body), 422, 'invalid_input');
    }
    expectError(await sendRaw(app, 'POST', ADDRESSES, ALICE, '{"label":'), 400, 'bad_json');
    expect(await listIds(app, ALICE)).toEqual([]);
  });
});
