import { describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.ts';

type App = ReturnType<typeof createApp>;

interface Reply<T> {
  status: number;
  body: T;
}

interface ReviewBody {
  customer: string;
  rating: number;
  text: string;
}

interface ReviewListBody {
  reviews: ReviewBody[];
  averageRating: number | null;
}

interface ErrorBody {
  error: { code: string };
}

async function send<T>(app: App, method: string, path: string, token?: string, body?: unknown): Promise<Reply<T>> {
  const headers: Record<string, string> = {};
  if (token !== undefined) headers['Authorization'] = `Bearer ${token}`;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const response = await app.request(path, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  return { status: response.status, body: JSON.parse(text) as T };
}

function fixedApp(): App {
  return createApp({ now: () => new Date('2026-03-04T05:06:07.000Z') });
}

async function addToCart(app: App, token: string, productId: string, quantity: number): Promise<void> {
  const added = await send(app, 'POST', '/cart/items', token, { productId, quantity });
  expect(added.status).toBe(200);
}

async function buy(app: App, token: string, ...productIds: string[]): Promise<void> {
  for (const productId of productIds) {
    await addToCart(app, token, productId, 1);
  }
  const order = await send(app, 'POST', '/orders', token);
  expect(order.status).toBe(201);
}

function review<T = ReviewBody>(app: App, token: string, productId: string, body: unknown): Promise<Reply<T>> {
  return send<T>(app, 'POST', `/products/${productId}/reviews`, token, body);
}

function listReviews(app: App, productId: string): Promise<Reply<ReviewListBody>> {
  return send<ReviewListBody>(app, 'GET', `/products/${productId}/reviews`);
}

async function expectReviewStatus(app: App, token: string, productId: string, rating: number): Promise<void> {
  const reply = await review(app, token, productId, { rating, text: 'Fine' });
  expect(reply.status).toBe(201);
}

async function expectRefused(app: App, token: string, productId: string, status: number, code: string): Promise<void> {
  const reply = await review<ErrorBody>(app, token, productId, { rating: 4, text: 'Good' });
  expect(reply.status).toBe(status);
  expect(reply.body.error.code).toBe(code);
}

describe('product reviews from real buyers', () => {
  // "`POST /products/:id/reviews` with `{ "rating": 1-5, "text": "..." }` returns `201 { "customer", "rating", "text" }`."
  it('returns the new review and leaves stock and the cart as they were', async () => {
    const app = fixedApp();
    await buy(app, 'token-alice', 'p-tea');
    await addToCart(app, 'token-alice', 'p-pen', 2);

    const created = await review(app, 'token-alice', 'p-tea', { rating: 4, text: 'Strong and fresh' });

    expect(created.status).toBe(201);
    expect(created.body).toEqual({ customer: 'alice', rating: 4, text: 'Strong and fresh' });
    const product = await send(app, 'GET', '/products/p-tea');
    expect(product.body).toEqual({ id: 'p-tea', name: 'Assam Tea', category: 'grocery', pricePaise: 25000, stock: 39 });
    const cart = await send(app, 'GET', '/cart', 'token-alice');
    expect(cart.body).toEqual({
      lines: [{ productId: 'p-pen', name: 'Gel Pen', quantity: 2, unitPaise: 2000, linePaise: 4000 }],
      subtotalPaise: 4000,
      discountPaise: 0,
      totalPaise: 4000,
      coupon: null,
    });
  });

  // "`rating` is an integer from 1 to 5."
  it('accepts the lowest rating of 1 and the highest rating of 5', async () => {
    const app = fixedApp();
    await buy(app, 'token-alice', 'p-tea', 'p-rice');

    const lowest = await review(app, 'token-alice', 'p-tea', { rating: 1, text: 'Poor' });
    const highest = await review(app, 'token-alice', 'p-rice', { rating: 5, text: 'Great' });

    expect(lowest.status).toBe(201);
    expect(lowest.body.rating).toBe(1);
    expect(highest.status).toBe(201);
    expect(highest.body.rating).toBe(5);
  });

  // "`text` is trimmed and 1 to 500 characters."
  it('trims the text and accepts 1 to 500 characters after trimming', async () => {
    const app = fixedApp();
    await buy(app, 'token-alice', 'p-tea', 'p-rice', 'p-soap');
    const longest = 'a'.repeat(500);

    const single = await review(app, 'token-alice', 'p-tea', { rating: 3, text: 'k' });
    const full = await review(app, 'token-alice', 'p-rice', { rating: 3, text: longest });
    const padded = await review(app, 'token-alice', 'p-soap', { rating: 3, text: `   ${longest}   ` });

    expect(single.status).toBe(201);
    expect(single.body.text).toBe('k');
    expect(full.status).toBe(201);
    expect(full.body.text).toBe(longest);
    expect(padded.status).toBe(201);
    expect(padded.body.text).toBe(longest);
  });

  // "Otherwise `422 invalid_input`."
  it('refuses a rating or text outside the rules and saves nothing', async () => {
    const app = fixedApp();
    await buy(app, 'token-alice', 'p-tea');
    const badBodies: unknown[] = [
      { rating: 0, text: 'Good' },
      { rating: 6, text: 'Good' },
      { rating: 4.5, text: 'Good' },
      { rating: '4', text: 'Good' },
      { rating: null, text: 'Good' },
      { text: 'Good' },
      { rating: 4, text: '' },
      { rating: 4, text: '    ' },
      { rating: 4, text: 'a'.repeat(501) },
      { rating: 4, text: 42 },
      { rating: 4 },
    ];

    for (const body of badBodies) {
      const reply = await review<ErrorBody>(app, 'token-alice', 'p-tea', body);
      expect(reply.status, JSON.stringify(body)).toBe(422);
      expect(reply.body.error.code, JSON.stringify(body)).toBe('invalid_input');
    }

    const listed = await listReviews(app, 'p-tea');
    expect(listed.body.reviews).toEqual([]);
  });

  // "Only someone with a `placed` order containing that product may review it; otherwise `403 not_purchased`."
  it('refuses a customer who has not ordered that product themselves', async () => {
    const app = fixedApp();
    await buy(app, 'token-bob', 'p-tea');
    await buy(app, 'token-alice', 'p-rice');
    await addToCart(app, 'token-alice', 'p-tea', 1);

    await expectRefused(app, 'token-alice', 'p-tea', 403, 'not_purchased');

    const listed = await listReviews(app, 'p-tea');
    expect(listed.body.reviews).toEqual([]);
  });

  // "Only someone with a `placed` order containing that product may review it; otherwise `403 not_purchased`."
  it('refuses a customer whose only order for the product was cancelled or refunded', async () => {
    const app = fixedApp();
    await buy(app, 'token-alice', 'p-tea');
    await buy(app, 'token-bob', 'p-tea');
    const cancelled = await send(app, 'POST', '/orders/o-1/cancel', 'token-alice');
    expect(cancelled.status).toBe(200);
    const refunded = await send(app, 'POST', '/orders/o-2/refund', 'token-bob');
    expect(refunded.status).toBe(200);

    await expectRefused(app, 'token-alice', 'p-tea', 403, 'not_purchased');
    await expectRefused(app, 'token-bob', 'p-tea', 403, 'not_purchased');
  });

  // "One review per customer per product: a second gives `409 already_reviewed`."
  it('allows one review for each customer and product and refuses a second one', async () => {
    const app = fixedApp();
    await buy(app, 'token-alice', 'p-tea', 'p-rice');
    await buy(app, 'token-bob', 'p-tea');
    await expectReviewStatus(app, 'token-alice', 'p-tea', 2);
    await buy(app, 'token-alice', 'p-tea');

    await expectRefused(app, 'token-alice', 'p-tea', 409, 'already_reviewed');

    const unchanged = await listReviews(app, 'p-tea');
    expect(unchanged.body.reviews.map((entry) => entry.rating)).toEqual([2]);
    await expectReviewStatus(app, 'token-bob', 'p-tea', 4);
    await expectReviewStatus(app, 'token-alice', 'p-rice', 5);
  });

  // "`GET /products/:id/reviews` is public and returns `200 { "reviews": [...], "averageRating": x }`, oldest first."
  it('lists the reviews of one product oldest first without a token', async () => {
    const app = fixedApp();
    await buy(app, 'token-bob', 'p-tea');
    await buy(app, 'token-admin', 'p-tea');
    await buy(app, 'token-alice', 'p-tea', 'p-rice');
    await expectReviewStatus(app, 'token-bob', 'p-tea', 5);
    await expectReviewStatus(app, 'token-alice', 'p-rice', 1);
    await expectReviewStatus(app, 'token-admin', 'p-tea', 4);
    await expectReviewStatus(app, 'token-alice', 'p-tea', 5);

    const listed = await listReviews(app, 'p-tea');

    expect(listed.status).toBe(200);
    expect(listed.body.reviews.map((entry) => entry.customer)).toEqual(['bob', 'admin', 'alice']);
    expect(listed.body.reviews.map((entry) => entry.rating)).toEqual([5, 4, 5]);
  });

  // "The average is rounded to one decimal place, and is `null` with no reviews."
  it('rounds the average rating to one decimal and gives null when there are no reviews', async () => {
    const app = fixedApp();
    for (const token of ['token-alice', 'token-bob', 'token-admin']) {
      await buy(app, token, 'p-tea', 'p-rice');
    }
    await expectReviewStatus(app, 'token-alice', 'p-tea', 5);
    await expectReviewStatus(app, 'token-bob', 'p-tea', 4);
    await expectReviewStatus(app, 'token-admin', 'p-tea', 4);
    await expectReviewStatus(app, 'token-alice', 'p-rice', 5);
    await expectReviewStatus(app, 'token-bob', 'p-rice', 5);
    await expectReviewStatus(app, 'token-admin', 'p-rice', 4);

    const roundedDown = await listReviews(app, 'p-tea');
    const roundedUp = await listReviews(app, 'p-rice');
    const unreviewed = await listReviews(app, 'p-soap');

    expect(roundedDown.body.averageRating).toBe(4.3);
    expect(roundedUp.body.averageRating).toBe(4.7);
    expect(unreviewed.status).toBe(200);
    expect(unreviewed.body).toEqual({ reviews: [], averageRating: null });
  });

  // "An unknown product gives `404 not_found` on both."
  it('answers not found when reading or writing reviews of an unknown product', async () => {
    const app = fixedApp();
    await buy(app, 'token-alice', 'p-tea');

    await expectRefused(app, 'token-alice', 'p-nope', 404, 'not_found');
    const listed = await send<ErrorBody>(app, 'GET', '/products/p-nope/reviews');

    expect(listed.status).toBe(404);
    expect(listed.body.error.code).toBe('not_found');
  });
});
