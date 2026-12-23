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

interface ReplyBody {
  addresses?: Address[];
  error?: { code: string };
}

interface Reply {
  status: number;
  body: ReplyBody;
}

interface Options {
  authorization?: string;
  raw?: string;
}

const ALICE = 'Bearer token-alice';
const BOB = 'Bearer token-bob';
const BOOK = '/account/addresses';
const HOME = { label: 'Home', line1: '12 MG Road', city: 'Pune', pincode: '411001' };

async function send(app: App, method: string, path: string, options: Options): Promise<Reply> {
  const headers: Record<string, string> = {};
  if (options.authorization !== undefined) headers['Authorization'] = options.authorization;
  if (options.raw !== undefined) headers['Content-Type'] = 'application/json';
  const response = await app.request(path, { method, headers, body: options.raw });
  const text = await response.text();
  const body = text === '' ? {} : (JSON.parse(text) as ReplyBody);
  return { status: response.status, body };
}

function add(app: App, authorization: string, fields: object = HOME): Promise<Reply> {
  return send(app, 'POST', BOOK, { authorization, raw: JSON.stringify(fields) });
}

async function savedIds(app: App, authorization: string): Promise<string[] | undefined> {
  const reply = await send(app, 'GET', BOOK, { authorization });
  expect(reply.status).toBe(200);
  return reply.body.addresses?.map((address) => address.id);
}

function expectError(reply: Reply, status: number, code: string): void {
  expect(reply.status).toBe(status);
  expect(reply.body.error?.code).toBe(code);
}

describe('address book attacks', () => {
  // S1: "A customer can read or change only their own orders, cart and account; other customers' orders answer 404, never 403."
  it('refuses lookalike and built-in-name credentials on every address route', async () => {
    const app = createApp();
    expect((await add(app, ALICE)).status).toBe(201);
    const forged = [
      'Bearer constructor',
      'Bearer __proto__',
      'Bearer toString',
      'Bearer token-alice-x',
      'Bearer TOKEN-ALICE',
      'Bearer  token-alice',
      'Bearer token-bob token-alice',
      'Basic token-alice',
      'token-alice',
    ];
    for (const authorization of forged) {
      expectError(await send(app, 'GET', BOOK, { authorization }), 401, 'unauthenticated');
      expectError(await add(app, authorization), 401, 'unauthenticated');
      expectError(await send(app, 'DELETE', `${BOOK}/a-1`, { authorization }), 401, 'unauthenticated');
    }
    expect(await savedIds(app, ALICE)).toEqual(['a-1']);
  });

  // S1: "A customer can read or change only their own orders, cart and account; other customers' orders answer 404, never 403."
  it('does not let Bob use up the address limit of Alice by naming her as owner', async () => {
    const app = createApp();
    const claim = { ...HOME, userId: 'alice', user: 'alice', owner: 'alice', customer: 'alice' };
    for (let count = 0; count < 5; count += 1) {
      expect((await add(app, BOB, claim)).status).toBe(201);
    }
    expectError(await add(app, BOB, claim), 409, 'address_limit');
    expect(await savedIds(app, ALICE)).toEqual([]);
    expect((await add(app, ALICE)).status).toBe(201);
    expect(await savedIds(app, ALICE)).toHaveLength(1);
  });

  // S6: "Bad or huge input gets a 4xx (400, 413 or 422), never a crash or 5xx."
  it('answers a body that is not a JSON object with a client error and saves nothing', async () => {
    const app = createApp();
    const notObjects = ['null', 'true', '42', '"Home"', '[]', JSON.stringify([HOME])];
    for (const raw of notObjects) {
      expectError(await send(app, 'POST', BOOK, { authorization: ALICE, raw }), 422, 'invalid_input');
    }
    expectError(await send(app, 'POST', BOOK, { authorization: ALICE, raw: '' }), 400, 'bad_json');
    expect(await savedIds(app, ALICE)).toEqual([]);
  });

  // S6: "Bad or huge input gets a 4xx (400, 413 or 422), never a crash or 5xx."
  it('rejects a pincode written with digits from another script', async () => {
    const app = createApp();
    const fullWidth = '\uFF14\uFF11\uFF11\uFF10\uFF10\uFF11';
    const arabicIndic = '\u0664\u0661\u0661\u0660\u0660\u0661';
    for (const pincode of [fullWidth, arabicIndic, '41100\uFF11']) {
      expectError(await add(app, ALICE, { ...HOME, pincode }), 422, 'invalid_input');
    }
    expect(await savedIds(app, ALICE)).toEqual([]);
  });

  // S3: "User text is never run as a query, path or code; it is only compared with known ids and codes, and unknown values give 404 or 422."
  it('treats a very long id that starts like a real one as unknown', async () => {
    const app = createApp();
    expect((await add(app, ALICE)).status).toBe(201);
    for (const id of ['a-1'.padEnd(4000, '0'), 'a-'.padEnd(4000, '9'), 'a-1,'.repeat(1000)]) {
      expectError(await send(app, 'DELETE', `${BOOK}/${id}`, { authorization: ALICE }), 404, 'not_found');
    }
    expect(await savedIds(app, ALICE)).toEqual(['a-1']);
  });
});
