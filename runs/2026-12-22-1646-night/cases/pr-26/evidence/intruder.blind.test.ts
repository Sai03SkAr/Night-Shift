import { describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.ts';

type App = ReturnType<typeof createApp>;

interface Outcome {
  status: number;
  code: string | undefined;
}

const REPORT = '/admin/reports/top-products';
const FORBIDDEN: Outcome = { status: 403, code: 'forbidden' };
const UNAUTHENTICATED: Outcome = { status: 401, code: 'unauthenticated' };
const INVALID: Outcome = { status: 422, code: 'invalid_input' };

async function getReport(app: App, query: string, authorization?: string): Promise<Outcome> {
  const headers: Record<string, string> = {};
  if (authorization !== undefined) headers['Authorization'] = authorization;
  const response = await app.request(REPORT + query, { method: 'GET', headers });
  const body = (await response.json()) as { error?: { code: string } };
  return { status: response.status, code: body.error?.code };
}

function limitQuery(value: string): string {
  return '?limit=' + encodeURIComponent(value);
}

async function expectAdminRejects(values: string[]): Promise<void> {
  const app = createApp();
  for (const value of values) {
    const outcome = await getReport(app, limitQuery(value), 'Bearer token-admin');
    expect(outcome, value.slice(0, 40)).toEqual(INVALID);
  }
}

describe('attacks on the best-sellers report', () => {
  // S4: "Admin routes refuse non-admins with 403 (and unauthenticated callers with 401)."
  it('refuses signed-in customers who ask for the best-sellers report', async () => {
    const app = createApp();
    for (const token of ['token-alice', 'token-bob']) {
      for (const query of ['', '?limit=20', '?role=admin&userId=admin']) {
        expect(await getReport(app, query, 'Bearer ' + token), token + query).toEqual(FORBIDDEN);
      }
    }
  });

  // S4: "Admin routes refuse non-admins with 403 (and unauthenticated callers with 401)."
  it('refuses missing, malformed and unknown credentials on the best-sellers report', async () => {
    const app = createApp();
    const attempts = [
      undefined,
      'token-admin',
      'Basic token-admin',
      'Bearer  token-admin',
      'Bearer TOKEN-ADMIN',
      'Bearer token-admin-x',
      'Bearer admin',
      'Bearer __proto__',
      'Bearer constructor',
    ];
    for (const authorization of attempts) {
      expect(await getReport(app, '', authorization), String(authorization)).toEqual(UNAUTHENTICATED);
    }
  });

  // S4: "Admin routes refuse non-admins with 403 (and unauthenticated callers with 401)."
  it('checks who is calling the report before it looks at a bad limit', async () => {
    const app = createApp();
    for (const value of ['0', '21', 'abc', '9'.repeat(2000)]) {
      const query = limitQuery(value);
      expect(await getReport(app, query, 'Bearer token-alice')).toEqual(FORBIDDEN);
      expect(await getReport(app, query)).toEqual(UNAUTHENTICATED);
    }
  });

  // S6: "Bad or huge input gets a 4xx (400, 413 or 422), never a crash or 5xx."
  it('rejects out-of-range, non-integer and huge report limits', async () => {
    await expectAdminRejects(['', '0', '-1', '21', '1000000', '1.5', 'abc', 'NaN', 'Infinity', '9'.repeat(4000)]);
  });

  // S3: "User text is never run as a query, path or code; it is only compared with known ids and codes, and unknown values give 404 or 422."
  it('treats a report limit that looks like code, a path or a query as invalid', async () => {
    await expectAdminRejects([
      '10+10',
      '5;process.exit(1)',
      '1 OR 1=1',
      '../../orders',
      '__proto__',
      'constructor',
      '{"$gt":0}',
      '5&role=admin',
    ]);
  });
});
