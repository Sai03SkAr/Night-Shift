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
  id?: string;
  error?: { code: string };
}

interface Reply {
  status: number;
  body: Body;
}

const ADDRESSES = '/account/addresses';
const HOME = { label: 'Home', line1: '12 Lake Road', city: 'Pune', pincode: '411001' };

async function sendRaw(app: App, method: string, path: string, authorization?: string, body?: string): Promise<Reply> {
  const headers: Record<string, string> = {};
  if (authorization !== undefined) headers['Authorization'] = authorization;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const response = await app.request(path, { method, headers, body });
  const text = await response.text();
  return { status: response.status, body: text === '' ? {} : (JSON.parse(text) as Body) };
}

function send(app: App, method: string, path: string, token: string, body?: unknown): Promise<Reply> {
  return sendRaw(app, method, path, `Bearer ${token}`, body === undefined ? undefined : JSON.stringify(body));
}

async function appWithAliceAddress(): Promise<App> {
  const app = createApp();
  const saved = await send(app, 'POST', ADDRESSES, 'token-alice', HOME);
  expect(saved.status).toBe(201);
  expect(saved.body.id).toBe('a-1');
  return app;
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
  it('does not let another user see or delete the address of Alice', async () => {
    const app = await appWithAliceAddress();
    for (const token of ['token-bob', 'token-admin']) {
      expect(await listIds(app, token)).toEqual([]);
      expectError(await send(app, 'DELETE', `${ADDRESSES}/a-1`, token), 404, 'not_found');
    }
    expect(await listIds(app, 'token-alice')).toEqual(['a-1']);
  });

  // S1: "A customer can read or change only their own orders, cart and account; other customers' orders answer 404, never 403."
  it('ignores owner and id fields that Bob puts in a new address', async () => {
    const app = await appWithAliceAddress();
    const forged = { ...HOME, label: 'Forged', id: 'a-1', userId: 'alice', user: 'alice', customer: 'alice', owner: 'alice' };
    const saved = await send(app, 'POST', ADDRESSES, 'token-bob', forged);
    expect(saved.status).toBe(201);
    expect(saved.body.id).toBe('a-2');
    expect(await listIds(app, 'token-bob')).toEqual(['a-2']);
    const alice = await send(app, 'GET', ADDRESSES, 'token-alice');
    expect(alice.body.addresses).toEqual([{ id: 'a-1', ...HOME }]);
  });

  // S1: "A customer can read or change only their own orders, cart and account; other customers' orders answer 404, never 403."
  it('refuses to read or change addresses without a valid bearer token', async () => {
    const app = await appWithAliceAddress();
    const credentials = [undefined, '', 'token-alice', 'Bearer', 'Bearer  token-alice', 'Basic token-alice', 'Bearer alice', 'Bearer __proto__'];
    const requests = [
      { method: 'GET', path: ADDRESSES },
      { method: 'POST', path: ADDRESSES, body: JSON.stringify(HOME) },
      { method: 'DELETE', path: `${ADDRESSES}/a-1` },
    ];
    for (const authorization of credentials) {
      for (const { method, path, body } of requests) {
        expectError(await sendRaw(app, method, path, authorization, body), 401, 'unauthenticated');
      }
    }
    expect(await listIds(app, 'token-alice')).toEqual(['a-1']);
  });

  // S3: "User text is never run as a query, path or code; it is only compared with known ids and codes, and unknown values give 404 or 422."
  it('treats path-like and query-like address ids as unknown', async () => {
    const app = await appWithAliceAddress();
    const ids = ['*', '%', '../a-1', 'alice/a-1', "a-1' OR '1'='1", '{"$ne":null}', 'a-.*', '__proto__', 'constructor', 'toString', '0', 'length'];
    for (const id of ids) {
      const reply = await send(app, 'DELETE', `${ADDRESSES}/${encodeURIComponent(id)}`, 'token-bob');
      expectError(reply, 404, 'not_found');
    }
    expect(await listIds(app, 'token-alice')).toEqual(['a-1']);
  });

  // S6: "Bad or huge input gets a 4xx (400, 413 or 422), never a crash or 5xx."
  it('rejects wrongly typed address bodies with invalid_input', async () => {
    const app = createApp();
    const badFields = [
      { label: ['Home'] },
      { label: { toString: 'Home' } },
      { line1: 42 },
      { city: null },
      { city: true },
      { pincode: 411001 },
      { pincode: ['411001'] },
      { pincode: '041100' },
      { pincode: '411001\n' },
      { pincode: ' 411001' },
    ];
    const bodies: unknown[] = [null, 7, 'Home', [HOME], {}, ...badFields.map((bad) => ({ ...HOME, ...bad }))];
    for (const body of bodies) {
      expectError(await send(app, 'POST', ADDRESSES, 'token-alice', body), 422, 'invalid_input');
    }
    expect(await listIds(app, 'token-alice')).toEqual([]);
  });

  // S6: "Bad or huge input gets a 4xx (400, 413 or 422), never a crash or 5xx."
  it('rejects huge address fields and broken JSON with a client error', async () => {
    const app = createApp();
    const huge = '4'.repeat(5000);
    for (const field of Object.keys(HOME)) {
      const reply = await send(app, 'POST', ADDRESSES, 'token-alice', { ...HOME, [field]: huge });
      expectError(reply, 422, 'invalid_input');
    }
    const broken = await sendRaw(app, 'POST', ADDRESSES, 'Bearer token-alice', '{"label":"Home",');
    expectError(broken, 400, 'bad_json');
    expect(await listIds(app, 'token-alice')).toEqual([]);
  });
});
