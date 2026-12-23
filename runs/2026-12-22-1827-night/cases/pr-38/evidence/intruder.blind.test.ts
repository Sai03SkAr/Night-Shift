import { describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.ts';

type App = ReturnType<typeof createApp>;

interface ReplyBody {
  orders?: number;
  revenuePaise?: number;
  error?: { code: string };
}

const SALES = '/admin/reports/sales';
const ADMIN = 'Bearer token-admin';
const CUSTOMER = 'Bearer token-alice';

async function send(app: App, method: string, path: string, authorization?: string, body?: unknown) {
  const headers: Record<string, string> = {};
  if (authorization !== undefined) headers['Authorization'] = authorization;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const response = await app.request(path, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: response.status, body: JSON.parse(await response.text()) as ReplyBody };
}

// Sends each query to the sales report and checks that every one of them is refused the same way.
async function expectAllRefused(queries: string[], authorization: string | undefined, status: number, code: string) {
  const app = createApp();
  for (const query of queries) {
    const reply = await send(app, 'GET', SALES + query, authorization);
    expect({ query, status: reply.status, code: reply.body.error?.code }).toEqual({ query, status, code });
  }
}

function fromAndTo(values: string[]): string[] {
  return values.flatMap((value) => {
    const encoded = encodeURIComponent(value);
    return [`?from=${encoded}`, `?to=${encoded}`];
  });
}

const DATE_QUERIES = [
  '?from=2026-01-01&to=2026-01-31',
  '?from=2026-01-01',
  '?to=2026-01-31',
  '?from=2026-02-30',
  '?from=2026-02-01&to=2026-01-01',
];

describe('attacks on the sales report date range', () => {
  // S4: "Admin routes refuse non-admins with 403 (and unauthenticated callers with 401)."
  it('refuses a customer asking for a dated sales report, whether or not the dates are valid', async () => {
    await expectAllRefused(DATE_QUERIES, CUSTOMER, 403, 'forbidden');
  });

  // S4: "Admin routes refuse non-admins with 403 (and unauthenticated callers with 401)."
  it('refuses a missing or malformed token on a dated sales report', async () => {
    const credentials = [undefined, 'Bearer token-mallory', 'Bearer  token-admin', 'Basic token-admin', 'token-admin'];
    for (const authorization of credentials) {
      await expectAllRefused(DATE_QUERIES, authorization, 401, 'unauthenticated');
    }
  });

  // S6: "Bad or huge input gets a 4xx (400, 413 or 422), never a crash or 5xx."
  it('rejects impossible or badly formed report dates as invalid input', async () => {
    const values = [
      '2026-02-30',
      '2026-02-29',
      '2026-04-31',
      '2026-13-01',
      '2026-00-10',
      '2026-01-00',
      '2026-1-5',
      '20260105',
      '2026-01-05T00:00:00Z',
      '+002026-01-05',
      ' 2026-01-05',
      '2026-01-05\n',
      'Invalid Date',
    ];
    await expectAllRefused(fromAndTo(values), ADMIN, 422, 'invalid_input');
  });

  // S6: "Bad or huge input gets a 4xx (400, 413 or 422), never a crash or 5xx."
  it('rejects a report date that is thousands of characters long', async () => {
    const values = ['9'.repeat(4000), '2026-01-01'.repeat(400), '2026-01-01' + '0'.repeat(4000)];
    await expectAllRefused(fromAndTo(values), ADMIN, 422, 'invalid_input');
  });

  // S3: "User text is never run as a query, path or code; it is only compared with known ids and codes, and unknown values give 404 or 422."
  it('rejects report dates that look like paths, queries or code', async () => {
    const values = [
      '../../etc/passwd',
      "2026-01-01' OR '1'='1",
      '2026-01-01;DROP TABLE orders',
      '{"$gt":""}',
      'process.exit(1)',
      '__proto__',
      'constructor',
    ];
    await expectAllRefused(fromAndTo(values), ADMIN, 422, 'invalid_input');
  });

  // S2: "Prices, totals and discounts are never taken from the client; they are recomputed on the server from seeded product prices and coupons."
  it('ignores client supplied totals sent along with the report date range', async () => {
    const app = createApp({ now: () => new Date('2026-01-15T12:00:00.000Z') });
    await send(app, 'POST', '/cart/items', CUSTOMER, { productId: 'p-pen', quantity: 3 });
    const order = await send(app, 'POST', '/orders', CUSTOMER);
    expect(order.status).toBe(201);

    const tampered = '?from=2026-01-01&to=2026-01-31&orders=500&revenuePaise=999999999&totalPaise=1&pricePaise=1';
    const report = await send(app, 'GET', SALES + tampered, ADMIN);
    expect(report.status).toBe(200);
    expect(report.body).toEqual({ orders: 1, revenuePaise: 6000 });
  });
});
