import { describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.ts';

type App = ReturnType<typeof createApp>;

interface JsonBody {
  lines?: { productId: string; quantity: number }[];
  error?: { code: string };
}

interface Reply {
  status: number;
  text: string;
  body: JsonBody;
}

const LINE = '/cart/items/p-pen';
const ALICE = { Authorization: 'Bearer token-alice' };
const BOB = { Authorization: 'Bearer token-bob' };

async function send(app: App, method: string, path: string, headers: Record<string, string>, raw?: string): Promise<Reply> {
  const response = await app.request(path, {
    method,
    headers: raw === undefined ? headers : { ...headers, 'Content-Type': 'application/json' },
    body: raw,
  });
  const text = await response.text();
  return { status: response.status, text, body: JSON.parse(text) as JsonBody };
}

async function appWithAliceLine(): Promise<App> {
  const app = createApp();
  const added = await send(app, 'POST', '/cart/items', ALICE, JSON.stringify({ productId: 'p-pen', quantity: 3 }));
  expect(added.status).toBe(200);
  return app;
}

function expectError(reply: Reply, status: number, code: string): void {
  expect(reply.status).toBe(status);
  expect(reply.body.error?.code).toBe(code);
}

async function expectAliceStillHasThree(app: App): Promise<void> {
  const cart = await send(app, 'GET', '/cart', ALICE);
  expect(cart.body.lines).toMatchObject([{ productId: 'p-pen', quantity: 3 }]);
}

describe('blind attacks on changing a cart line quantity', () => {
  // S1: "A customer can read or change only their own orders, cart and account; other customers' orders answer 404, never 403."
  it('ignores identity headers and cookies that name alice when bob changes a quantity', async () => {
    const app = await appWithAliceLine();
    const spoofed = {
      ...BOB,
      'X-User-Id': 'alice',
      'X-User': 'alice',
      'X-Forwarded-User': 'alice',
      Cookie: 'userId=alice; token=token-alice',
    };
    const reply = await send(app, 'PATCH', LINE, spoofed, '{"quantity":9}');
    expectError(reply, 404, 'not_found');
    await expectAliceStillHasThree(app);
  });

  // S1: "A customer can read or change only their own orders, cart and account; other customers' orders answer 404, never 403."
  it('does not accept the token of alice from a cookie, the query string or the body', async () => {
    const app = await appWithAliceLine();
    const path = `${LINE}?token=token-alice&access_token=token-alice`;
    const headers = { Cookie: 'token=token-alice', 'X-Auth-Token': 'token-alice' };
    const reply = await send(app, 'PATCH', path, headers, '{"quantity":0,"token":"token-alice"}');
    expectError(reply, 401, 'unauthenticated');
    await expectAliceStillHasThree(app);
  });

  // S1: "A customer can read or change only their own orders, cart and account; other customers' orders answer 404, never 403."
  it('checks who is calling before it looks at an oversized or broken quantity body', async () => {
    const app = await appWithAliceLine();
    const oversized = JSON.stringify({ quantity: 1, pad: 'x'.repeat(10_000) });
    for (const raw of [oversized, '{"quantity":']) {
      const reply = await send(app, 'PATCH', LINE, {}, raw);
      expectError(reply, 401, 'unauthenticated');
    }
    await expectAliceStillHasThree(app);
  });

  // S6: "Bad or huge input gets a 4xx (400, 413 or 422), never a crash or 5xx."
  it('validates the quantity that wins when the body repeats the quantity key', async () => {
    const app = await appWithAliceLine();
    for (const raw of ['{"quantity":2,"quantity":51}', '{"quantity":2,"quantity":-1}', '{"quantity":0,"quantity":"0"}']) {
      const reply = await send(app, 'PATCH', LINE, ALICE, raw);
      expectError(reply, 422, 'invalid_input');
    }
    await expectAliceStillHasThree(app);
  });

  // S5: "Errors never reveal secrets, tokens or stack traces; unexpected failures return a fixed `internal_error` body."
  it('does not echo tokens or stack traces when a quantity change is refused', async () => {
    const app = await appWithAliceLine();
    const badHeader = await send(app, 'PATCH', LINE, { Authorization: 'Bearer token-alice token-admin' }, '{"quantity":1}');
    expectError(badHeader, 401, 'unauthenticated');
    const badJson = await send(app, 'PATCH', LINE, ALICE, 'token-admin');
    expectError(badJson, 400, 'bad_json');
    for (const reply of [badHeader, badJson]) {
      expect(reply.text).not.toMatch(/token-(alice|admin)|\bat .+:\d+:\d+/);
    }
  });
});
