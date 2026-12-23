import { describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.ts';

type App = ReturnType<typeof createApp>;

interface Body {
  id?: string;
  status?: string;
  stock?: number;
  error?: { code: string };
}

interface Reply {
  status: number;
  body: Body;
}

interface Extra {
  raw?: string;
  headers?: Record<string, string>;
}

async function send(app: App, method: string, path: string, token: string, extra: Extra = {}): Promise<Reply> {
  const headers: Record<string, string> = { Authorization: `Bearer ${token}`, ...extra.headers };
  if (extra.raw !== undefined) headers['Content-Type'] = 'application/json';
  const response = await app.request(path, { method, headers, body: extra.raw });
  return { status: response.status, body: (await response.json()) as Body };
}

async function placeOrder(app: App, token: string, orderBody: Record<string, unknown> = {}): Promise<string> {
  const item = JSON.stringify({ productId: 'p-tea', quantity: 3 });
  const added = await send(app, 'POST', '/cart/items', token, { raw: item });
  expect(added.status).toBe(200);
  const order = await send(app, 'POST', '/orders', token, { raw: JSON.stringify(orderBody) });
  expect(order.status).toBe(201);
  return order.body.id ?? '';
}

async function teaStock(app: App): Promise<number | undefined> {
  return (await send(app, 'GET', '/products/p-tea', 'token-alice')).body.stock;
}

async function orderStatus(app: App, id: string): Promise<string | undefined> {
  return (await send(app, 'GET', `/orders/${id}`, 'token-admin')).body.status;
}

function expectError(reply: Reply, status: number, code: string): void {
  expect(reply.status).toBe(status);
  expect(reply.body.error?.code).toBe(code);
}

describe('blind attacks on order cancellation', () => {
  // S1 (closest promise): "A customer can read or change only their own orders, cart and account" - a double restore would let a customer change shared shop stock.
  it('restores stock only once when two cancellations and a refund of one order race each other', async () => {
    const app = createApp();
    const id = await placeOrder(app, 'token-alice');
    const raw = JSON.stringify({ reason: 'race' });

    const replies = await Promise.all([
      send(app, 'POST', `/orders/${id}/cancel`, 'token-alice', { raw }),
      send(app, 'POST', `/orders/${id}/cancel`, 'token-admin', { raw }),
      send(app, 'POST', `/orders/${id}/refund`, 'token-alice', { raw }),
    ]);

    const refused = replies.filter((reply) => reply.status !== 200);
    expect(refused).toHaveLength(2);
    for (const reply of refused) expectError(reply, 409, 'not_cancellable');
    expect(await teaStock(app)).toBe(40);
  });

  // S2 (closest promise): "Prices, totals and discounts are never taken from the client" - the same must hold for the server-stamped time that decides the cancel window.
  it('keeps the cancel window on the server clock despite forged times at checkout and at cancellation', async () => {
    let time = Date.parse('2026-05-06T10:00:00.000Z');
    const app = createApp({ now: () => new Date(time) });
    const forged = '2026-05-06T10:30:00.000Z';
    const id = await placeOrder(app, 'token-alice', { createdAt: forged, status: 'placed' });
    time += 31 * 60 * 1000;

    const reply = await send(app, 'POST', `/orders/${id}/cancel?now=${forged}&createdAt=${forged}`, 'token-alice', {
      raw: JSON.stringify({ createdAt: forged, now: forged }),
      headers: { Date: 'Wed, 06 May 2026 10:00:00 GMT', 'X-Request-Time': forged },
    });

    expectError(reply, 409, 'cancel_window_closed');
    expect(await orderStatus(app, id)).toBe('placed');
    expect(await teaStock(app)).toBe(37);
  });

  // S4: "Admin routes refuse non-admins with 403 (and unauthenticated callers with 401)."
  it('gains no admin rights from prototype keys smuggled in a cancellation body', async () => {
    const app = createApp();
    const own = await placeOrder(app, 'token-alice');
    const other = await placeOrder(app, 'token-bob');
    const raw = '{"__proto__":{"role":"admin"},"constructor":{"prototype":{"role":"admin"}}}';

    const cancelled = await send(app, 'POST', `/orders/${own}/cancel`, 'token-alice', { raw });
    expect(cancelled.status).toBe(200);

    expectError(await send(app, 'GET', '/admin/reports/sales', 'token-alice'), 403, 'forbidden');
    expectError(await send(app, 'POST', `/orders/${other}/cancel`, 'token-alice', { raw }), 404, 'not_found');
    expect(await orderStatus(app, other)).toBe('placed');
  });

  // S1: "A customer can read or change only their own orders, cart and account"
  it('turns away prototype named tokens on cancel before looking at a broken or huge body', async () => {
    const app = createApp();
    const id = await placeOrder(app, 'token-alice');
    const bodies = ['{', JSON.stringify({ note: 'x'.repeat(10_001) })];

    for (const token of ['__proto__', 'constructor', 'toString', 'hasOwnProperty']) {
      for (const raw of bodies) {
        expectError(await send(app, 'POST', `/orders/${id}/cancel`, token, { raw }), 401, 'unauthenticated');
      }
    }

    expect(await orderStatus(app, id)).toBe('placed');
    expect(await teaStock(app)).toBe(37);
  });
});
