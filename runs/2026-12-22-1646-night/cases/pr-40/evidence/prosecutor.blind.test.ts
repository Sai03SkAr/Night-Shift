import { describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.ts';

type App = ReturnType<typeof createApp>;

interface Reply<T> {
  status: number;
  body: T;
}

interface Review {
  customer: string;
  rating: number;
  text: string;
}

type ReviewReply = Reply<Partial<Review> & { error?: { code: string } }>;

interface ReviewList {
  reviews: Review[];
  averageRating: number | null;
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

function newShop(): App {
  return createApp({ now: () => new Date('2026-03-04T05:06:07.000Z') });
}

function reviewsPath(productId: string): string {
  return `/products/${productId}/reviews`;
}

async function addToCart(app: App, token: string, productId: string, quantity: number): Promise<void> {
  const added = await send(app, 'POST', '/cart/items', token, { productId, quantity });
  expect(added.status).toBe(200);
}

async function buy(app: App, token: string, productId: string, quantity = 1): Promise<string> {
  await addToCart(app, token, productId, quantity);
  const order = await send<{ id: string }>(app, 'POST', '/orders', token);
  expect(order.status).toBe(201);
  return order.body.id;
}

function review(app: App, token: string, productId: string, body: unknown): Promise<ReviewReply> {
  return send(app, 'POST', reviewsPath(productId), token, body);
}

function listReviews(app: App, productId: string): Promise<Reply<ReviewList>> {
  return send<ReviewList>(app, 'GET', reviewsPath(productId));
}

async function buyAndReview(app: App, token: string, productId: string, rating: number): Promise<void> {
  await buy(app, token, productId);
  const posted = await review(app, token, productId, { rating, text: 'Fine' });
  expect(posted.status).toBe(201);
}

function expectError(reply: ReviewReply, status: number, code: string): void {
  expect(reply.status).toBe(status);
  expect(reply.body.error?.code).toBe(code);
}

describe('product reviews from real buyers', () => {
  // "`POST /products/:id/reviews` with `{ "rating": 1-5, "text": "..." }` returns `201 { "customer", "rating", "text" }`."
  it('returns the new review to a buyer and leaves stock and cart alone', async () => {
    const app = newShop();
    await buy(app, 'token-alice', 'p-tea', 2);
    await addToCart(app, 'token-alice', 'p-pen', 3);

    const posted = await review(app, 'token-alice', 'p-tea', { rating: 4, text: 'Good strong tea' });
    expect(posted.status).toBe(201);
    // "customer" is the user id, as API.md defines it for orders.
    expect(posted.body).toEqual({ customer: 'alice', rating: 4, text: 'Good strong tea' });

    const tea = await send<{ stock: number }>(app, 'GET', '/products/p-tea');
    expect(tea.body.stock).toBe(38);
    const cart = await send<{ lines: { productId: string; quantity: number }[]; totalPaise: number }>(
      app,
      'GET',
      '/cart',
      'token-alice',
    );
    expect(cart.body.lines).toMatchObject([{ productId: 'p-pen', quantity: 3 }]);
    expect(cart.body.totalPaise).toBe(6000);
  });

  // "`rating` is an integer from 1 to 5."
  it('accepts the lowest rating of 1 and the highest rating of 5', async () => {
    const app = newShop();
    await buy(app, 'token-alice', 'p-tea');
    await buy(app, 'token-alice', 'p-rice');

    const lowest = await review(app, 'token-alice', 'p-tea', { rating: 1, text: 'Poor' });
    expect(lowest.status).toBe(201);
    expect(lowest.body.rating).toBe(1);
    const highest = await review(app, 'token-alice', 'p-rice', { rating: 5, text: 'Great' });
    expect(highest.status).toBe(201);
    expect(highest.body.rating).toBe(5);
  });

  // "`text` is trimmed and 1 to 500 characters."
  it('trims the text and accepts exactly 1 and exactly 500 characters', async () => {
    const app = newShop();
    await buy(app, 'token-alice', 'p-tea');
    await buy(app, 'token-alice', 'p-rice');

    const shortest = await review(app, 'token-alice', 'p-tea', { rating: 3, text: '   a   ' });
    expect(shortest.status).toBe(201);
    expect(shortest.body.text).toBe('a');
    const longest = 'b'.repeat(500);
    const padded = await review(app, 'token-alice', 'p-rice', { rating: 3, text: `  ${longest}  ` });
    expect(padded.status).toBe(201);
    expect(padded.body.text).toBe(longest);
  });

  // "Otherwise `422 invalid_input`."
  it('rejects a rating or text outside the rules and stores nothing', async () => {
    const app = newShop();
    await buy(app, 'token-alice', 'p-tea');
    const badBodies: unknown[] = [
      { rating: 0, text: 'ok' },
      { rating: 6, text: 'ok' },
      { rating: 4.5, text: 'ok' },
      { rating: '4', text: 'ok' },
      { rating: null, text: 'ok' },
      { text: 'ok' },
      { rating: 4, text: '' },
      { rating: 4, text: '    ' },
      { rating: 4, text: 'c'.repeat(501) },
      { rating: 4, text: 42 },
      { rating: 4 },
    ];

    for (const body of badBodies) {
      expectError(await review(app, 'token-alice', 'p-tea', body), 422, 'invalid_input');
    }
    const listed = await listReviews(app, 'p-tea');
    expect(listed.body.reviews).toEqual([]);
  });

  // "Only someone with a `placed` order containing that product may review it; otherwise `403 not_purchased`."
  it('refuses a review from anyone without a placed order for that product', async () => {
    const app = newShop();
    await buy(app, 'token-bob', 'p-tea');
    await buy(app, 'token-alice', 'p-rice');
    const refunded = await buy(app, 'token-alice', 'p-soap');
    const refund = await send(app, 'POST', `/orders/${refunded}/refund`, 'token-alice');
    expect(refund.status).toBe(200);
    const cancelled = await buy(app, 'token-alice', 'p-book');
    const cancel = await send(app, 'POST', `/orders/${cancelled}/cancel`, 'token-alice');
    expect(cancel.status).toBe(200);
    await addToCart(app, 'token-alice', 'p-lamp', 1);

    const body = { rating: 5, text: 'Never bought it' };
    for (const productId of ['p-tea', 'p-soap', 'p-book', 'p-lamp']) {
      expectError(await review(app, 'token-alice', productId, body), 403, 'not_purchased');
      const listed = await listReviews(app, productId);
      expect(listed.body.reviews).toEqual([]);
    }
    expectError(await review(app, 'token-admin', 'p-tea', body), 403, 'not_purchased');
  });

  // "One review per customer per product: a second gives `409 already_reviewed`."
  it('refuses a second review of a product but not other customers or other products', async () => {
    const app = newShop();
    await buy(app, 'token-alice', 'p-tea');
    await buy(app, 'token-alice', 'p-tea');
    const first = await review(app, 'token-alice', 'p-tea', { rating: 2, text: 'First thoughts' });
    expect(first.status).toBe(201);

    const second = await review(app, 'token-alice', 'p-tea', { rating: 5, text: 'Changed my mind' });
    expectError(second, 409, 'already_reviewed');
    const listed = await listReviews(app, 'p-tea');
    expect(listed.body.reviews).toEqual([{ customer: 'alice', rating: 2, text: 'First thoughts' }]);

    await buyAndReview(app, 'token-bob', 'p-tea', 3);
    await buyAndReview(app, 'token-alice', 'p-rice', 3);
  });

  // "`GET /products/:id/reviews` is public and returns `200 { "reviews": [...], "averageRating": x }`, oldest first."
  it('lists only the reviews of that product, oldest first, without a token', async () => {
    let minute = 0;
    const app = createApp({ now: () => new Date(Date.UTC(2026, 2, 4, 5, minute++)) });
    await buyAndReview(app, 'token-bob', 'p-tea', 2);
    await buyAndReview(app, 'token-alice', 'p-rice', 1);
    await buyAndReview(app, 'token-alice', 'p-tea', 5);

    const listed = await listReviews(app, 'p-tea');
    expect(listed.status).toBe(200);
    expect(listed.body).toEqual({
      reviews: [
        { customer: 'bob', rating: 2, text: 'Fine' },
        { customer: 'alice', rating: 5, text: 'Fine' },
      ],
      averageRating: 3.5,
    });
  });

  // "The average is rounded to one decimal place, and is `null` with no reviews."
  it('rounds the average rating to one decimal place, both down and up', async () => {
    const app = newShop();
    await buyAndReview(app, 'token-alice', 'p-tea', 5);
    await buyAndReview(app, 'token-bob', 'p-tea', 4);
    await buyAndReview(app, 'token-admin', 'p-tea', 4);
    await buyAndReview(app, 'token-alice', 'p-rice', 5);
    await buyAndReview(app, 'token-bob', 'p-rice', 5);
    await buyAndReview(app, 'token-admin', 'p-rice', 4);

    const tea = await listReviews(app, 'p-tea');
    expect(tea.body.averageRating).toBe(4.3);
    const rice = await listReviews(app, 'p-rice');
    expect(rice.body.averageRating).toBe(4.7);
  });

  // "The average is rounded to one decimal place, and is `null` with no reviews."
  it('gives a null average and an empty list for a product nobody has reviewed', async () => {
    const listed = await listReviews(newShop(), 'p-pen');
    expect(listed.status).toBe(200);
    expect(listed.body).toEqual({ reviews: [], averageRating: null });
  });

  // "An unknown product gives `404 not_found` on both."
  it('answers not found when posting to or reading an unknown product', async () => {
    const app = newShop();
    const posted = await review(app, 'token-alice', 'p-nothing', { rating: 4, text: 'ok' });
    expectError(posted, 404, 'not_found');
    const listed = await send<{ error: { code: string } }>(app, 'GET', reviewsPath('p-nothing'));
    expect(listed.status).toBe(404);
    expect(listed.body.error.code).toBe('not_found');
  });
});
