import { describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.ts';

type App = ReturnType<typeof createApp>;

interface ReplyBody {
  error?: { code: string };
  reviews?: { customer: string; rating: number; text: string }[];
  averageRating?: number | null;
}

interface Reply {
  status: number;
  body: ReplyBody;
}

const REVIEWS = '/products/p-tea/reviews';
const ALICE = 'Bearer token-alice';
const BOB = 'Bearer token-bob';
const ADMIN = 'Bearer token-admin';
const ORIGINAL = { customer: 'alice', rating: 2, text: 'Weak brew' };

async function send(app: App, method: string, path: string, authorization?: string, raw?: string): Promise<Reply> {
  const headers: Record<string, string> = {};
  if (authorization !== undefined) headers['Authorization'] = authorization;
  if (raw !== undefined) headers['Content-Type'] = 'application/json';
  const response = await app.request(path, { method, headers, body: raw });
  return { status: response.status, body: JSON.parse(await response.text()) as ReplyBody };
}

async function buyTea(app: App, authorization: string): Promise<void> {
  const added = await send(app, 'POST', '/cart/items', authorization, JSON.stringify({ productId: 'p-tea', quantity: 1 }));
  expect(added.status).toBe(200);
  const order = await send(app, 'POST', '/orders', authorization);
  expect(order.status).toBe(201);
}

async function appWithAliceReview(extra: Record<string, unknown> = {}): Promise<App> {
  const app = createApp();
  await buyTea(app, ALICE);
  const body = JSON.stringify({ ...extra, rating: ORIGINAL.rating, text: ORIGINAL.text });
  const posted = await send(app, 'POST', REVIEWS, ALICE, body);
  expect(posted.status).toBe(201);
  return app;
}

function expectError(reply: Reply, status: number, code: string): void {
  expect(reply.status).toBe(status);
  expect(reply.body.error?.code).toBe(code);
}

async function expectOnlyOriginal(app: App, query = ''): Promise<void> {
  const listed = await send(app, 'GET', `${REVIEWS}${query}`);
  expect(listed.status).toBe(200);
  expect(listed.body).toEqual({ reviews: [ORIGINAL], averageRating: ORIGINAL.rating });
}

describe('blind attacks on product reviews', () => {
  // S1: "A customer can read or change only their own orders, cart and account; other customers' orders answer 404, never 403."
  it('does not let another caller overwrite or delete the review of alice with other methods', async () => {
    const app = await appWithAliceReview();
    const forged = JSON.stringify({ customer: 'alice', rating: 5, text: 'Changed' });
    for (const caller of [BOB, ADMIN]) {
      for (const method of ['PUT', 'PATCH', 'DELETE']) {
        for (const path of [REVIEWS, `${REVIEWS}/alice`]) {
          expectError(await send(app, method, path, caller, forged), 404, 'not_found');
        }
      }
    }
    await expectOnlyOriginal(app);
  });

  // S1: "A customer can read or change only their own orders, cart and account; other customers' orders answer 404, never 403."
  it('does not grant a second review by renaming the author or recasing the bearer scheme', async () => {
    const app = await appWithAliceReview();
    const second = JSON.stringify({ customer: 'bob', userId: 'bob', rating: 5, text: 'Again' });
    for (const authorization of ['bearer token-alice', 'BEARER token-alice']) {
      expectError(await send(app, 'POST', REVIEWS, authorization, second), 409, 'already_reviewed');
    }
    await expectOnlyOriginal(app);
  });

  // S2: "Prices, totals and discounts are never taken from the client; they are recomputed on the server from seeded product prices and coupons."
  it('computes the average rating itself whatever totals the client sends', async () => {
    const app = await appWithAliceReview({
      averageRating: 5,
      reviews: [{ customer: 'bob', rating: 5, text: 'Fake' }],
      orderId: 'o-99',
    });
    await expectOnlyOriginal(app, '?averageRating=5&rating=5');
  });

  // S6: "Bad or huge input gets a 4xx (400, 413 or 422), never a crash or 5xx."
  it('rejects overflowing or huge review values from repeat reviewers and non buyers', async () => {
    const app = await appWithAliceReview();
    const bodies = [
      '{"rating":1e999,"text":"ok"}',
      '{"rating":-1e999,"text":"ok"}',
      '{"rating":5.000001,"text":"ok"}',
      JSON.stringify({ rating: 5, text: 'x'.repeat(5000) }),
    ];
    for (const caller of [ALICE, BOB]) {
      for (const raw of bodies) {
        expectError(await send(app, 'POST', REVIEWS, caller, raw), 422, 'invalid_input');
      }
    }
    await expectOnlyOriginal(app);
  });

  // S6: "Bad or huge input gets a 4xx (400, 413 or 422), never a crash or 5xx."
  it('asks for a valid token before reading a broken review body', async () => {
    const app = await appWithAliceReview();
    const callers = [undefined, 'Bearer  token-alice', 'Basic token-alice', 'Bearer token-alice-x'];
    const bodies = ['{"rating":', '[]', JSON.stringify({ rating: 9, text: 'x'.repeat(3000) })];
    for (const caller of callers) {
      for (const raw of bodies) {
        expectError(await send(app, 'POST', REVIEWS, caller, raw), 401, 'unauthenticated');
      }
    }
    await expectOnlyOriginal(app);
  });

  // S3: "User text is never run as a query, path or code; it is only compared with known ids and codes, and unknown values give 404 or 422."
  it('answers very long product ids as unknown on both review routes', async () => {
    const app = createApp();
    await buyTea(app, ALICE);
    const review = JSON.stringify({ rating: 4, text: 'Fine' });
    for (const id of ['p-tea'.repeat(600), `p-tea${'%20'.repeat(1000)}`]) {
      const path = `/products/${id}/reviews`;
      expectError(await send(app, 'GET', path), 404, 'not_found');
      expectError(await send(app, 'POST', path, ALICE, review), 404, 'not_found');
    }
  });
});
