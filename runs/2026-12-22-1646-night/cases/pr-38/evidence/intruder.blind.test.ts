import { describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.ts';

type App = ReturnType<typeof createApp>;

interface Outcome {
  status: number;
  code: string | undefined;
}

const SALES = '/admin/reports/sales';
const VALID_RANGE = 'from=2026-01-01&to=2026-01-31';
const UNAUTHENTICATED: Outcome = { status: 401, code: 'unauthenticated' };
const FORBIDDEN: Outcome = { status: 403, code: 'forbidden' };
const INVALID_INPUT: Outcome = { status: 422, code: 'invalid_input' };

async function askSales(app: App, query: string, token?: string): Promise<Outcome> {
  const headers: Record<string, string> = {};
  if (token !== undefined) headers['Authorization'] = `Bearer ${token}`;
  const response = await app.request(`${SALES}?${query}`, { headers });
  const body = JSON.parse(await response.text()) as { error?: { code: string } };
  return { status: response.status, code: body.error?.code };
}

async function expectAll(queries: string[], token: string | undefined, expected: Outcome): Promise<void> {
  const app = createApp();
  for (const query of queries) {
    expect(await askSales(app, query, token), query.slice(0, 80)).toEqual(expected);
  }
}

function asFromAndTo(values: string[]): string[] {
  return values.flatMap((value) => {
    const encoded = encodeURIComponent(value);
    return [`from=${encoded}`, `to=${encoded}`];
  });
}

describe('attacks on the sales report date range', () => {
  // S4: "Admin routes refuse non-admins with 403 (and unauthenticated callers with 401)."
  it('refuses a customer who asks for a dated sales report', async () => {
    const queries = [VALID_RANGE, 'from=2026-01-01', 'to=2026-01-31'];
    await expectAll(queries, 'token-alice', FORBIDDEN);
    await expectAll(queries, 'token-bob', FORBIDDEN);
  });

  // S4: "Admin routes refuse non-admins with 403 (and unauthenticated callers with 401)."
  it('refuses a missing or malformed token on a dated sales report', async () => {
    const queries = [VALID_RANGE, 'from=2026-02-30'];
    for (const token of [undefined, 'not-a-token', ' token-admin', 'TOKEN-ADMIN', 'constructor']) {
      await expectAll(queries, token, UNAUTHENTICATED);
    }
  });

  // S4: "Admin routes refuse non-admins with 403 (and unauthenticated callers with 401)."
  it('checks the role before telling a customer anything about bad dates', async () => {
    const queries = ['from=2026-02-30', 'to=banana', 'from=2026-13-01', 'from=2026-01-31&to=2026-01-01'];
    await expectAll(queries, 'token-alice', FORBIDDEN);
  });

  // S3: "User text is never run as a query, path or code; it is only compared with known ids and codes, and unknown values give 404 or 422."
  it('rejects query, path and code shaped text given as a report date', async () => {
    const values = [
      "2026-01-01' OR '1'='1",
      '../../etc/passwd',
      '2026-01-01/../../orders',
      'process.exit(1)',
      '__proto__',
      '2026-01-01T00:00:00.000Z',
      '2026-01-01\n',
      '2026-01-01\u0000',
    ];
    await expectAll(asFromAndTo(values), 'token-admin', INVALID_INPUT);
  });

  // S6: "Bad or huge input gets a 4xx (400, 413 or 422), never a crash or 5xx."
  it('answers impossible calendar dates with invalid input instead of crashing', async () => {
    const values = ['2026-13-01', '2026-00-10', '2026-01-00', '2026-02-30', '2025-02-29', '9999-99-99', '+275760-09-14', ''];
    await expectAll(asFromAndTo(values), 'token-admin', INVALID_INPUT);
  });

  // S6: "Bad or huge input gets a 4xx (400, 413 or 422), never a crash or 5xx."
  it('answers report dates thousands of characters long with invalid input', async () => {
    const values = ['x'.repeat(4000), '9'.repeat(4000), '2026-01-01'.repeat(300)];
    await expectAll(asFromAndTo(values), 'token-admin', INVALID_INPUT);
  });
});
