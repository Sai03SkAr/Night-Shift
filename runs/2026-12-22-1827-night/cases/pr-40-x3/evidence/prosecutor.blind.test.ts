import { describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.ts';

type App = ReturnType<typeof createApp>;

interface Reply<T> {
  status: number;
  body: T;
}

interface ReviewList {
  reviews: { customer: string; rating: number; text: string }[];
  averageRating: number | null;
}

interface ErrorBody {
  error: { code: string };
}

interface OrderBody {
  id: string;
  status: string;
  totalPaise: number;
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

function newApp(): App {
  return createApp({ now: () => new Date('2026-03-04T05:06:07.000Z') });
}

async function buy(app: App, token: string, productId: string, quantity = 1): Promise<string> {
  await send(app, 'POST', '/cart/items', token, { productId, quantity });
  const order = await send<OrderBody>(app, 'POST', '/orders', token);
  expect(order.status).toBe(201);
  return order.body.id;
}

async function close(app: App, token: string, orderId: string, action: 'cancel' | 'refund'): Promise<void> {
  const closed = await send<OrderBody>(app, 'POST', `/orders/${orderId}/${action}`, token);
  expect(closed.status).toBe(200);
}

function review<T = ErrorBody>(app: App, productId: string, token: string, rating: number): Promise<Reply<T>> {
  return send<T>(app, 'POST', `/products/${productId}/reviews`, token, { rating, text: `rated ${rating}` });
}

function listReviews(app: App, productId: string): Promise<Reply<ReviewList>> {
  return send<ReviewList>(app, 'GET', `/products/${productId}/reviews`);
}

async function stockOf(app: App, productId: string): Promise<number> {
  const product = await send<{ stock: number }>(app, 'GET', `/products/${productId}`);
  return product.body.stock;
}

describe('product reviews, blind cross-examination', () => {
  // "Only someone with a `placed` order containing that product may review it; otherwise `403 not_purchased`."
  it('accepts a review once a new order is placed after earlier ones were cancelled and refunded', async () => {
    const app = newApp();
    await close(app, 'token-alice', await buy(app, 'token-alice', 'p-book'), 'cancel');
    await close(app, 'token-alice', await buy(app, 'token-alice', 'p-book'), 'refund');
    const refused = await review(app, 'p-book', 'token-alice', 4);
    expect(refused.status).toBe(403);
    expect(refused.body.error.code).toBe('not_purchased');
    await buy(app, 'token-alice', 'p-book');
    const accepted = await review(app, 'p-book', 'token-alice', 4);
    expect(accepted.status).toBe(201);
  });

  // "Only someone with a `placed` order containing that product may review it; otherwise `403 not_purchased`."
  it('refuses a buyer whose order was refunded by the admin while another buyer can still review', async () => {
    const app = newApp();
    const aliceOrder = await buy(app, 'token-alice', 'p-rice');
    await buy(app, 'token-bob', 'p-rice');
    await close(app, 'token-admin', aliceOrder, 'refund');
    const alice = await review(app, 'p-rice', 'token-alice', 1);
    expect(alice.status).toBe(403);
    expect(alice.body.error.code).toBe('not_purchased');
    const admin = await review(app, 'p-rice', 'token-admin', 1);
    expect(admin.status).toBe(403);
    expect(admin.body.error.code).toBe('not_purchased');
    const bob = await review(app, 'p-rice', 'token-bob', 5);
    expect(bob.status).toBe(201);
    const list = await listReviews(app, 'p-rice');
    expect(list.body.reviews.map((entry) => entry.customer)).toEqual(['bob']);
    expect(list.body.averageRating).toBe(5);
  });

  // "One review per customer per product: a second gives `409 already_reviewed`."
  it('does not grant a fresh review after the reviewed order is refunded and the product bought again', async () => {
    const app = newApp();
    const firstOrder = await buy(app, 'token-bob', 'p-soap', 3);
    const first = await review(app, 'p-soap', 'token-bob', 2);
    expect(first.status).toBe(201);
    await close(app, 'token-bob', firstOrder, 'refund');
    await buy(app, 'token-bob', 'p-soap', 2);
    const second = await review(app, 'p-soap', 'token-bob', 5);
    expect(second.status).toBe(409);
    expect(second.body.error.code).toBe('already_reviewed');
  });

  // "`POST /products/:id/reviews` with `{ "rating": 1-5, "text": "..." }` returns `201 { "customer", "rating", "text" }`."
  it('leaves the reviewed order as it was and still cancellable with its stock returned', async () => {
    const app = newApp();
    const orderId = await buy(app, 'token-alice', 'p-lamp', 2);
    const before = await send<OrderBody>(app, 'GET', `/orders/${orderId}`, 'token-alice');
    const posted = await review(app, 'p-lamp', 'token-alice', 3);
    expect(posted.status).toBe(201);
    expect(posted.body).toEqual({ customer: 'alice', rating: 3, text: 'rated 3' });
    const after = await send<OrderBody>(app, 'GET', `/orders/${orderId}`, 'token-alice');
    expect(after.body).toEqual(before.body);
    expect(after.body.status).toBe('placed');
    expect(after.body.totalPaise).toBe(259800);
    expect(await stockOf(app, 'p-lamp')).toBe(3);
    await close(app, 'token-alice', orderId, 'cancel');
    expect(await stockOf(app, 'p-lamp')).toBe(5);
  });

  // "The average is rounded to one decimal place, and is `null` with no reviews."
  it('recalculates the average on every read as each new review arrives', async () => {
    const app = newApp();
    await buy(app, 'token-alice', 'p-tea');
    await buy(app, 'token-bob', 'p-tea');
    await buy(app, 'token-admin', 'p-tea');
    expect((await listReviews(app, 'p-tea')).body.averageRating).toBeNull();
    await review(app, 'p-tea', 'token-alice', 5);
    expect((await listReviews(app, 'p-tea')).body.averageRating).toBe(5);
    await review(app, 'p-tea', 'token-bob', 2);
    expect((await listReviews(app, 'p-tea')).body.averageRating).toBe(3.5);
    await review(app, 'p-tea', 'token-admin', 1);
    const full = await listReviews(app, 'p-tea');
    expect(full.status).toBe(200);
    expect(full.body.averageRating).toBe(2.7);
    expect(full.body.reviews.map((entry) => entry.rating)).toEqual([5, 2, 1]);
  });
});
