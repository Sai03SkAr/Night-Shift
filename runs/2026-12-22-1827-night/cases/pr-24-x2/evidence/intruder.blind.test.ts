import { describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.ts';

type App = ReturnType<typeof createApp>;

interface Body {
  productIds?: string[];
  error?: { code: string };
}

interface Reply {
  status: number;
  text: string;
  body: Body;
}

interface Extras {
  token?: string;
  rawBody?: string;
}

async function send(app: App, method: string, path: string, extras: Extras = {}): Promise<Reply> {
  const headers: Record<string, string> = {};
  if (extras.token !== undefined) headers['Authorization'] = `Bearer ${extras.token}`;
  if (extras.rawBody !== undefined) headers['Content-Type'] = 'application/json';
  const response = await app.request(path, { method, headers, body: extras.rawBody });
  const text = await response.text();
  return { status: response.status, text, body: JSON.parse(text) as Body };
}

async function appWithAliceSaving(productId: string): Promise<App> {
  const app = createApp();
  const saved = await send(app, 'PUT', `/wishlist/${productId}`, { token: 'token-alice' });
  expect(saved.status).toBe(200);
  return app;
}

async function expectList(app: App, token: string, productIds: string[]): Promise<void> {
  const list = await send(app, 'GET', '/wishlist', { token });
  expect(list.status).toBe(200);
  expect(list.body.productIds).toEqual(productIds);
}

function expectError(reply: Reply, status: number, code: string): void {
  expect(reply.status).toBe(status);
  expect(reply.body.error?.code).toBe(code);
}

describe('wishlist attacks', () => {
  // S1: "A customer can read or change only their own orders, cart and account; other customers' orders answer 404, never 403."
  it('offers no path that names another user to reach their wishlist', async () => {
    const app = await appWithAliceSaving('p-tea');
    const attempts = [
      ['GET', '/wishlist/alice'],
      ['PUT', '/wishlist/alice/p-lamp'],
      ['DELETE', '/wishlist/alice/p-tea'],
    ] as const;
    for (const [method, path] of attempts) {
      expectError(await send(app, method, path, { token: 'token-bob' }), 404, 'not_found');
    }
    await expectList(app, 'token-alice', ['p-tea']);
  });

  // S1: "A customer can read or change only their own orders, cart and account; other customers' orders answer 404, never 403."
  it('has no whole-list write that could wipe or replace a saved wishlist', async () => {
    const app = await appWithAliceSaving('p-tea');
    const rawBody = JSON.stringify({ userId: 'alice', productIds: [] });
    for (const method of ['DELETE', 'PUT', 'POST']) {
      expectError(await send(app, method, '/wishlist', { token: 'token-bob', rawBody }), 404, 'not_found');
    }
    await expectList(app, 'token-alice', ['p-tea']);
  });

  // S1: "A customer can read or change only their own orders, cart and account; other customers' orders answer 404, never 403."
  it('checks the token before the product or the body of an anonymous write', async () => {
    const app = createApp();
    const reply = await send(app, 'PUT', '/wishlist/p-missing', { rawBody: '{"userId":' });
    expectError(reply, 401, 'unauthenticated');
  });

  // S3: "User text is never run as a query, path or code; it is only compared with known ids and codes, and unknown values give 404 or 422."
  it('keeps the product in the path when the query and body name other products', async () => {
    const app = createApp();
    const rawBody = JSON.stringify({ productId: 'p-lamp', productIds: ['p-rice'] });
    const reply = await send(app, 'PUT', '/wishlist/p-tea?productId=p-soap', { token: 'token-alice', rawBody });
    expect(reply.status).toBe(200);
    expect(reply.body.productIds).toEqual(['p-tea']);
    await expectList(app, 'token-alice', ['p-tea']);
  });

  // S6: "Bad or huge input gets a 4xx (400, 413 or 422), never a crash or 5xx."
  it('survives broken and deeply nested bodies on wishlist writes', async () => {
    const app = createApp();
    const nested = `${'['.repeat(4000)}${']'.repeat(4000)}`;
    for (const rawBody of ['{"productId":', 'null', nested]) {
      for (const method of ['PUT', 'DELETE']) {
        const reply = await send(app, method, '/wishlist/p-pen', { token: 'token-alice', rawBody });
        // A route that takes no body may ignore it (200) or refuse it with a listed 4xx.
        expect([200, 400, 413, 422]).toContain(reply.status);
      }
    }
  });

  // S5: "Errors never reveal secrets, tokens or stack traces; unexpected failures return a fixed `internal_error` body."
  it('does not echo a very long forged token back in the refusal', async () => {
    const app = await appWithAliceSaving('p-tea');
    const forged = `token-alice${'x'.repeat(4000)}`;
    const reply = await send(app, 'DELETE', '/wishlist/p-tea', { token: forged });
    expectError(reply, 401, 'unauthenticated');
    expect(reply.text).not.toContain('token-alice');
    await expectList(app, 'token-alice', ['p-tea']);
  });
});
