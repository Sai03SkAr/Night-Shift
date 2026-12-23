import { describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.ts';

type App = ReturnType<typeof createApp>;

interface CartBody {
  lines: { productId: string; quantity: number; unitPaise: number; linePaise: number }[];
  totalPaise: number;
}

interface ErrorBody {
  error: { code: string };
}

function authHeaders(token: string): Record<string, string> {
  return { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };
}

async function send(app: App, method: string, path: string, token: string, body?: unknown): Promise<Response> {
  return app.request(path, {
    method,
    headers: authHeaders(token),
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

async function addLine(app: App, token: string, productId: string, quantity: number): Promise<void> {
  const reply = await send(app, 'POST', '/cart/items', token, { productId, quantity });
  expect(reply.status).toBe(200);
}

async function readCart(app: App, token: string): Promise<CartBody> {
  const reply = await send(app, 'GET', '/cart', token);
  expect(reply.status).toBe(200);
  return (await reply.json()) as CartBody;
}

function quantities(cart: CartBody): [string, number][] {
  return cart.lines.map((line) => [line.productId, line.quantity]);
}

// A request body that is not delivered until release() is called.
function heldBody(text: string): { stream: ReadableStream<Uint8Array>; release: () => void } {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const stream = new ReadableStream<Uint8Array>({
    async pull(controller) {
      await gate;
      controller.enqueue(new TextEncoder().encode(text));
      controller.close();
    },
  });
  return { stream, release };
}

describe('attacks on changing the quantity of a cart line', () => {
  // S1: "A customer can read or change only their own orders, cart and account; other customers' orders answer 404, never 403."
  it('keeps each change in its own cart when another customer patches while a body is still arriving', async () => {
    const app = createApp();
    await addLine(app, 'token-alice', 'p-tea', 2);
    await addLine(app, 'token-bob', 'p-tea', 3);

    const held = heldBody(JSON.stringify({ quantity: 7 }));
    const init: RequestInit & { duplex: 'half' } = {
      method: 'PATCH',
      headers: authHeaders('token-alice'),
      body: held.stream,
      duplex: 'half',
    };
    const slow = app.request('/cart/items/p-tea', init);
    const quick = await send(app, 'PATCH', '/cart/items/p-tea', 'token-bob', { quantity: 9 });
    held.release();

    expect(quick.status).toBe(200);
    expect((await slow).status).toBe(200);
    expect(quantities(await readCart(app, 'token-alice'))).toEqual([['p-tea', 7]]);
    expect(quantities(await readCart(app, 'token-bob'))).toEqual([['p-tea', 9]]);
  });

  // S2: "Prices, totals and discounts are never taken from the client; they are recomputed on the server from seeded product prices and coupons."
  it('prices the line named in the path even when the body names a different product', async () => {
    const app = createApp();
    await addLine(app, 'token-alice', 'p-lamp', 1);
    await addLine(app, 'token-alice', 'p-pen', 1);

    const reply = await send(app, 'PATCH', '/cart/items/p-lamp', 'token-alice', {
      quantity: 3,
      productId: 'p-pen',
      id: 'p-pen',
      product: { id: 'p-pen', pricePaise: 1 },
    });

    expect(reply.status).toBe(200);
    const cart = await readCart(app, 'token-alice');
    expect(cart.lines).toMatchObject([
      { productId: 'p-lamp', quantity: 3, unitPaise: 129900, linePaise: 389700 },
      { productId: 'p-pen', quantity: 1, unitPaise: 2000, linePaise: 2000 },
    ]);
    expect(cart.totalPaise).toBe(391700);
  });

  // S6: "Bad or huge input gets a 4xx (400, 413 or 422), never a crash or 5xx."
  it('refuses an oversized quantity body that declares a tiny content length', async () => {
    const app = createApp();
    await addLine(app, 'token-alice', 'p-pen', 1);
    const body = JSON.stringify({ quantity: 2, note: 'x'.repeat(10_000) });

    const reply = await app.request('/cart/items/p-pen', {
      method: 'PATCH',
      headers: { ...authHeaders('token-alice'), 'Content-Length': '14' },
      body,
    });

    expect(reply.status).toBe(413);
    expect(((await reply.json()) as ErrorBody).error.code).toBe('payload_too_large');
    expect(quantities(await readCart(app, 'token-alice'))).toEqual([['p-pen', 1]]);
  });
});
