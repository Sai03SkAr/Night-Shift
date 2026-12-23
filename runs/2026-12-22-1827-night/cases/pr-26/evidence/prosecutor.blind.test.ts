import { describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.ts';

type App = ReturnType<typeof createApp>;

interface Reply<T> {
  status: number;
  body: T;
}

interface ReportBody {
  products: { productId: string; name: string; units: number }[];
}

interface ErrorBody {
  error: { code: string };
}

interface OrderBody {
  id: string;
  status: string;
}

interface CartBody {
  lines: { productId: string; quantity: number }[];
}

interface ProductBody {
  stock: number;
}

const REPORT = '/admin/reports/top-products';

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

async function addToCart(app: App, token: string, productId: string, quantity: number): Promise<void> {
  const added = await send<CartBody>(app, 'POST', '/cart/items', token, { productId, quantity });
  expect(added.status).toBe(200);
}

async function placeOrder(app: App, token: string, quantities: Record<string, number>): Promise<string> {
  for (const [productId, quantity] of Object.entries(quantities)) {
    await addToCart(app, token, productId, quantity);
  }
  const order = await send<OrderBody>(app, 'POST', '/orders', token);
  expect(order.status).toBe(201);
  return order.body.id;
}

async function closeOrder(app: App, token: string, orderId: string, action: 'refund' | 'cancel'): Promise<void> {
  const closed = await send<OrderBody>(app, 'POST', `/orders/${orderId}/${action}`, token);
  expect(closed.status).toBe(200);
}

async function readReport(app: App, query = ''): Promise<ReportBody['products']> {
  const reply = await send<ReportBody>(app, 'GET', `${REPORT}${query}`, 'token-admin');
  expect(reply.status).toBe(200);
  return reply.body.products;
}

async function readRanking(app: App, query = ''): Promise<[string, number][]> {
  const products = await readReport(app, query);
  return products.map((row) => [row.productId, row.units]);
}

describe('best-sellers report', () => {
  // "`GET /admin/reports/top-products` returns `200 { "products": [{ "productId", "name", "units" }] }`, most units sold first."
  it('lists each sold product with its name and units, highest units first', async () => {
    const app = newShop();
    await placeOrder(app, 'token-alice', { 'p-rice': 1, 'p-tea': 5, 'p-pen': 2 });
    await placeOrder(app, 'token-bob', { 'p-pen': 4 });

    expect(await readReport(app)).toEqual([
      { productId: 'p-pen', name: 'Gel Pen', units: 6 },
      { productId: 'p-tea', name: 'Assam Tea', units: 5 },
      { productId: 'p-rice', name: 'Basmati Rice', units: 1 },
    ]);
  });

  // "Units are summed over all orders whose status is `placed`."
  it('adds up units across placed orders of all customers, ignoring carts and changing nothing', async () => {
    const app = newShop();
    await placeOrder(app, 'token-alice', { 'p-soap': 3 });
    await placeOrder(app, 'token-alice', { 'p-soap': 4 });
    await placeOrder(app, 'token-bob', { 'p-soap': 5 });
    await addToCart(app, 'token-bob', 'p-tea', 7);

    expect(await readRanking(app)).toEqual([['p-soap', 12]]);

    const soap = await send<ProductBody>(app, 'GET', '/products/p-soap');
    expect(soap.body.stock).toBe(88);
    const tea = await send<ProductBody>(app, 'GET', '/products/p-tea');
    expect(tea.body.stock).toBe(40);
    const cart = await send<CartBody>(app, 'GET', '/cart', 'token-bob');
    expect(cart.body.lines.map((line) => [line.productId, line.quantity])).toEqual([['p-tea', 7]]);
  });

  // "Refunded and cancelled orders do not count."
  it('leaves out the units of refunded and cancelled orders', async () => {
    const app = newShop();
    await placeOrder(app, 'token-alice', { 'p-book': 2 });
    const refunded = await placeOrder(app, 'token-bob', { 'p-book': 10, 'p-lamp': 1 });
    await closeOrder(app, 'token-bob', refunded, 'refund');
    const cancelled = await placeOrder(app, 'token-alice', { 'p-book': 20, 'p-tea': 3 });
    await closeOrder(app, 'token-alice', cancelled, 'cancel');

    expect(await readRanking(app, '?limit=20')).toEqual([['p-book', 2]]);
  });

  // "Equal units are ordered by product id, A to Z."
  it('orders products with equal units by product id', async () => {
    const app = newShop();
    await placeOrder(app, 'token-alice', { 'p-tea': 2, 'p-soap': 2 });
    await placeOrder(app, 'token-bob', { 'p-lamp': 2, 'p-book': 2, 'p-pen': 3 });

    expect(await readRanking(app, '?limit=20')).toEqual([
      ['p-pen', 3],
      ['p-book', 2],
      ['p-lamp', 2],
      ['p-soap', 2],
      ['p-tea', 2],
    ]);
  });

  // "Equal units are ordered by product id, A to Z."
  it('breaks a tie by product id before cutting the list at the limit', async () => {
    const app = newShop();
    await placeOrder(app, 'token-alice', { 'p-tea': 2, 'p-rice': 2, 'p-book': 2, 'p-soap': 5 });

    expect(await readRanking(app, '?limit=3')).toEqual([
      ['p-soap', 5],
      ['p-book', 2],
      ['p-rice', 2],
    ]);
  });

  // "Products with no units are left out."
  it('returns only products that have sold units, and none for a shop without orders', async () => {
    const app = newShop();
    expect(await readRanking(app, '?limit=20')).toEqual([]);

    await placeOrder(app, 'token-bob', { 'p-lamp': 1 });

    expect(await readRanking(app, '?limit=20')).toEqual([['p-lamp', 1]]);
  });

  // "`?limit=n` accepts an integer from 1 to 20 and defaults to 3."
  it('returns three products by default and honours limits from 1 to 20', async () => {
    const app = newShop();
    await placeOrder(app, 'token-alice', { 'p-lamp': 1, 'p-rice': 2, 'p-tea': 3 });
    await placeOrder(app, 'token-bob', { 'p-book': 4, 'p-soap': 5, 'p-pen': 6 });
    const all: [string, number][] = [
      ['p-pen', 6],
      ['p-soap', 5],
      ['p-book', 4],
      ['p-tea', 3],
      ['p-rice', 2],
      ['p-lamp', 1],
    ];

    expect(await readRanking(app)).toEqual(all.slice(0, 3));
    expect(await readRanking(app, '?limit=1')).toEqual(all.slice(0, 1));
    expect(await readRanking(app, '?limit=4')).toEqual(all.slice(0, 4));
    expect(await readRanking(app, '?limit=20')).toEqual(all);
  });

  // "Otherwise `422 invalid_input`."
  it('rejects a limit that is not an integer from 1 to 20', async () => {
    const app = newShop();
    for (const limit of ['0', '21', '-1', '1.5', 'abc', '']) {
      const reply = await send<ErrorBody>(app, 'GET', `${REPORT}?limit=${limit}`, 'token-admin');
      expect(reply.status, `limit=${limit}`).toBe(422);
      expect(reply.body.error.code, `limit=${limit}`).toBe('invalid_input');
    }
  });

  // "Admin only: customers get `403 forbidden`."
  it('refuses customers, whatever limit they send', async () => {
    const app = newShop();
    await placeOrder(app, 'token-alice', { 'p-pen': 1 });
    for (const token of ['token-alice', 'token-bob']) {
      for (const query of ['', '?limit=5', '?limit=0']) {
        const reply = await send<ErrorBody>(app, 'GET', `${REPORT}${query}`, token);
        expect(reply.status, `${token}${query}`).toBe(403);
        expect(reply.body.error.code, `${token}${query}`).toBe('forbidden');
      }
    }
  });
});
