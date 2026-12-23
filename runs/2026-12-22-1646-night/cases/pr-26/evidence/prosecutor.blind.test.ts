import { describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.ts';

type App = ReturnType<typeof createApp>;

interface Reply<T> {
  status: number;
  body: T;
}

interface Row {
  productId: string;
  name: string;
  units: number;
}

interface ReportBody {
  products: Row[];
}

interface ErrorBody {
  error: { code: string };
}

type Item = [productId: string, quantity: number];

const REPORT = '/admin/reports/top-products';
const ADMIN = 'token-admin';
const ALICE = 'token-alice';
const BOB = 'token-bob';

const tea = (units: number): Row => ({ productId: 'p-tea', name: 'Assam Tea', units });
const rice = (units: number): Row => ({ productId: 'p-rice', name: 'Basmati Rice', units });
const soap = (units: number): Row => ({ productId: 'p-soap', name: 'Neem Soap', units });
const lamp = (units: number): Row => ({ productId: 'p-lamp', name: 'Desk Lamp', units });
const book = (units: number): Row => ({ productId: 'p-book', name: 'Notebook', units });
const pen = (units: number): Row => ({ productId: 'p-pen', name: 'Gel Pen', units });

function newApp(): App {
  return createApp({ now: () => new Date('2026-03-04T05:06:07.000Z') });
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

async function addToCart(app: App, token: string, [productId, quantity]: Item): Promise<void> {
  const added = await send(app, 'POST', '/cart/items', token, { productId, quantity });
  expect(added.status).toBe(200);
}

async function placeOrder(app: App, token: string, ...items: Item[]): Promise<string> {
  for (const item of items) await addToCart(app, token, item);
  const order = await send<{ id: string }>(app, 'POST', '/orders', token);
  expect(order.status).toBe(201);
  return order.body.id;
}

async function undoOrder(app: App, token: string, orderId: string, action: 'refund' | 'cancel'): Promise<void> {
  const reply = await send(app, 'POST', `/orders/${orderId}/${action}`, token);
  expect(reply.status).toBe(200);
}

async function expectReport(app: App, query: string, products: Row[]): Promise<void> {
  const reply = await send<ReportBody>(app, 'GET', REPORT + query, ADMIN);
  expect(reply.status).toBe(200);
  expect(reply.body).toEqual({ products });
}

async function snapshot(app: App): Promise<unknown[]> {
  const replies = [
    await send(app, 'GET', '/products'),
    await send(app, 'GET', '/cart', BOB),
    await send(app, 'GET', '/orders', ALICE),
    await send(app, 'GET', '/admin/reports/sales', ADMIN),
  ];
  return replies.map((reply) => reply.body);
}

describe('best-sellers report', () => {
  // "`GET /admin/reports/top-products` returns `200 { "products": [{ "productId", "name", "units" }] }`, most units sold first."
  it('lists products with their id, name and units, most units first', async () => {
    const app = newApp();
    await placeOrder(app, ALICE, ['p-pen', 2], ['p-tea', 5]);
    await placeOrder(app, BOB, ['p-soap', 9]);
    await expectReport(app, '', [soap(9), tea(5), pen(2)]);
  });

  // "`GET /admin/reports/top-products` returns `200 { "products": [{ "productId", "name", "units" }] }`, most units sold first."
  it('leaves stock, carts, orders and the sales report unchanged when the report is read', async () => {
    const app = newApp();
    await placeOrder(app, ALICE, ['p-pen', 3]);
    await addToCart(app, BOB, ['p-lamp', 2]);
    const before = await snapshot(app);
    await expectReport(app, '', [pen(3)]);
    await expectReport(app, '', [pen(3)]);
    expect(await snapshot(app)).toEqual(before);
    expect(before).toMatchObject([
      { products: [{ stock: 40 }, { stock: 25 }, { stock: 100 }, { stock: 5 }, { stock: 60 }, { stock: 197 }] },
      { lines: [{ productId: 'p-lamp', quantity: 2 }], totalPaise: 259800 },
      { total: 1 },
      { orders: 1, revenuePaise: 6000 },
    ]);
  });

  // "Units are summed over all orders whose status is `placed`."
  it('adds up units across every placed order from every user and ignores carts', async () => {
    const app = newApp();
    await placeOrder(app, ALICE, ['p-pen', 3], ['p-rice', 10]);
    await placeOrder(app, BOB, ['p-pen', 4]);
    await placeOrder(app, ALICE, ['p-pen', 5]);
    await placeOrder(app, ADMIN, ['p-pen', 1]);
    await addToCart(app, BOB, ['p-rice', 8]);
    await expectReport(app, '', [pen(13), rice(10)]);
  });

  // "Refunded and cancelled orders do not count."
  it('does not count the units of refunded or cancelled orders', async () => {
    const app = newApp();
    await placeOrder(app, ALICE, ['p-tea', 2]);
    const refunded = await placeOrder(app, ALICE, ['p-tea', 7], ['p-rice', 6]);
    const cancelled = await placeOrder(app, BOB, ['p-soap', 4], ['p-tea', 3]);
    await undoOrder(app, ALICE, refunded, 'refund');
    await undoOrder(app, BOB, cancelled, 'cancel');
    await expectReport(app, '?limit=20', [tea(2)]);
  });

  // "Equal units are ordered by product id, A to Z."
  it('orders products with equal units by product id from A to Z', async () => {
    const app = newApp();
    await placeOrder(app, ALICE, ['p-tea', 4], ['p-soap', 4]);
    await placeOrder(app, BOB, ['p-lamp', 4], ['p-book', 4]);
    await expectReport(app, '?limit=20', [book(4), lamp(4), soap(4), tea(4)]);
    await expectReport(app, '?limit=1', [book(4)]);
  });

  // "Products with no units are left out."
  it('leaves out products that have sold no units', async () => {
    const app = newApp();
    await expectReport(app, '', []);
    await addToCart(app, BOB, ['p-lamp', 1]);
    await placeOrder(app, ALICE, ['p-pen', 1]);
    await expectReport(app, '?limit=20', [pen(1)]);
  });

  // "`?limit=n` accepts an integer from 1 to 20 and defaults to 3."
  it('returns only the top three products when no limit is given', async () => {
    const app = newApp();
    await placeOrder(app, ALICE, ['p-tea', 1], ['p-rice', 2], ['p-soap', 3], ['p-pen', 4]);
    await expectReport(app, '', [pen(4), soap(3), rice(2)]);
  });

  // "`?limit=n` accepts an integer from 1 to 20 and defaults to 3."
  it('accepts limits from 1 to 20 and returns no more than that many products', async () => {
    const app = newApp();
    await placeOrder(app, ALICE, ['p-tea', 3], ['p-rice', 2], ['p-soap', 4], ['p-lamp', 1], ['p-book', 5], ['p-pen', 6]);
    const all = [pen(6), book(5), soap(4), tea(3), rice(2), lamp(1)];
    await expectReport(app, '?limit=1', all.slice(0, 1));
    await expectReport(app, '?limit=4', all.slice(0, 4));
    await expectReport(app, '?limit=20', all);
  });

  // "Otherwise `422 invalid_input`."
  it('rejects a limit that is not an integer from 1 to 20', async () => {
    const app = newApp();
    for (const limit of ['0', '21', '-1', '1.5', 'abc', '']) {
      const reply = await send<ErrorBody>(app, 'GET', `${REPORT}?limit=${limit}`, ADMIN);
      expect([limit, reply.status, reply.body.error.code]).toEqual([limit, 422, 'invalid_input']);
    }
  });

  // "Admin only: customers get `403 forbidden`."
  it('forbids customers from reading the report whatever limit they send', async () => {
    const app = newApp();
    await placeOrder(app, ALICE, ['p-pen', 1]);
    for (const token of [ALICE, BOB]) {
      for (const query of ['', '?limit=1', '?limit=0']) {
        const reply = await send<ErrorBody>(app, 'GET', REPORT + query, token);
        expect([reply.status, reply.body.error.code]).toEqual([403, 'forbidden']);
      }
    }
    const anonymous = await send(app, 'GET', REPORT);
    expect(anonymous.status).not.toBe(200);
  });
});
