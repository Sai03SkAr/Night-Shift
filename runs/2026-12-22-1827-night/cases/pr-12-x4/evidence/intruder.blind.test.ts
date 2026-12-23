import { describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.ts';

type App = ReturnType<typeof createApp>;

interface AccountBody {
  id: string;
  role: string;
  name: string;
  email: string;
}

interface ErrorBody {
  error: { code: string };
}

interface Reply {
  status: number;
  text: string;
}

async function rename(app: App, headers: Record<string, string>, body: string): Promise<Reply> {
  const response = await app.request('/account', {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json', ...headers },
    body,
  });
  return { status: response.status, text: await response.text() };
}

function bearer(token: string): Record<string, string> {
  return { Authorization: `Bearer ${token}` };
}

function errorCode(reply: Reply): string {
  return (JSON.parse(reply.text) as ErrorBody).error.code;
}

async function readAccount(app: App, token: string): Promise<AccountBody> {
  const response = await app.request('/account', { headers: bearer(token) });
  return (await response.json()) as AccountBody;
}

function bodyOfLength(length: number): string {
  const frame = JSON.stringify({ name: 'Mallory', pad: '' });
  return JSON.stringify({ name: 'Mallory', pad: 'x'.repeat(length - frame.length) });
}

async function expectTooLarge(headers: Record<string, string>): Promise<void> {
  const app = createApp();
  const reply = await rename(app, { ...bearer('token-alice'), ...headers }, bodyOfLength(10_001));
  expect(reply.status).toBe(413);
  expect(errorCode(reply)).toBe('payload_too_large');
  expect((await readAccount(app, 'token-alice')).name).toBe('Alice');
}

describe('attacks on the display name change', () => {
  // S6: "Bad or huge input gets a 4xx (400, 413 or 422), never a crash or 5xx."
  it('refuses a rename body that is one character over the size limit', async () => {
    await expectTooLarge({});
  });

  // S6: "Bad or huge input gets a 4xx (400, 413 or 422), never a crash or 5xx."
  it('is not fooled by a content length header that understates an oversized rename', async () => {
    await expectTooLarge({ 'Content-Length': '20' });
  });

  // S1: "A customer can read or change only their own orders, cart and account"
  it('ignores headers that claim the rename is being made for another customer', async () => {
    const app = createApp();
    const spoofed = {
      ...bearer('token-alice'),
      'X-User-Id': 'bob',
      'X-Forwarded-User': 'bob',
      Cookie: 'userId=bob; token=token-bob',
    };
    const reply = await rename(app, spoofed, JSON.stringify({ name: 'Mallory' }));
    expect(reply.status).toBe(200);
    expect((JSON.parse(reply.text) as AccountBody).id).toBe('alice');
    expect((await readAccount(app, 'token-bob')).name).toBe('Bob');
  });

  // S1: "A customer can read or change only their own orders, cart and account"
  it('refuses a rename whose authorization header smuggles a second token or extra spacing', async () => {
    const app = createApp();
    const headers = [
      'Bearer token-alice token-bob',
      'Bearer token-alice, Bearer token-bob',
      'Bearer  token-bob',
      'Bearer TOKEN-BOB',
    ];
    for (const value of headers) {
      const reply = await rename(app, { Authorization: value }, JSON.stringify({ name: 'Mallory' }));
      expect(reply.status).toBe(401);
      expect(errorCode(reply)).toBe('unauthenticated');
    }
    expect((await readAccount(app, 'token-alice')).name).toBe('Alice');
    expect((await readAccount(app, 'token-bob')).name).toBe('Bob');
  });

  // S3: "User text is never run as a query, path or code"
  it('keeps a name made of template and replacement syntax as plain text', async () => {
    const app = createApp();
    const name = "{{7*7}} $& $' $1 %s %00";
    const reply = await rename(app, bearer('token-alice'), JSON.stringify({ name }));
    expect(reply.status).toBe(200);
    expect((JSON.parse(reply.text) as AccountBody).name).toBe(name);
    expect((await readAccount(app, 'token-alice')).name).toBe(name);
  });
});
