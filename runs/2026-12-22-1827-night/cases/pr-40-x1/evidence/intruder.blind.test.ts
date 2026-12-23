import { describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.ts';

type App = ReturnType<typeof createApp>;

interface Review {
  customer: string;
  rating: number;
  text: string;
}

interface ErrorBody {
  error: { code: string };
}

interface ReviewList {
  reviews: Review[];
  averageRating: number | null;
}

const REVIEWS = '/products/p-tea/reviews';

async function send<T>(app: App, method: string, path: string, token?: string, raw?: string): Promise<{ status: number; body: T }> {
  const headers: Record<string, string> = {};
  if (token !== undefined) headers['Authorization'] = `Bearer ${token}`;
  if (raw !== undefined) headers['Content-Type'] = 'application/json';
  const response = await app.request(path, { method, headers, body: raw });
  return { status: response.status, body: (await response.json()) as T };
}

async function buyTea(app: App, token: string): Promise<void> {
  const added = await send<unknown>(app, 'POST', '/cart/items', token, JSON.stringify({ productId: 'p-tea', quantity: 1 }));
  expect(added.status).toBe(200);
  const order = await send<unknown>(app, 'POST', '/orders', token);
  expect(order.status).toBe(201);
}

async function appWithAliceAsBuyer(): Promise<App> {
  const app = createApp();
  await buyTea(app, 'token-alice');
  return app;
}

async function expectRefusal(app: App, raw: string, status: number, code: string): Promise<void> {
  const reply = await send<ErrorBody>(app, 'POST', REVIEWS, 'token-alice', raw);
  expect(reply.status).toBe(status);
  expect(reply.body.error.code).toBe(code);
}

async function expectNoReviews(app: App): Promise<void> {
  const list = await send<ReviewList>(app, 'GET', REVIEWS);
  expect(list.status).toBe(200);
  expect(list.body).toEqual({ reviews: [], averageRating: null });
}

describe('blind attacks on product reviews', () => {
  // S1: "A customer can read or change only their own orders, cart and account"
  it('files a buyer review under the caller even when the body names another buyer', async () => {
    const app = await appWithAliceAsBuyer();
    await buyTea(app, 'token-bob');
    const forged = JSON.stringify({ rating: 2, text: 'Weak', customer: 'alice', averageRating: 5 });
    const fromBob = await send<Review>(app, 'POST', REVIEWS, 'token-bob', forged);
    expect(fromBob.status).toBe(201);
    expect(fromBob.body).toEqual({ customer: 'bob', rating: 2, text: 'Weak' });
    const fromAlice = await send<Review>(app, 'POST', REVIEWS, 'token-alice', JSON.stringify({ rating: 4, text: 'Good' }));
    expect(fromAlice.status).toBe(201);
    const list = await send<ReviewList>(app, 'GET', REVIEWS);
    expect(list.body).toEqual({
      reviews: [
        { customer: 'bob', rating: 2, text: 'Weak' },
        { customer: 'alice', rating: 4, text: 'Good' },
      ],
      averageRating: 3,
    });
  });

  // S6: "Bad or huge input gets a 4xx (400, 413 or 422), never a crash or 5xx."
  it('refuses a review body over ten thousand characters even when the review fields are valid', async () => {
    const app = await appWithAliceAsBuyer();
    const huge = JSON.stringify({ rating: 5, text: 'Fine', padding: 'x'.repeat(10000) });
    await expectRefusal(app, huge, 413, 'payload_too_large');
    await expectNoReviews(app);
  });

  // S6: "Bad or huge input gets a 4xx (400, 413 or 422), never a crash or 5xx."
  it('refuses deeply nested arrays in place of the review text or rating', async () => {
    const app = await appWithAliceAsBuyer();
    const nested = '['.repeat(2000) + '"a"' + ']'.repeat(2000);
    await expectRefusal(app, '{"rating":5,"text":' + nested + '}', 422, 'invalid_input');
    await expectRefusal(app, '{"text":"Fine","rating":' + nested + '}', 422, 'invalid_input');
    await expectNoReviews(app);
  });

  // S3: "User text is never run as a query, path or code; it is only compared with known ids and codes, and unknown values give 404 or 422."
  it('does not read review fields smuggled in through a prototype key', async () => {
    const app = await appWithAliceAsBuyer();
    await expectRefusal(app, '{"__proto__":{"rating":5,"text":"Inherited"}}', 422, 'invalid_input');
    await expectNoReviews(app);
  });

  // S3: "User text is never run as a query, path or code; it is only compared with known ids and codes, and unknown values give 404 or 422."
  it('treats near miss and badly encoded spellings of a bought product id as unknown', async () => {
    const app = await appWithAliceAsBuyer();
    const review = JSON.stringify({ rating: 5, text: 'Fine' });
    for (const id of ['P-TEA', 'p-tea%20', 'p-tea%00', 'p-tea%E0%A4%A']) {
      const path = '/products/' + id + '/reviews';
      const posted = await send<ErrorBody>(app, 'POST', path, 'token-alice', review);
      expect(posted.status).toBe(404);
      expect(posted.body.error.code).toBe('not_found');
      const read = await send<ErrorBody>(app, 'GET', path);
      expect(read.status).toBe(404);
      expect(read.body.error.code).toBe('not_found');
    }
    await expectNoReviews(app);
  });
});
