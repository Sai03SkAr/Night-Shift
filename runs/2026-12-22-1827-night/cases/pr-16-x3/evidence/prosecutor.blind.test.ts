import { describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.ts';

type App = ReturnType<typeof createApp>;

interface Address {
  id: string;
  label: string;
  line1: string;
  city: string;
  pincode: string;
}

interface Body extends Partial<Address> {
  addresses?: Address[];
  error?: { code: string };
}

interface Reply {
  status: number;
  body: Body | null;
}

const PATH = '/account/addresses';
const HOME = { label: 'Home', line1: '12 MG Road', city: 'Pune', pincode: '411001' };
const WORK = { label: 'Work', line1: '4 Park Street', city: 'Kolkata', pincode: '700016' };

async function send(app: App, method: string, path: string, token: string, body?: unknown): Promise<Reply> {
  const headers: Record<string, string> = { Authorization: `Bearer ${token}` };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const response = await app.request(path, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  return { status: response.status, body: text === '' ? null : (JSON.parse(text) as Body) };
}

function add(app: App, token: string, address: unknown = HOME): Promise<Reply> {
  return send(app, 'POST', PATH, token, address);
}

function remove(app: App, token: string, id: string): Promise<Reply> {
  return send(app, 'DELETE', `${PATH}/${id}`, token);
}

async function list(app: App, token: string): Promise<Address[] | undefined> {
  const reply = await send(app, 'GET', PATH, token);
  expect(reply.status).toBe(200);
  return reply.body?.addresses;
}

describe('address book cross-examination', () => {
  // "A user can have at most 5 addresses."
  it('saves only five addresses when six are sent at the same time', async () => {
    const app = createApp();
    const replies = await Promise.all(Array.from({ length: 6 }, () => add(app, 'token-alice')));
    const statuses = replies.map((reply) => reply.status).sort((a, b) => a - b);
    expect(statuses).toEqual([201, 201, 201, 201, 201, 409]);
    expect(replies.find((reply) => reply.status === 409)?.body?.error?.code).toBe('address_limit');
    expect(await list(app, 'token-alice')).toHaveLength(5);
  });

  // "An unknown id, or another user's address, gives `404 not_found`."
  it('lets only one of two simultaneous deletes of the same address succeed', async () => {
    const app = createApp();
    await add(app, 'token-alice', HOME);
    const kept = await add(app, 'token-alice', WORK);
    const replies = await Promise.all([remove(app, 'token-alice', 'a-1'), remove(app, 'token-alice', 'a-1')]);
    const statuses = replies.map((reply) => reply.status).sort((a, b) => a - b);
    expect(statuses).toEqual([204, 404]);
    expect(replies.find((reply) => reply.status === 404)?.body?.error?.code).toBe('not_found');
    expect(await list(app, 'token-alice')).toEqual([kept.body]);
  });

  // "`GET /account/addresses` returns `200 { "addresses": [...] }`, only the caller's, oldest first."
  it('keeps the address list the same after the customer places and cancels an order', async () => {
    const app = createApp({ now: () => new Date('2026-03-04T05:06:07.000Z') });
    const first = await add(app, 'token-alice', HOME);
    await add(app, 'token-bob', HOME);
    const second = await add(app, 'token-alice', WORK);
    await send(app, 'POST', '/cart/items', 'token-alice', { productId: 'p-tea', quantity: 2 });
    const order = await send(app, 'POST', '/orders', 'token-alice');
    expect(order.status).toBe(201);
    expect(await list(app, 'token-alice')).toEqual([first.body, second.body]);
    const cancelled = await send(app, 'POST', '/orders/o-1/cancel', 'token-alice');
    expect(cancelled.status).toBe(200);
    expect(await list(app, 'token-alice')).toEqual([first.body, second.body]);
  });

  // "Ids are never reused."
  it('continues the id count after every address of every user has been deleted', async () => {
    const app = createApp();
    await add(app, 'token-alice');
    await add(app, 'token-bob');
    expect((await remove(app, 'token-alice', 'a-1')).status).toBe(204);
    expect((await remove(app, 'token-bob', 'a-2')).status).toBe(204);
    const next = await add(app, 'token-alice');
    expect(next.status).toBe(201);
    expect(next.body?.id).toBe('a-3');
  });

  // "`pincode` is a string of exactly 6 digits that does not start with 0."
  it('rejects six character pincodes that only look like numbers', async () => {
    const app = createApp();
    const lookalikes = ['1e5000', '+56000', '-56000', '56000.', '5600.1', '0x1234', '５６０００１', '५६०००१'];
    for (const pincode of lookalikes) {
      const reply = await add(app, 'token-alice', { ...HOME, pincode });
      expect(reply.status, pincode).toBe(422);
      expect(reply.body?.error?.code, pincode).toBe('invalid_input');
    }
    expect(await list(app, 'token-alice')).toEqual([]);
  });
});
