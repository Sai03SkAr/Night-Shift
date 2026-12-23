import { describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.ts';

type App = ReturnType<typeof createApp>;

interface PageBody {
  orders: { id: string; customer: string; totalPaise: number; discountPaise: number }[];
  total: number;
  error?: { code: string };
}

interface Reply {
  status: number;
  body: PageBody;
}

async function get(app: App, path: string, token: string): Promise<Reply> {
  const response = await app.request(path, { headers: { Authorization: `Bearer ${token}` } });
  return { status: response.status, body: (await response.json()) as PageBody };
}

async function post(app: App, path: string, token: string, body: unknown): Promise<Response> {
  return app.request(path, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

async function placeOrder(app: App, token: string, productId: string, quantity: number): Promise<string> {
  const added = await post(app, '/cart/items', token, { productId, quantity });
  expect(added.status).toBe(200);
  const placed = await post(app, '/orders', token, {});
  expect(placed.status).toBe(201);
  const order = (await placed.json()) as { id: string };
  return order.id;
}

function idsOf(reply: Reply): string[] {
  return reply.body.orders.map((order) => order.id);
}

describe('attacks on paging through my orders', () => {
  // S1: "A customer can read or change only their own orders, cart and account; other customers' orders answer 404, never 403."
  it('gives an admin who pages only the admin orders and count, not every customer order', async () => {
    const app = createApp();
    await placeOrder(app, 'token-alice', 'p-pen', 1);
    const adminFirst = await placeOrder(app, 'token-admin', 'p-soap', 1);
    await placeOrder(app, 'token-bob', 'p-book', 1);
    const adminSecond = await placeOrder(app, 'token-admin', 'p-rice', 1);

    const whole = await get(app, '/orders?limit=50&offset=0', 'token-admin');
    expect(whole.status).toBe(200);
    expect(idsOf(whole)).toEqual([adminFirst, adminSecond]);
    expect(whole.body.total).toBe(2);

    const second = await get(app, '/orders?limit=1&offset=1', 'token-admin');
    expect(second.status).toBe(200);
    expect(idsOf(second)).toEqual([adminSecond]);
    expect(second.body.total).toBe(2);
  });

  // S1: "A customer can read or change only their own orders, cart and account; other customers' orders answer 404, never 403."
  it('keeps to the caller orders when paging parameters are repeated with conflicting values', async () => {
    const app = createApp();
    await placeOrder(app, 'token-bob', 'p-book', 1);
    const own = await placeOrder(app, 'token-alice', 'p-pen', 1);
    await placeOrder(app, 'token-bob', 'p-soap', 1);

    const reply = await get(app, '/orders?limit=1&limit=5000&offset=0&offset=-2', 'token-alice');
    expect([200, 422]).toContain(reply.status);
    if (reply.status === 200) {
      expect(idsOf(reply)).toEqual([own]);
      expect(reply.body.total).toBe(1);
    } else {
      expect(reply.body.error?.code).toBe('invalid_input');
    }
  });

  // S2: "Prices, totals and discounts are never taken from the client; they are recomputed on the server from seeded product prices and coupons."
  it('ignores totals and prices smuggled into the query of a paged order list', async () => {
    const app = createApp();
    await placeOrder(app, 'token-alice', 'p-pen', 1);
    const second = await placeOrder(app, 'token-alice', 'p-tea', 2);

    const reply = await get(
      app,
      '/orders?limit=1&offset=1&total=0&totalPaise=1&discountPaise=49999&pricePaise=1',
      'token-alice',
    );
    expect(reply.status).toBe(200);
    expect(idsOf(reply)).toEqual([second]);
    expect(reply.body.total).toBe(2);
    expect(reply.body.orders[0]?.totalPaise).toBe(50000);
    expect(reply.body.orders[0]?.discountPaise).toBe(0);
  });

  // S6: "Bad or huge input gets a 4xx (400, 413 or 422), never a crash or 5xx."
  it('does not wrap a huge offset just past 32 bits back to the first orders', async () => {
    const app = createApp();
    await placeOrder(app, 'token-alice', 'p-pen', 1);
    await placeOrder(app, 'token-alice', 'p-soap', 1);

    for (const offset of ['2147483648', '4294967296', '4294967297']) {
      const reply = await get(app, `/orders?limit=50&offset=${offset}`, 'token-alice');
      expect(reply.status).toBe(200);
      expect(reply.body.orders).toEqual([]);
      expect(reply.body.total).toBe(2);
    }
  });

  // S6: "Bad or huge input gets a 4xx (400, 413 or 422), never a crash or 5xx."
  it('rejects broken percent encoding in paging values without crashing', async () => {
    const app = createApp();
    await placeOrder(app, 'token-alice', 'p-pen', 1);

    for (const query of ['limit=%E0%A4%A', 'offset=%', 'limit=1%00', 'offset=%FF%FE']) {
      const reply = await get(app, `/orders?${query}`, 'token-alice');
      expect(reply.status).toBe(422);
      expect(reply.body.error?.code).toBe('invalid_input');
    }
  });
});
