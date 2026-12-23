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

const TEA_REVIEWS = '/products/p-tea/reviews';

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

async function buy(app: App, token: string, productId: string, quantity = 1): Promise<string> {
  const added = await send<unknown>(app, 'POST', '/cart/items', token, { productId, quantity });
  expect(added.status).toBe(200);
  const order = await send<{ id: string }>(app, 'POST', '/orders', token);
  expect(order.status).toBe(201);
  return order.body.id;
}

function review<T = ReviewBody>(app: App, token: string, path: string, rating: number, text: string): Promise<Reply<T>> {
  return send<T>(app, 'POST', path, token, { rating, text });
}

function list(app: App, path: string, token?: string): Promise<Reply<ReviewListBody>> {
  return send<ReviewListBody>(app, 'GET', path, token);
}

describe('product reviews, cross-examination', () => {
  // "Only someone with a `placed` order containing that product may review it; otherwise `403 not_purchased`."
  it('accepts a review from an admin who has a placed order for the product', async () => {
    const app = createApp();
    await buy(app, 'token-admin', 'p-tea');
    const reply = await review(app, 'token-admin', TEA_REVIEWS, 3, 'Decent');
    expect(reply.status).toBe(201);
    expect(reply.body).toEqual({ customer: 'admin', rating: 3, text: 'Decent' });
  });

  // "Only someone with a `placed` order containing that product may review it; otherwise `403 not_purchased`."
  it('accepts a review long after purchase when a late cancel attempt left the order placed', async () => {
    let current = new Date('2026-03-04T05:00:00.000Z');
    const app = createApp({ now: () => current });
    const orderId = await buy(app, 'token-alice', 'p-tea');
    current = new Date('2027-03-04T05:00:00.000Z');
    const cancel = await send<ErrorBody>(app, 'POST', `/orders/${orderId}/cancel`, 'token-alice');
    expect(cancel.status).toBe(409);
    const reply = await review(app, 'token-alice', TEA_REVIEWS, 4, 'Still good');
    expect(reply.status).toBe(201);
  });

  // "Only someone with a `placed` order containing that product may review it; otherwise `403 not_purchased`."
  it('accepts a review from the buyer of the last units and leaves the product sold out', async () => {
    const app = createApp();
    await buy(app, 'token-bob', 'p-lamp', 5);
    const reply = await review(app, 'token-bob', '/products/p-lamp/reviews', 5, 'Bright');
    expect(reply.status).toBe(201);
    const lamp = await send<{ stock: number }>(app, 'GET', '/products/p-lamp');
    expect(lamp.body.stock).toBe(0);
  });

  // "One review per customer per product: a second gives `409 already_reviewed`."
  it('does not count a rejected invalid attempt as the one review a customer may leave', async () => {
    const app = createApp();
    await buy(app, 'token-alice', 'p-tea');
    const invalid = await review<ErrorBody>(app, 'token-alice', TEA_REVIEWS, 6, 'Too high');
    expect(invalid.status).toBe(422);
    const first = await review(app, 'token-alice', TEA_REVIEWS, 5, 'Great');
    expect(first.status).toBe(201);
    const second = await review<ErrorBody>(app, 'token-alice', TEA_REVIEWS, 5, 'Great');
    expect(second.status).toBe(409);
    expect(second.body.error.code).toBe('already_reviewed');
  });

  // "One review per customer per product: a second gives `409 already_reviewed`."
  it('keeps the first review and its average when a different second review is refused', async () => {
    const app = createApp();
    await buy(app, 'token-alice', 'p-tea');
    await review(app, 'token-alice', TEA_REVIEWS, 2, 'First words');
    const second = await review<ErrorBody>(app, 'token-alice', TEA_REVIEWS, 5, 'Changed my mind');
    expect(second.status).toBe(409);
    const reply = await list(app, TEA_REVIEWS);
    expect(reply.body.reviews).toHaveLength(1);
    expect(reply.body.reviews[0]).toMatchObject({ rating: 2, text: 'First words' });
    expect(reply.body.averageRating).toBe(2);
  });

  // "The average is rounded to one decimal place, and is `null` with no reviews."
  it('keeps a half average as it is and then rounds four thirds down to 1.3', async () => {
    const app = createApp();
    await buy(app, 'token-alice', 'p-tea');
    await buy(app, 'token-bob', 'p-tea');
    await buy(app, 'token-admin', 'p-tea');
    await review(app, 'token-alice', TEA_REVIEWS, 1, 'Poor');
    await review(app, 'token-bob', TEA_REVIEWS, 2, 'Weak');
    const two = await list(app, TEA_REVIEWS);
    expect(two.body.averageRating).toBe(1.5);
    await review(app, 'token-admin', TEA_REVIEWS, 1, 'Stale');
    const three = await list(app, TEA_REVIEWS);
    expect(three.body.averageRating).toBe(1.3);
  });

  // "`GET /products/:id/reviews` is public and returns `200 { "reviews": [...], "averageRating": x }`, oldest first."
  it('shows the reviews to a caller who sends an unknown token', async () => {
    const app = createApp();
    await buy(app, 'token-bob', 'p-tea');
    await review(app, 'token-bob', TEA_REVIEWS, 4, 'Fresh');
    const reply = await list(app, TEA_REVIEWS, 'token-nobody');
    expect(reply.status).toBe(200);
    expect(reply.body.reviews).toHaveLength(1);
    expect(reply.body.averageRating).toBe(4);
  });

  // "`text` is trimmed and 1 to 500 characters."
  it('lists the trimmed text of a review sent with surrounding tabs and newlines', async () => {
    const app = createApp();
    await buy(app, 'token-alice', 'p-tea');
    await review(app, 'token-alice', TEA_REVIEWS, 5, '\n\t  Lovely  tea \t\n');
    const reply = await list(app, TEA_REVIEWS);
    expect(reply.body.reviews.map((entry) => entry.text)).toEqual(['Lovely  tea']);
  });
});
