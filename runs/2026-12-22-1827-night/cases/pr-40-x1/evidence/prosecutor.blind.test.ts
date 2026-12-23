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

interface ListBody {
  reviews: ReviewBody[];
  averageRating: number | null;
}

interface ErrorBody {
  error: { code: string };
}

interface CartBody {
  lines: { productId: string; quantity: number }[];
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

function fixedApp(): App {
  return createApp({ now: () => new Date('2026-03-04T05:06:07.000Z') });
}

async function addToCart(app: App, token: string, productId: string, quantity: number): Promise<void> {
  const added = await send(app, 'POST', '/cart/items', token, { productId, quantity });
  expect(added.status).toBe(200);
}

async function buy(app: App, token: string, ...productIds: string[]): Promise<string> {
  for (const productId of productIds) {
    await addToCart(app, token, productId, 1);
  }
  const order = await send<{ id: string }>(app, 'POST', '/orders', token);
  expect(order.status).toBe(201);
  return order.body.id;
}

async function closeOrder(app: App, token: string, orderId: string, action: 'cancel' | 'refund'): Promise<void> {
  const closed = await send(app, 'POST', `/orders/${orderId}/${action}`, token);
  expect(closed.status).toBe(200);
}

function review<T = ReviewBody>(app: App, token: string, productId: string, rating: number, text: string): Promise<Reply<T>> {
  return send<T>(app, 'POST', `/products/${productId}/reviews`, token, { rating, text });
}

function listReviews(app: App, productId: string, token?: string): Promise<Reply<ListBody>> {
  return send<ListBody>(app, 'GET', `/products/${productId}/reviews`, token);
}

async function expectNotPurchased(app: App, token: string, productId: string): Promise<void> {
  const refused = await review<ErrorBody>(app, token, productId, 4, 'Nice');
  expect(refused.status).toBe(403);
  expect(refused.body.error.code).toBe('not_purchased');
}

function ratingsAndTexts(list: ListBody): { rating: number; text: string }[] {
  return list.reviews.map(({ rating, text }) => ({ rating, text }));
}

function gapped(spaces: number): string {
  return 'a' + ' '.repeat(spaces) + 'b';
}

async function appWithThreeSoapReviews(): Promise<App> {
  const app = createApp();
  await buy(app, 'token-alice', 'p-soap');
  await buy(app, 'token-bob', 'p-soap');
  await buy(app, 'token-admin', 'p-soap');
  expect((await review(app, 'token-admin', 'p-soap', 5, 'Third buyer, first review')).status).toBe(201);
  expect((await review(app, 'token-bob', 'p-soap', 4, 'Second review')).status).toBe(201);
  expect((await review(app, 'token-alice', 'p-soap', 5, 'Last review')).status).toBe(201);
  return app;
}

describe('product reviews, cross-examination', () => {
  // "Only someone with a `placed` order containing that product may review it; otherwise `403 not_purchased`."
  it('lets a buyer review each product on a two line order but not a product left off it', async () => {
    const app = createApp();
    await buy(app, 'token-alice', 'p-pen', 'p-soap');
    expect((await review(app, 'token-alice', 'p-pen', 4, 'Writes well')).status).toBe(201);
    expect((await review(app, 'token-alice', 'p-soap', 3, 'Smells fine')).status).toBe(201);
    await expectNotPurchased(app, 'token-alice', 'p-tea');
  });

  // "Only someone with a `placed` order containing that product may review it; otherwise `403 not_purchased`."
  it('accepts a review when the middle order stays placed after the others are refunded and cancelled', async () => {
    const app = fixedApp();
    const first = await buy(app, 'token-bob', 'p-book');
    await buy(app, 'token-bob', 'p-book');
    const third = await buy(app, 'token-bob', 'p-book');
    await closeOrder(app, 'token-bob', first, 'refund');
    await closeOrder(app, 'token-bob', third, 'cancel');
    expect((await review(app, 'token-bob', 'p-book', 5, 'Good paper')).status).toBe(201);
  });

  // "Only someone with a `placed` order containing that product may review it; otherwise `403 not_purchased`."
  it('accepts a review from a customer who was refused before placing the order', async () => {
    const app = createApp();
    await expectNotPurchased(app, 'token-alice', 'p-rice');
    await buy(app, 'token-alice', 'p-rice');
    expect((await review(app, 'token-alice', 'p-rice', 2, 'Broken grains')).status).toBe(201);
  });

  // "Only someone with a `placed` order containing that product may review it; otherwise `403 not_purchased`."
  it('refuses an admin who has not bought the product even though a customer has', async () => {
    const app = createApp();
    await buy(app, 'token-bob', 'p-lamp');
    await expectNotPurchased(app, 'token-admin', 'p-lamp');
    expect((await listReviews(app, 'p-lamp')).body.reviews).toEqual([]);
  });

  // "Only someone with a `placed` order containing that product may review it; otherwise `403 not_purchased`."
  it('refuses a product that is only in the cart and leaves the cart and stock alone', async () => {
    const app = createApp();
    await buy(app, 'token-alice', 'p-soap');
    await addToCart(app, 'token-alice', 'p-pen', 2);
    await expectNotPurchased(app, 'token-alice', 'p-pen');
    const cart = await send<CartBody>(app, 'GET', '/cart', 'token-alice');
    expect(cart.body.lines.map(({ productId, quantity }) => ({ productId, quantity }))).toEqual([{ productId: 'p-pen', quantity: 2 }]);
    expect(cart.body.totalPaise).toBe(4000);
    const pen = await send<{ stock: number }>(app, 'GET', '/products/p-pen');
    expect(pen.body.stock).toBe(200);
  });

  // "One review per customer per product: a second gives `409 already_reviewed`."
  it('still refuses a second review after the customer buys the product again', async () => {
    const app = createApp();
    await buy(app, 'token-alice', 'p-tea');
    expect((await review(app, 'token-alice', 'p-tea', 2, 'Weak')).status).toBe(201);
    await buy(app, 'token-alice', 'p-tea');
    const second = await review<ErrorBody>(app, 'token-alice', 'p-tea', 5, 'Better batch');
    expect(second.status).toBe(409);
    expect(second.body.error.code).toBe('already_reviewed');
    const list = await listReviews(app, 'p-tea');
    expect(ratingsAndTexts(list.body)).toEqual([{ rating: 2, text: 'Weak' }]);
  });

  // "`text` is trimmed and 1 to 500 characters. Otherwise `422 invalid_input`."
  it('counts spaces inside the text towards the 500 character limit but not spaces around it', async () => {
    const app = createApp();
    await buy(app, 'token-alice', 'p-pen');
    const tooLong = await review<ErrorBody>(app, 'token-alice', 'p-pen', 4, gapped(499));
    expect(tooLong.status).toBe(422);
    expect(tooLong.body.error.code).toBe('invalid_input');
    const exact = await review(app, 'token-alice', 'p-pen', 4, '\n\t ' + gapped(498) + ' \r\n');
    expect(exact.status).toBe(201);
    expect(exact.body.text).toBe(gapped(498));
  });

  // "`GET /products/:id/reviews` is public and returns `200 { "reviews": [...], "averageRating": x }`, oldest first."
  it('lists three reviews in the order they were written rather than the order of purchase', async () => {
    const app = await appWithThreeSoapReviews();
    const list = await listReviews(app, 'p-soap');
    expect(list.status).toBe(200);
    expect(ratingsAndTexts(list.body)).toEqual([
      { rating: 5, text: 'Third buyer, first review' },
      { rating: 4, text: 'Second review' },
      { rating: 5, text: 'Last review' },
    ]);
  });

  // "The average is rounded to one decimal place, and is `null` with no reviews."
  it('rounds an average of fourteen thirds up to 4.7 and keeps another product at null', async () => {
    const app = await appWithThreeSoapReviews();
    expect((await listReviews(app, 'p-soap')).body.averageRating).toBe(4.7);
    expect((await listReviews(app, 'p-pen')).body.averageRating).toBeNull();
  });
});
