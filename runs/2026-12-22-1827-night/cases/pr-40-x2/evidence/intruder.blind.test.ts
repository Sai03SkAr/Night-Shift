import { describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.ts';

type App = ReturnType<typeof createApp>;

interface Body {
  error?: { code: string };
  reviews?: { text: string; rating: number }[];
  pricePaise?: number;
  totalPaise?: number;
}

interface Reply {
  status: number;
  raw: string;
  body: Body;
}

const TEA_REVIEWS = '/products/p-tea/reviews';

async function sendRaw(app: App, method: string, path: string, token?: string, payload?: string): Promise<Reply> {
  const headers: Record<string, string> = {};
  if (token !== undefined) headers['Authorization'] = `Bearer ${token}`;
  if (payload !== undefined) headers['Content-Type'] = 'application/json';
  const response = await app.request(path, { method, headers, body: payload });
  const raw = await response.text();
  return { status: response.status, raw, body: JSON.parse(raw) as Body };
}

function send(app: App, method: string, path: string, token?: string, body?: unknown): Promise<Reply> {
  return sendRaw(app, method, path, token, body === undefined ? undefined : JSON.stringify(body));
}

async function buyTea(app: App, token: string): Promise<Reply> {
  const added = await send(app, 'POST', '/cart/items', token, { productId: 'p-tea', quantity: 1 });
  expect(added.status).toBe(200);
  const order = await send(app, 'POST', '/orders', token);
  expect(order.status).toBe(201);
  return order;
}

function outcome(reply: Reply): string {
  return [reply.status, reply.body.error?.code].join(' ');
}

describe('blind attacks on product reviews', () => {
  // S1: "A customer can read or change only their own orders, cart and account; other customers' orders answer 404, never 403."
  it('does not let bob borrow the order of alice by pointing at it in the query or body', async () => {
    const app = createApp();
    await buyTea(app, 'token-alice');
    const path = TEA_REVIEWS + '?customer=alice&userId=alice&orderId=o-1';
    const attack = await send(app, 'POST', path, 'token-bob', { rating: 1, text: 'Borrowed', orderId: 'o-1', userId: 'alice' });
    expect(outcome(attack)).toBe('403 not_purchased');
    const own = await send(app, 'POST', TEA_REVIEWS, 'token-alice', { rating: 5, text: 'Mine' });
    expect(own.status).toBe(201);
  });

  // S2: "Prices, totals and discounts are never taken from the client; they are recomputed on the server from seeded product prices and coupons."
  it('does not let money fields in a review change the price of the product or a later order', async () => {
    const app = createApp();
    await buyTea(app, 'token-alice');
    const review = { rating: 5, text: 'Cheap now', pricePaise: 1, totalPaise: 1, product: { pricePaise: 1 } };
    const posted = await send(app, 'POST', TEA_REVIEWS, 'token-alice', review);
    expect(posted.status).toBe(201);
    const product = await send(app, 'GET', '/products/p-tea');
    expect(product.body.pricePaise).toBe(25000);
    const order = await buyTea(app, 'token-bob');
    expect(order.body.totalPaise).toBe(25000);
  });

  // S3: "User text is never run as a query, path or code; it is only compared with known ids and codes, and unknown values give 404 or 422."
  it('keeps code, template, query and path shaped review text exactly as written', async () => {
    const app = createApp();
    await buyTea(app, 'token-alice');
    const text = "<script>alert(1)</script> {{7*7}} $(cat /etc/passwd) ' OR 1=1 -- ../../etc/passwd";
    const posted = await send(app, 'POST', TEA_REVIEWS, 'token-alice', { rating: 2, text });
    expect(posted.status).toBe(201);
    const listed = await send(app, 'GET', TEA_REVIEWS);
    expect(listed.status).toBe(200);
    expect(listed.body.reviews?.map((review) => review.text)).toEqual([text]);
  });

  // S3: "User text is never run as a query, path or code; it is only compared with known ids and codes, and unknown values give 404 or 422."
  it('does not let a percent encoded product id earn a second review for the same product', async () => {
    const app = createApp();
    await buyTea(app, 'token-alice');
    const first = await send(app, 'POST', TEA_REVIEWS, 'token-alice', { rating: 4, text: 'First' });
    expect(first.status).toBe(201);
    const second = await send(app, 'POST', '/products/p%2Dtea/reviews', 'token-alice', { rating: 1, text: 'Second' });
    expect(['409 already_reviewed', '404 not_found']).toContain(outcome(second));
    const listed = await send(app, 'GET', TEA_REVIEWS);
    expect(listed.body.reviews).toHaveLength(1);
  });

  // S5: "Errors never reveal secrets, tokens or stack traces; unexpected failures return a fixed `internal_error` body."
  it('does not echo tokens or stack traces in refused review requests', async () => {
    const app = createApp();
    const review = { rating: 3, text: 'Probe' };
    const unknownToken = await send(app, 'POST', TEA_REVIEWS, 'token-mallory-secret', review);
    const notBought = await send(app, 'POST', TEA_REVIEWS, 'token-bob', review);
    const noProduct = await send(app, 'POST', '/products/p-ghost/reviews', 'token-bob', review);
    expect(outcome(unknownToken)).toBe('401 unauthenticated');
    expect(outcome(notBought)).toBe('403 not_purchased');
    expect(outcome(noProduct)).toBe('404 not_found');
    for (const reply of [unknownToken, notBought, noProduct]) {
      expect(reply.raw).not.toMatch(/token-|\.ts:\d|node_modules|"stack"/);
    }
  });

  // S6: "Bad or huge input gets a 4xx (400, 413 or 422), never a crash or 5xx."
  it('judges a bad review body before looking up an unknown product', async () => {
    const app = createApp();
    const path = '/products/p-ghost/reviews';
    const cases: [string, string][] = [
      ['{"rating":5,"text":', '400 bad_json'],
      [JSON.stringify({ rating: 5, text: 'x', padding: 'y'.repeat(10_001) }), '413 payload_too_large'],
      ['null', '422 invalid_input'],
      ['{"rating":1e400,"text":"Endless"}', '422 invalid_input'],
    ];
    for (const [payload, expected] of cases) {
      const reply = await sendRaw(app, 'POST', path, 'token-alice', payload);
      expect(outcome(reply)).toBe(expected);
    }
  });
});
