import { describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.ts';

type App = ReturnType<typeof createApp>;

interface Body {
  error?: { code: string };
  customer?: string;
  reviews?: { customer: string }[];
}

interface Reply {
  status: number;
  body: Body;
}

const ALICE = 'Bearer token-alice';
const BOB = 'Bearer token-bob';
const REVIEWS = '/products/p-tea/reviews';
const GOOD_REVIEW = JSON.stringify({ rating: 5, text: 'Lovely tea' });

async function send(app: App, method: string, path: string, authorization?: string, payload?: string): Promise<Reply> {
  const headers: Record<string, string> = {};
  if (authorization !== undefined) headers['Authorization'] = authorization;
  if (payload !== undefined) headers['Content-Type'] = 'application/json';
  const response = await app.request(path, { method, headers, body: payload });
  const text = await response.text();
  return { status: response.status, body: JSON.parse(text) as Body };
}

async function appWhereAliceBoughtTea(): Promise<App> {
  const app = createApp();
  const added = await send(app, 'POST', '/cart/items', ALICE, JSON.stringify({ productId: 'p-tea', quantity: 1 }));
  expect(added.status).toBe(200);
  const order = await send(app, 'POST', '/orders', ALICE);
  expect(order.status).toBe(201);
  return app;
}

function expectError(reply: Reply, status: number, code: string): void {
  expect(reply.status).toBe(status);
  expect(reply.body.error?.code).toBe(code);
}

async function expectNoReviews(app: App): Promise<void> {
  const listed = await send(app, 'GET', REVIEWS);
  expect(listed.status).toBe(200);
  expect(listed.body.reviews).toEqual([]);
}

describe('attacks on product reviews', () => {
  // S1: "A customer can read or change only their own orders, cart and account; other customers' orders answer 404, never 403."
  it('does not let bob review a product by pointing at the order alice placed', async () => {
    const app = await appWhereAliceBoughtTea();
    const payload = JSON.stringify({ rating: 1, text: 'Never bought it', customer: 'alice', orderId: 'o-1' });
    expectError(await send(app, 'POST', REVIEWS, BOB, payload), 403, 'not_purchased');
    await expectNoReviews(app);
  });

  // S1: "A customer can read or change only their own orders, cart and account; other customers' orders answer 404, never 403."
  it('records a review under the signed-in buyer even when the body names another customer', async () => {
    const app = await appWhereAliceBoughtTea();
    const payload = JSON.stringify({ rating: 1, text: 'Signed as bob', customer: 'bob', userId: 'bob' });
    const posted = await send(app, 'POST', REVIEWS, ALICE, payload);
    expect(posted.status).toBe(201);
    expect(posted.body.customer).toBe('alice');
    const listed = await send(app, 'GET', REVIEWS);
    expect(listed.body.reviews?.map((review) => review.customer)).toEqual(['alice']);
  });

  // S1: "A customer can read or change only their own orders, cart and account; other customers' orders answer 404, never 403."
  it('refuses a review sent with a missing or malformed token for a real buyer', async () => {
    const app = await appWhereAliceBoughtTea();
    const attempts = [undefined, 'token-alice', 'Bearer  token-alice', 'Bearer token-alice-x', 'Bearer __proto__'];
    for (const authorization of attempts) {
      expectError(await send(app, 'POST', REVIEWS, authorization, GOOD_REVIEW), 401, 'unauthenticated');
    }
    await expectNoReviews(app);
  });

  // S3: "User text is never run as a query, path or code; it is only compared with known ids and codes, and unknown values give 404 or 422."
  it('answers not found for review product ids shaped like paths, queries or object keys', async () => {
    const app = await appWhereAliceBoughtTea();
    const ids = ['__proto__', 'constructor', 'toString', '../p-tea', "p-tea' OR '1'='1", 'p-*', 'P-TEA'];
    for (const id of ids) {
      const path = '/products/' + encodeURIComponent(id) + '/reviews';
      expectError(await send(app, 'GET', path), 404, 'not_found');
      expectError(await send(app, 'POST', path, ALICE, GOOD_REVIEW), 404, 'not_found');
    }
  });

  // S6: "Bad or huge input gets a 4xx (400, 413 or 422), never a crash or 5xx."
  it('rejects review fields of the wrong type or out of range without saving them', async () => {
    const app = await appWhereAliceBoughtTea();
    const bodies: unknown[] = [
      null,
      [{ rating: 5, text: 'in a list' }],
      { rating: '5', text: 'fine' },
      { rating: 4.5, text: 'fine' },
      { rating: 0, text: 'fine' },
      { rating: 6, text: 'fine' },
      { rating: 5, text: { trim: 'fine' } },
      { rating: 5, text: ['fine'] },
      { rating: 5, text: '   ' },
      { rating: 5 },
    ];
    for (const body of bodies) {
      expectError(await send(app, 'POST', REVIEWS, ALICE, JSON.stringify(body)), 422, 'invalid_input');
    }
    await expectNoReviews(app);
  });

  // S6: "Bad or huge input gets a 4xx (400, 413 or 422), never a crash or 5xx."
  it('rejects oversized review text and broken JSON with a client error', async () => {
    const app = await appWhereAliceBoughtTea();
    for (const length of [501, 5000]) {
      const payload = JSON.stringify({ rating: 5, text: 'a'.repeat(length) });
      expectError(await send(app, 'POST', REVIEWS, ALICE, payload), 422, 'invalid_input');
    }
    expectError(await send(app, 'POST', REVIEWS, ALICE, '{"rating":5,'), 400, 'bad_json');
    await expectNoReviews(app);
  });
});
