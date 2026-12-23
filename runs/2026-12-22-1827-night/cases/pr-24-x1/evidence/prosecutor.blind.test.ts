import { describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.ts';

type App = ReturnType<typeof createApp>;

interface Reply<T> {
  status: number;
  body: T;
}

interface ListBody {
  productIds: string[];
}

interface ErrorBody {
  error: { code: string };
}

const ALICE = 'token-alice';
const BOB = 'token-bob';

async function send<T>(app: App, method: string, path: string, token: string, body?: unknown): Promise<Reply<T>> {
  const headers: Record<string, string> = { Authorization: `Bearer ${token}` };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const response = await app.request(path, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  return { status: response.status, body: JSON.parse(text) as T };
}

function save(app: App, productId: string, token: string = ALICE): Promise<Reply<ListBody>> {
  return send<ListBody>(app, 'PUT', `/wishlist/${productId}`, token);
}

function remove(app: App, productId: string, token: string = ALICE): Promise<Reply<ListBody>> {
  return send<ListBody>(app, 'DELETE', `/wishlist/${productId}`, token);
}

function list(app: App, token: string = ALICE): Promise<Reply<ListBody>> {
  return send<ListBody>(app, 'GET', '/wishlist', token);
}

async function saveAll(app: App, productIds: string[], token: string = ALICE): Promise<void> {
  for (const productId of productIds) {
    const reply = await save(app, productId, token);
    expect(reply.status).toBe(200);
  }
}

function listReply(productIds: string[]): Reply<ListBody> {
  return { status: 200, body: { productIds } };
}

describe('wishlist boundaries and combinations', () => {
  // "`PUT /wishlist/:productId` saves a product and returns `200 { "productIds": [...] }`, in the order products were first saved."
  it('saves a product whose stock has just been bought out', async () => {
    const app = createApp();
    await send(app, 'POST', '/cart/items', BOB, { productId: 'p-lamp', quantity: 5 });
    const order = await send(app, 'POST', '/orders', BOB);
    expect(order.status).toBe(201);
    const lamp = await send<{ stock: number }>(app, 'GET', '/products/p-lamp', ALICE);
    expect(lamp.body.stock).toBe(0);

    expect(await save(app, 'p-lamp')).toEqual(listReply(['p-lamp']));
    expect(await list(app)).toEqual(listReply(['p-lamp']));
  });

  // "`PUT /wishlist/:productId` saves a product and returns `200 { "productIds": [...] }`, in the order products were first saved."
  it('puts a new product after the remaining ones when an earlier one was removed', async () => {
    const app = createApp();
    await saveAll(app, ['p-tea', 'p-rice']);
    await remove(app, 'p-tea');

    expect(await save(app, 'p-soap')).toEqual(listReply(['p-rice', 'p-soap']));
  });

  // "`PUT /wishlist/:productId` saves a product and returns `200 { "productIds": [...] }`, in the order products were first saved."
  it('saves a product again after it was removed', async () => {
    const app = createApp();
    await saveAll(app, ['p-tea', 'p-rice']);
    await remove(app, 'p-tea');

    const again = await save(app, 'p-tea');

    expect(again.status).toBe(200);
    expect(again.body.productIds).toHaveLength(2);
    expect(again.body.productIds).toEqual(expect.arrayContaining(['p-tea', 'p-rice']));
  });

  // "Saving the same product twice changes nothing and still returns `200`."
  it('keeps all six products once each when every one is saved a second time', async () => {
    const app = createApp();
    const saved = ['p-pen', 'p-book', 'p-lamp', 'p-soap', 'p-rice', 'p-tea'];
    await saveAll(app, saved);

    for (const productId of ['p-tea', 'p-rice', 'p-soap', 'p-lamp', 'p-book', 'p-pen']) {
      expect(await save(app, productId)).toEqual(listReply(saved));
    }
    expect(await list(app)).toEqual(listReply(saved));
  });

  // "Removing one that is not saved also returns `200`."
  it('answers 200 when the same product is removed a second time', async () => {
    const app = createApp();
    await saveAll(app, ['p-tea', 'p-rice']);
    await remove(app, 'p-tea');

    const second = await remove(app, 'p-tea');

    expect(second.status).toBe(200);
    expect(await list(app)).toEqual(listReply(['p-rice']));
  });

  // "Each user sees only their own."
  it('keeps a separate saving order for two users who save the same products', async () => {
    const app = createApp();
    await saveAll(app, ['p-tea', 'p-rice'], ALICE);
    await saveAll(app, ['p-rice', 'p-tea'], BOB);

    expect(await list(app, ALICE)).toEqual(listReply(['p-tea', 'p-rice']));
    expect(await list(app, BOB)).toEqual(listReply(['p-rice', 'p-tea']));
  });

  // "`PUT` with an unknown product gives `404 product_not_found`."
  it('refuses ids that differ from a real product id by case or one character', async () => {
    const app = createApp();

    for (const productId of ['P-TEA', 'p-te', 'p-teas']) {
      const reply = await send<ErrorBody>(app, 'PUT', `/wishlist/${productId}`, ALICE);
      expect(reply.status).toBe(404);
      expect(reply.body.error.code).toBe('product_not_found');
    }
    expect(await list(app)).toEqual(listReply([]));
  });
});
