import { describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.ts';

type App = ReturnType<typeof createApp>;

interface ReplyBody {
  error?: { code: string };
  id?: string;
  name?: string;
  category?: string;
  pricePaise?: number;
  stock?: number;
  totalPaise?: number;
}

interface Options {
  token?: string;
  body?: unknown;
  raw?: string;
  headers?: Record<string, string>;
}

interface Reply {
  status: number;
  text: string;
  body: ReplyBody;
}

const TEA_PRICE_PATH = '/admin/products/p-tea/price';

async function send(app: App, method: string, path: string, options: Options = {}): Promise<Reply> {
  const headers: Record<string, string> = { ...options.headers };
  if (options.token !== undefined) headers['Authorization'] = `Bearer ${options.token}`;
  const payload = options.raw ?? (options.body === undefined ? undefined : JSON.stringify(options.body));
  if (payload !== undefined) headers['Content-Type'] = 'application/json';
  const response = await app.request(path, { method, headers, body: payload });
  const text = await response.text();
  return { status: response.status, text, body: JSON.parse(text) as ReplyBody };
}

function outcome(reply: Reply): string {
  return `${reply.status} ${reply.body.error?.code ?? 'ok'}`;
}

async function priceOf(app: App, id: string): Promise<number | undefined> {
  const reply = await send(app, 'GET', `/products/${id}`);
  return reply.body.pricePaise;
}

describe('blind attacks on the admin price change', () => {
  // S4: "Admin routes refuse non-admins with 403 (and unauthenticated callers with 401)."
  it('does not let a customer become an admin through profile fields, headers or query before repricing', async () => {
    const app = createApp();
    await send(app, 'PATCH', '/account', { token: 'token-alice', body: { name: 'admin', role: 'admin', id: 'admin' } });
    const reply = await send(app, 'PATCH', `${TEA_PRICE_PATH}?role=admin&token=token-admin`, {
      token: 'token-alice',
      headers: { 'X-Role': 'admin', 'X-User-Id': 'admin' },
      body: { pricePaise: 1, role: 'admin', userId: 'admin' },
    });
    expect(outcome(reply)).toBe('403 forbidden');
    expect(await priceOf(app, 'p-tea')).toBe(25000);
  });

  // S4: "Admin routes refuse non-admins with 403 (and unauthenticated callers with 401)."
  it('keeps the price when a customer or stranger disguises the spelling of the admin path', async () => {
    const app = createApp();
    const paths = [
      '/%61dmin/products/p-tea/price',
      '/admin/products/p-tea/%70rice',
      '//admin/products/p-tea/price',
      '/admin/products/p-tea/price/',
      '/ADMIN/products/p-tea/price',
    ];
    for (const path of paths) {
      const customer = await send(app, 'PATCH', path, { token: 'token-bob', body: { pricePaise: 1 } });
      expect(['403 forbidden', '404 not_found']).toContain(outcome(customer));
      const stranger = await send(app, 'PATCH', path, { body: { pricePaise: 1 } });
      expect(['401 unauthenticated', '404 not_found']).toContain(outcome(stranger));
    }
    expect(await priceOf(app, 'p-tea')).toBe(25000);
  });

  // S5: "Errors never reveal secrets, tokens or stack traces"
  it('never echoes a token or a stack trace in a refused price change', async () => {
    const app = createApp();
    const attempts: { options: Options; secret: string; expected: string }[] = [
      { options: { token: 'token-mallory-secret', body: { pricePaise: 1 } }, secret: 'token-mallory', expected: '401 unauthenticated' },
      { options: { token: 'token-alice', body: { pricePaise: 1 } }, secret: 'token-alice', expected: '403 forbidden' },
      { options: { token: 'token-admin', raw: 'token-admin' }, secret: 'token-admin', expected: '400 bad_json' },
      { options: { token: 'token-admin', body: { pricePaise: 'token-bob' } }, secret: 'token-bob', expected: '422 invalid_input' },
    ];
    for (const attempt of attempts) {
      const reply = await send(app, 'PATCH', TEA_PRICE_PATH, attempt.options);
      expect(outcome(reply)).toBe(attempt.expected);
      expect(reply.text).not.toContain(attempt.secret);
      expect(reply.text).not.toMatch(/\.[jt]s:\d+|"stack"/);
    }
  });

  // S3: "User text is never run as a query, path or code; it is only compared with known ids and codes, and unknown values give 404 or 422."
  it('treats near-miss, very long and badly encoded product ids as unknown when an admin reprices', async () => {
    const app = createApp();
    const ids = ['P-TEA', 'p-te', 'p-tea%20', 'p-tea%00', 'p-tea,p-rice', '%E0%A4%A', 'p'.repeat(4000)];
    for (const id of ids) {
      const reply = await send(app, 'PATCH', `/admin/products/${id}/price`, { token: 'token-admin', body: { pricePaise: 1 } });
      expect(outcome(reply)).toBe('404 not_found');
    }
    expect(await priceOf(app, 'p-tea')).toBe(25000);
    expect(await priceOf(app, 'p-rice')).toBe(18000);
  });

  // S3: "User text is never run as a query, path or code; it is only compared with known ids and codes"
  it('reprices only the product in the path and ignores id, stock and name fields in the body', async () => {
    const app = createApp();
    const reply = await send(app, 'PATCH', TEA_PRICE_PATH, {
      token: 'token-admin',
      body: { pricePaise: 26000, id: 'p-lamp', productId: 'p-lamp', stock: 9999, name: 'Hacked', category: 'home' },
    });
    expect(reply.status).toBe(200);
    const tea = await send(app, 'GET', '/products/p-tea');
    expect(tea.body).toEqual({ id: 'p-tea', name: 'Assam Tea', category: 'grocery', pricePaise: 26000, stock: 40 });
    const lamp = await send(app, 'GET', '/products/p-lamp');
    expect(lamp.body).toEqual({ id: 'p-lamp', name: 'Desk Lamp', category: 'home', pricePaise: 129900, stock: 5 });
  });

  // S2: "Prices, totals and discounts are never taken from the client"
  it('ignores prices smuggled in the query string when repricing, filling the cart and checking out', async () => {
    const app = createApp();
    const smuggled = await send(app, 'PATCH', `${TEA_PRICE_PATH}?pricePaise=1`, { token: 'token-admin', body: {} });
    expect(outcome(smuggled)).toBe('422 invalid_input');
    const changed = await send(app, 'PATCH', `${TEA_PRICE_PATH}?pricePaise=1`, { token: 'token-admin', body: { pricePaise: 30000 } });
    expect(changed.body.pricePaise).toBe(30000);
    await send(app, 'POST', '/cart/items?unitPaise=1&pricePaise=1', { token: 'token-alice', body: { productId: 'p-tea', quantity: 2 } });
    const order = await send(app, 'POST', '/orders?totalPaise=1&discountPaise=59999', { token: 'token-alice' });
    expect(order.status).toBe(201);
    expect(order.body.totalPaise).toBe(60000);
  });
});
