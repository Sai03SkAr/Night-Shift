import { describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.ts';

type App = ReturnType<typeof createApp>;

interface Body {
  error?: { code: string };
  reviews?: unknown[];
  averageRating?: number | null;
}

interface Reply {
  status: number;
  body: Body;
}

const REVIEWS = '/products/p-pen/reviews';
const VALID = { rating: 5, text: 'Writes well' };

async function sendRaw(app: App, method: string, path: string, token?: string, raw?: string): Promise<Reply> {
  const headers: Record<string, string> = {};
  if (token !== undefined) headers['Authorization'] = `Bearer ${token}`;
  if (raw !== undefined) headers['Content-Type'] = 'application/json';
  const response = await app.request(path, { method, headers, body: raw });
  return { status: response.status, body: (await response.json()) as Body };
}

function send(app: App, method: string, path: string, token?: string, body?: unknown): Promise<Reply> {
  return sendRaw(app, method, path, token, body === undefined ? undefined : JSON.stringify(body));
}

async function appWithAlicePurchase(): Promise<App> {
  const app = createApp();
  const added = await send(app, 'POST', '/cart/items', 'token-alice', { productId: 'p-pen', quantity: 1 });
  expect(added.status).toBe(200);
  const order = await send(app, 'POST', '/orders', 'token-alice');
  expect(order.status).toBe(201);
  return app;
}

function expectError(reply: Reply, status: number, code: string): void {
  expect(reply.status).toBe(status);
  expect(reply.body.error?.code).toBe(code);
}

async function expectNoReviews(app: App): Promise<void> {
  const list = await send(app, 'GET', REVIEWS);
  expect(list.status).toBe(200);
  expect(list.body.reviews).toEqual([]);
  expect(list.body.averageRating).toBeNull();
}

describe('blind attacks on product reviews', () => {
  // S1: "A customer can read or change only their own orders, cart and account"
  it('does not let bob review with a purchase that belongs to alice by naming her in the body', async () => {
    const app = await appWithAlicePurchase();
    const spoofed = { ...VALID, customer: 'alice', customerId: 'alice', userId: 'alice' };
    expectError(await send(app, 'POST', REVIEWS, 'token-bob', spoofed), 403, 'not_purchased');
    await expectNoReviews(app);
  });

  // S1: "A customer can read or change only their own orders, cart and account"
  it('does not let a caller without a valid token post a review for a buyer', async () => {
    const app = await appWithAlicePurchase();
    const body = { ...VALID, customer: 'alice' };
    for (const token of [undefined, 'alice', 'token-mallory', 'token-alice extra']) {
      expectError(await send(app, 'POST', REVIEWS, token, body), 401, 'unauthenticated');
    }
    await expectNoReviews(app);
  });

  // S3: "User text is never run as a query, path or code; it is only compared with known ids and codes, and unknown values give 404 or 422."
  it('treats product ids that look like object keys or paths as unknown on both review routes', async () => {
    const app = await appWithAlicePurchase();
    for (const id of ['__proto__', 'constructor', 'toString', '..%2Fp-pen', 'p-pen%27%20OR%20%271%27%3D%271']) {
      const path = `/products/${id}/reviews`;
      expectError(await send(app, 'GET', path), 404, 'not_found');
      expectError(await send(app, 'POST', path, 'token-alice', VALID), 404, 'not_found');
    }
  });

  // S6: "Bad or huge input gets a 4xx (400, 413 or 422), never a crash or 5xx."
  it('refuses wrong typed, out of range and oversized review fields without storing them', async () => {
    const app = await appWithAlicePurchase();
    const bad: unknown[] = [
      { ...VALID, rating: '5' },
      { ...VALID, rating: 0 },
      { ...VALID, rating: 6 },
      { ...VALID, rating: 4.5 },
      { ...VALID, rating: null },
      { ...VALID, text: '   ' },
      { ...VALID, text: 'x'.repeat(501) },
      { ...VALID, text: 'x'.repeat(5000) },
      { ...VALID, text: ['Writes well'] },
      { ...VALID, text: { length: 5 } },
      { text: VALID.text },
      { rating: VALID.rating },
    ];
    for (const body of bad) {
      expectError(await send(app, 'POST', REVIEWS, 'token-alice', body), 422, 'invalid_input');
    }
    await expectNoReviews(app);
  });

  // S6: "Bad or huge input gets a 4xx (400, 413 or 422), never a crash or 5xx."
  it('answers broken or non object review bodies with a client error', async () => {
    const app = await appWithAlicePurchase();
    expectError(await sendRaw(app, 'POST', REVIEWS, 'token-alice', '{"rating": 5,'), 400, 'bad_json');
    for (const raw of ['null', '[]', '5', '"review"']) {
      expectError(await sendRaw(app, 'POST', REVIEWS, 'token-alice', raw), 422, 'invalid_input');
    }
    await expectNoReviews(app);
  });
});
