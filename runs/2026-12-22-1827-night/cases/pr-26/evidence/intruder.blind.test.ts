import { describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.ts';

type App = ReturnType<typeof createApp>;

interface Outcome {
  status: number;
  code: string | undefined;
}

interface ReplyBody {
  error?: { code: string };
}

const ROUTE = '/admin/reports/top-products';
const FORBIDDEN: Outcome = { status: 403, code: 'forbidden' };
const UNAUTHENTICATED: Outcome = { status: 401, code: 'unauthenticated' };
const INVALID: Outcome = { status: 422, code: 'invalid_input' };

async function get(app: App, path: string, authorization?: string): Promise<Outcome> {
  const headers: Record<string, string> = {};
  if (authorization !== undefined) headers['Authorization'] = authorization;
  const response = await app.request(path, { method: 'GET', headers });
  const body = JSON.parse(await response.text()) as ReplyBody;
  return { status: response.status, code: body.error?.code };
}

function withLimit(rawLimit: string): string {
  return `${ROUTE}?limit=${rawLimit}`;
}

async function expectAdminRefusals(rawLimits: string[]): Promise<void> {
  const app = createApp();
  for (const rawLimit of rawLimits) {
    const outcome = await get(app, withLimit(rawLimit), 'Bearer token-admin');
    expect(outcome, `limit=${rawLimit.slice(0, 40)}`).toEqual(INVALID);
  }
}

describe('attacks on the best-sellers report', () => {
  // S4: "Admin routes refuse non-admins with 403 (and unauthenticated callers with 401)."
  it('refuses customers the best-sellers report whatever limit they send', async () => {
    const app = createApp();
    for (const token of ['token-alice', 'token-bob']) {
      for (const path of [ROUTE, withLimit('20'), withLimit('0'), withLimit('abc')]) {
        expect(await get(app, path, `Bearer ${token}`), `${token} ${path}`).toEqual(FORBIDDEN);
      }
    }
  });

  // S4: "Admin routes refuse non-admins with 403 (and unauthenticated callers with 401)."
  it('refuses the best-sellers report to missing, malformed and unknown tokens', async () => {
    const app = createApp();
    const attempts = [
      undefined,
      '',
      'Bearer',
      'token-admin',
      'Basic token-admin',
      'Bearer  token-admin',
      'Bearer token-admin extra',
      'Bearer TOKEN-ADMIN',
      'Bearer constructor',
      'Bearer __proto__',
    ];
    for (const authorization of attempts) {
      expect(await get(app, ROUTE, authorization), String(authorization)).toEqual(UNAUTHENTICATED);
    }
    expect(await get(app, withLimit('abc'))).toEqual(UNAUTHENTICATED);
  });

  // S6: "Bad or huge input gets a 4xx (400, 413 or 422), never a crash or 5xx."
  it('rejects out-of-range, non-integer and huge limits on the best-sellers report', async () => {
    await expectAdminRefusals([
      '',
      '0',
      '21',
      '-1',
      '1.5',
      'NaN',
      'Infinity',
      '999999999999999999999999',
      '9'.repeat(4000),
      'a'.repeat(4000),
      '%E0%A4%A',
      '%00',
    ]);
  });

  // S3: "User text is never run as a query, path or code; it is only compared with known ids and codes, and unknown values give 404 or 422."
  it('treats code-like and path-like limit text on the best-sellers report as invalid', async () => {
    const payloads = ['__proto__', 'constructor', '1+1', '1;process.exit()', "1' OR '1'='1", '../../etc/passwd', '{{7*7}}'];
    await expectAdminRefusals(payloads.map((payload) => encodeURIComponent(payload)));
  });
});
