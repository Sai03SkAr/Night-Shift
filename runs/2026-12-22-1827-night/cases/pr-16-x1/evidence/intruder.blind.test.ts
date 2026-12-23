import { describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.ts';

type App = ReturnType<typeof createApp>;

interface ReplyBody {
  id?: string;
  addresses?: { id: string }[];
  error?: { code: string };
}

interface Reply {
  status: number;
  body: ReplyBody;
}

const PATH = '/account/addresses';
const HOME = { label: 'Home', line1: '1 Main Road', city: 'Pune', pincode: '411001' };

async function send(app: App, method: string, path: string, token: string, payload?: string): Promise<Reply> {
  const headers: Record<string, string> = { Authorization: `Bearer ${token}` };
  if (payload !== undefined) headers['Content-Type'] = 'application/json';
  const response = await app.request(path, { method, headers, body: payload });
  const text = await response.text();
  return { status: response.status, body: text === '' ? {} : (JSON.parse(text) as ReplyBody) };
}

async function saveHomeForAlice(app: App): Promise<void> {
  const saved = await send(app, 'POST', PATH, 'token-alice', JSON.stringify(HOME));
  expect(saved.status).toBe(201);
  expect(saved.body.id).toBe('a-1');
}

async function savedIds(app: App, token: string): Promise<string[] | undefined> {
  const listed = await send(app, 'GET', PATH, token);
  expect(listed.status).toBe(200);
  return listed.body.addresses?.map((address) => address.id);
}

function expectError(reply: Reply, status: number, code: string): void {
  expect(reply.status).toBe(status);
  expect(reply.body.error?.code).toBe(code);
}

describe('blind attacks on the address book', () => {
  // S1: "A customer can read or change only their own orders, cart and account; other customers' orders answer 404, never 403."
  it('gives the admin no way to see or delete the address of a customer', async () => {
    const app = createApp();
    await saveHomeForAlice(app);
    expect(await savedIds(app, 'token-admin')).toEqual([]);
    expectError(await send(app, 'DELETE', `${PATH}/a-1`, 'token-admin'), 404, 'not_found');
    expect(await savedIds(app, 'token-alice')).toEqual(['a-1']);
  });

  // S3: "User text is never run as a query, path or code; it is only compared with known ids and codes, and unknown values give 404 or 422."
  it('does not treat a lookalike spelling of an address id as the real id', async () => {
    const app = createApp();
    await saveHomeForAlice(app);
    for (const lookalike of ['A-1', 'a-01', 'a-1.0', 'a-1%20', '1']) {
      expectError(await send(app, 'DELETE', `${PATH}/${lookalike}`, 'token-alice'), 404, 'not_found');
    }
    expect(await savedIds(app, 'token-alice')).toEqual(['a-1']);
  });

  // S3: "User text is never run as a query, path or code; it is only compared with known ids and codes, and unknown values give 404 or 422."
  it('does not take address fields smuggled in through a prototype key', async () => {
    const app = createApp();
    const smuggled = `{"__proto__":${JSON.stringify(HOME)}}`;
    expectError(await send(app, 'POST', PATH, 'token-alice', smuggled), 422, 'invalid_input');
    expect(await savedIds(app, 'token-alice')).toEqual([]);
  });

  // S6: "Bad or huge input gets a 4xx (400, 413 or 422), never a crash or 5xx."
  it('refuses a valid address padded past the body size limit and saves nothing', async () => {
    const app = createApp();
    const padded = JSON.stringify({ ...HOME, note: 'x'.repeat(10_000) });
    expectError(await send(app, 'POST', PATH, 'token-alice', padded), 413, 'payload_too_large');
    expect(await savedIds(app, 'token-alice')).toEqual([]);
  });
});
