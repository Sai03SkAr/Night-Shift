import { describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.ts';

type App = ReturnType<typeof createApp>;

interface Reply<T> {
  status: number;
  body: T;
}

interface CartBody {
  lines: { productId: string; quantity: number; linePaise: number }[];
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

describe('import style and request helpers', () => {
  it('reads the cart of a signed-in customer', async () => {
    const app = createApp();
    const added = await send<CartBody>(app, 'POST', '/cart/items', 'token-alice', { productId: 'p-pen', quantity: 3 });
    expect(added.status).toBe(200);
    const cart = await send<CartBody>(app, 'GET', '/cart', 'token-alice');
    expect(cart.status).toBe(200);
    expect(cart.body.lines).toEqual([{ productId: 'p-pen', name: 'Gel Pen', quantity: 3, unitPaise: 2000, linePaise: 6000 }]);
    expect(cart.body.totalPaise).toBe(6000);
  });

  it('answers a missing token with an error code', async () => {
    const reply = await send<ErrorBody>(createApp(), 'GET', '/cart');
    expect(reply.status).toBe(401);
    expect(reply.body.error.code).toBe('unauthenticated');
  });

  it('uses a fixed clock when the app is given one', async () => {
    const app = createApp({ now: () => new Date('2026-03-04T05:06:07.000Z') });
    await send(app, 'POST', '/cart/items', 'token-bob', { productId: 'p-soap', quantity: 1 });
    const order = await send<{ createdAt: string }>(app, 'POST', '/orders', 'token-bob');
    expect(order.status).toBe(201);
    expect(order.body.createdAt).toBe('2026-03-04T05:06:07.000Z');
  });
});
