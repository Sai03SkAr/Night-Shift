import { describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.ts';

type App = ReturnType<typeof createApp>;

interface Outcome {
  status: number;
  code: string | undefined;
}

interface ReplyBody {
  error?: { code?: string };
}

const ROUTE = '/admin/reports/low-stock';
const FORBIDDEN: Outcome = { status: 403, code: 'forbidden' };
const UNAUTHENTICATED: Outcome = { status: 401, code: 'unauthenticated' };
const INVALID_INPUT: Outcome = { status: 422, code: 'invalid_input' };

async function report(app: App, query: string, authorization?: string): Promise<Outcome> {
  const headers: Record<string, string> = {};
  if (authorization !== undefined) headers['Authorization'] = authorization;
  const response = await app.request(ROUTE + query, { method: 'GET', headers });
  const body = (await response.json()) as ReplyBody;
  return { status: response.status, code: body.error?.code };
}

async function expectAdminRefusal(queries: string[]): Promise<void> {
  const app = createApp();
  for (const query of queries) {
    const outcome = await report(app, query, 'Bearer token-admin');
    expect(outcome, query.slice(0, 80)).toEqual(INVALID_INPUT);
  }
}

describe('blind attacks on the low-stock report', () => {
  // S4: "Admin routes refuse non-admins with 403 (and unauthenticated callers with 401)."
  it('refuses customers the low-stock report, whatever the query claims', async () => {
    const app = createApp();
    const queries = ['', '?threshold=1000', '?threshold=abc', '?role=admin&userId=admin'];
    for (const token of ['Bearer token-alice', 'Bearer token-bob']) {
      for (const query of queries) {
        expect(await report(app, query, token), token + query).toEqual(FORBIDDEN);
      }
    }
  });

  // S4: "Admin routes refuse non-admins with 403 (and unauthenticated callers with 401)."
  it('refuses the low-stock report to callers with a missing or malformed token', async () => {
    const app = createApp();
    const headers = [
      undefined,
      'token-admin',
      'Basic token-admin',
      'Bearer',
      'Bearer  token-admin',
      'Bearer token-admin-x',
      'Bearer TOKEN-ADMIN',
      'Bearer __proto__',
      'Bearer constructor',
    ];
    for (const header of headers) {
      for (const query of ['?threshold=1000', '?threshold=abc']) {
        expect(await report(app, query, header), String(header) + query).toEqual(UNAUTHENTICATED);
      }
    }
  });

  // S6: "Bad or huge input gets a 4xx (400, 413 or 422), never a crash or 5xx."
  it('rejects out-of-range, non-integer and huge thresholds as invalid input', async () => {
    await expectAdminRefusal([
      '?threshold=',
      '?threshold=-1',
      '?threshold=1001',
      '?threshold=1.5',
      '?threshold=abc',
      '?threshold=NaN',
      '?threshold=Infinity',
      '?threshold=1e9',
      '?threshold=' + '9'.repeat(4000),
      '?threshold=' + 'a'.repeat(4000),
    ]);
  });

  // S3: "User text is never run as a query, path or code; it is only compared with known ids and codes, and unknown values give 404 or 422."
  it('rejects thresholds that look like code, queries or paths as invalid input', async () => {
    await expectAdminRefusal(
      [
        '1000 OR 1=1',
        '10;DROP TABLE products',
        '500+500',
        'process.exit(1)',
        '../../etc/passwd',
        '__proto__',
        'constructor',
        '{"$gt":0}',
      ].map((text) => '?threshold=' + encodeURIComponent(text)),
    );
  });
});
