import { describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.ts';

type App = ReturnType<typeof createApp>;

interface Reply<T> {
  status: number;
  body: T;
}

interface Product {
  id: string;
  pricePaise: number;
  stock: number;
}

interface Line {
  productId: string;
  quantity: number;
  unitPaise: number;
  linePaise: number;
}

interface Totals {
  lines: Line[];
  subtotalPaise: number;
  discountPaise: number;
  totalPaise: number;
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

function reprice<T = Product>(app: App, productId: string, pricePaise: number, token = 'token-admin'): Promise<Reply<T>> {
  return send<T>(app, 'PATCH', `/admin/products/${productId}/price`, token, { pricePaise });
}

async function addToCart(app: App, token: string, productId: string, quantity: number): Promise<void> {
  const reply = await send<Totals>(app, 'POST', '/cart/items', token, { productId, quantity });
  expect(reply.status).toBe(200);
}

async function read<T>(app: App, path: string, token?: string): Promise<T> {
  const reply = await send<T>(app, 'GET', path, token);
  expect(reply.status).toBe(200);
  return reply.body;
}

function line(productId: string, quantity: number, unitPaise: number): Partial<Line> {
  return { productId, quantity, unitPaise, linePaise: quantity * unitPaise };
}

function totals(lines: Partial<Line>[], subtotalPaise: number, discountPaise = 0): object {
  return { lines, subtotalPaise, discountPaise, totalPaise: subtotalPaise - discountPaise };
}

async function homeIds(app: App, sort: string): Promise<string[]> {
  const list = await read<{ products: Product[] }>(app, `/products?category=home&sort=${sort}`);
  return list.products.map((product) => product.id);
}

describe('admin price change: cross-examination', () => {
  // "Orders already placed keep the price they were placed at."
  it('keeps the percentage discount of a placed order for its owner and the admin after a price rise', async () => {
    const app = createApp();
    await addToCart(app, 'token-alice', 'p-book', 3);
    const coupon = await send<Totals>(app, 'POST', '/cart/coupon', 'token-alice', { code: 'WELCOME10' });
    expect(coupon.status).toBe(200);
    const placed = await send<Totals>(app, 'POST', '/orders', 'token-alice');
    expect(placed.status).toBe(201);

    expect((await reprice(app, 'p-book', 20000)).status).toBe(200);

    const before = totals([line('p-book', 3, 9900)], 29700, 2970);
    expect(await read<Totals>(app, '/orders/o-1', 'token-alice')).toMatchObject(before);
    expect(await read<Totals>(app, '/orders/o-1', 'token-admin')).toMatchObject(before);
    const own = await read<{ orders: Totals[] }>(app, '/orders', 'token-alice');
    expect(own.orders).toHaveLength(1);
    expect(own.orders[0]).toMatchObject(before);
  });

  // "Carts show the new price straight away."
  it('shows the new price in a cart that now holds more than the remaining stock', async () => {
    const app = createApp();
    await addToCart(app, 'token-alice', 'p-lamp', 2);
    await addToCart(app, 'token-bob', 'p-lamp', 4);
    expect((await send<Totals>(app, 'POST', '/orders', 'token-bob')).status).toBe(201);

    expect((await reprice(app, 'p-lamp', 150000)).status).toBe(200);

    const repriced = totals([line('p-lamp', 2, 150000)], 300000);
    expect(await read<Totals>(app, '/cart', 'token-alice')).toMatchObject(repriced);
    const refused = await send<ErrorBody>(app, 'POST', '/orders', 'token-alice');
    expect(refused.status).toBe(409);
    expect(refused.body.error.code).toBe('out_of_stock');
    expect(await read<Totals>(app, '/cart', 'token-alice')).toMatchObject(repriced);
    expect((await read<Product>(app, '/products/p-lamp')).stock).toBe(1);
  });

  // "Carts show the new price straight away."
  it('answers the removal of another line with the remaining line at the new price', async () => {
    const app = createApp();
    await addToCart(app, 'token-alice', 'p-soap', 2);
    await addToCart(app, 'token-alice', 'p-pen', 3);
    expect((await reprice(app, 'p-soap', 5000)).status).toBe(200);

    const removed = await send<Totals>(app, 'DELETE', '/cart/items/p-pen', 'token-alice');

    expect(removed.status).toBe(200);
    expect(removed.body).toMatchObject(totals([line('p-soap', 2, 5000)], 10000));
  });

  // "Carts show the new price straight away."
  it('changes the cart holding the product and leaves a cart without it as it was', async () => {
    const app = createApp();
    await addToCart(app, 'token-alice', 'p-tea', 2);
    await addToCart(app, 'token-bob', 'p-rice', 3);

    expect((await reprice(app, 'p-tea', 26000)).status).toBe(200);

    expect(await read<Totals>(app, '/cart', 'token-alice')).toMatchObject(totals([line('p-tea', 2, 26000)], 52000));
    expect(await read<Totals>(app, '/cart', 'token-bob')).toMatchObject(totals([line('p-rice', 3, 18000)], 54000));
  });

  // "Otherwise `422 invalid_input`."
  it('keeps the latest accepted price, not the seed price, when later prices are out of range', async () => {
    const app = createApp();
    expect((await reprice(app, 'p-tea', 30000)).status).toBe(200);

    for (const pricePaise of [-1, 0, 10000001]) {
      const refused = await reprice<ErrorBody>(app, 'p-tea', pricePaise);
      expect(refused.status).toBe(422);
      expect(refused.body.error.code).toBe('invalid_input');
    }

    expect((await read<Product>(app, '/products/p-tea')).pricePaise).toBe(30000);
  });

  // "An unknown product gives `404 not_found`."
  it('leaves a filled cart as it was when the admin reprices a product that does not exist', async () => {
    const app = createApp();
    await addToCart(app, 'token-alice', 'p-pen', 3);

    const refused = await reprice<ErrorBody>(app, 'p-pencil', 1);

    expect(refused.status).toBe(404);
    expect(refused.body.error.code).toBe('not_found');
    expect(await read<Totals>(app, '/cart', 'token-alice')).toMatchObject(totals([line('p-pen', 3, 2000)], 6000));
  });

  // "Customers get `403 forbidden`."
  it('charges the price set by the admin after a customer tries to undercut it', async () => {
    const app = createApp();
    await addToCart(app, 'token-bob', 'p-rice', 2);
    expect((await reprice(app, 'p-rice', 19000)).status).toBe(200);

    const refused = await reprice<ErrorBody>(app, 'p-rice', 1, 'token-bob');

    expect(refused.status).toBe(403);
    expect(refused.body.error.code).toBe('forbidden');
    const placed = await send<Totals>(app, 'POST', '/orders', 'token-bob');
    expect(placed.status).toBe(201);
    expect(placed.body).toMatchObject(totals([line('p-rice', 2, 19000)], 38000));
  });

  // "`PATCH /admin/products/:id/price` with `{ "pricePaise": n }` sets the price and returns `200` with the product."
  it('lists two products in seed order in both sort directions once their prices are made equal', async () => {
    const app = createApp();

    const changed = await reprice(app, 'p-lamp', 4500);

    expect(changed.status).toBe(200);
    expect(changed.body).toMatchObject({ id: 'p-lamp', pricePaise: 4500, stock: 5 });
    expect(await homeIds(app, 'price_asc')).toEqual(['p-soap', 'p-lamp']);
    expect(await homeIds(app, 'price_desc')).toEqual(['p-soap', 'p-lamp']);
  });

  // "`PATCH /admin/products/:id/price` with `{ "pricePaise": n }` sets the price and returns `200` with the product."
  it('leaves the low stock report unchanged after a low stock product is repriced', async () => {
    const app = createApp();

    expect((await reprice(app, 'p-lamp', 1)).status).toBe(200);

    expect(await read<object>(app, '/admin/reports/low-stock', 'token-admin')).toEqual({
      threshold: 10,
      products: [{ id: 'p-lamp', name: 'Desk Lamp', stock: 5 }],
    });
  });
});
