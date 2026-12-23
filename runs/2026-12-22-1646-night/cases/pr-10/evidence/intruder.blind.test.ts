import { describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.ts';

type App = ReturnType<typeof createApp>;

interface Outcome {
  status: number;
  code: string | undefined;
}

const REPORT = '/admin/reports/low-stock';
const ADMIN = 'Bearer token-admin';
const FORBIDDEN: Outcome = { status: 403, code: 'forbidden' };
const UNAUTHENTICATED: Outcome = { status: 401, code: 'unauthenticated' };
const INVALID: Outcome = { status: 422, code: 'invalid_input' };

function withThreshold(value: string): string {
  return REPORT + '?threshold=' + encodeURIComponent(value);
}

async function probe(app: App, path: string, authorization?: string): Promise<Outcome> {
  const headers: Record<string, string> = {};
  if (authorization !== undefined) headers['Authorization'] = authorization;
  const response = await app.request(path, { method: 'GET', headers });
  const body = (await response.json()) as { error?: { code: string } };
  return { status: response.status, code: body.error?.code };
}

async function expectAll(outcomes: Promise<Outcome>[], expected: Outcome): Promise<void> {
  const actual = await Promise.all(outcomes);
  expect(actual).toEqual(actual.map(() => expected));
}

describe('attacks on the low-stock report', () => {
  // S4: "Admin routes refuse non-admins with 403 (and unauthenticated callers with 401)."
  it('refuses customers who ask for the low-stock report, even when they claim to be admin', async () => {
    const app = createApp();
    const paths = [REPORT, withThreshold('1000'), REPORT + '?role=admin&userId=admin'];
    const attempts = paths.flatMap((path) => [
      probe(app, path, 'Bearer token-alice'),
      probe(app, path, 'Bearer token-bob'),
    ]);
    await expectAll(attempts, FORBIDDEN);
  });

  // S4: "Admin routes refuse non-admins with 403 (and unauthenticated callers with 401)."
  it('refuses the low-stock report to missing, malformed and unknown tokens', async () => {
    const app = createApp();
    const headers = [
      undefined,
      'token-admin',
      'Basic token-admin',
      'Bearer  token-admin',
      'Bearer token-admin token-alice',
      'Bearer TOKEN-ADMIN',
      'Bearer constructor',
      'Bearer __proto__',
    ];
    await expectAll(
      headers.map((header) => probe(app, withThreshold('1000'), header)),
      UNAUTHENTICATED,
    );
  });

  // S4: "Admin routes refuse non-admins with 403 (and unauthenticated callers with 401)."
  it('checks who is calling before it looks at a bad threshold', async () => {
    const app = createApp();
    const path = withThreshold('not-a-number');
    await expectAll([probe(app, path, 'Bearer token-alice')], FORBIDDEN);
    await expectAll([probe(app, path)], UNAUTHENTICATED);
  });

  // S6: "Bad or huge input gets a 4xx (400, 413 or 422), never a crash or 5xx."
  it('rejects out-of-range, non-integer and huge thresholds as invalid input', async () => {
    const app = createApp();
    const values = ['-1', '1001', '1.5', '', 'ten', 'NaN', 'Infinity', '10abc', '9'.repeat(4000), 'a'.repeat(4000)];
    await expectAll(
      values.map((value) => probe(app, withThreshold(value), ADMIN)),
      INVALID,
    );
  });

  // S3: "User text is never run as a query, path or code; it is only compared with known ids and codes, and unknown values give 404 or 422."
  it('treats a threshold that looks like code, a query or a path as invalid input', async () => {
    const app = createApp();
    const values = [
      '10 OR 1=1',
      '500+500',
      'process.exit(1)',
      '(()=>1000)()',
      '../../products',
      '10&category=home',
      '{"$gt":0}',
      '__proto__',
    ];
    await expectAll(
      values.map((value) => probe(app, withThreshold(value), ADMIN)),
      INVALID,
    );
  });
});
