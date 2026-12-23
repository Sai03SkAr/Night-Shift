import { describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.ts';

type App = ReturnType<typeof createApp>;

interface ListBody {
  products?: { id: string; category: string }[];
  error?: { code: string };
}

interface Reply {
  status: number;
  body: ListBody;
}

const HOME_IDS = ['p-soap', 'p-lamp'];
const ALL_IDS = ['p-tea', 'p-rice', 'p-soap', 'p-lamp', 'p-book', 'p-pen'];

async function browse(app: App, query: string): Promise<Reply> {
  const response = await app.request('/products' + query);
  return { status: response.status, body: (await response.json()) as ListBody };
}

function idsOf(reply: Reply): string[] | undefined {
  return reply.body.products?.map((product) => product.id);
}

function expectList(reply: Reply, ids: string[]): void {
  expect(reply.status).toBe(200);
  expect(idsOf(reply)).toEqual(ids);
}

describe('blind attacks on the category filter', () => {
  // S3: "User text is never run as a query, path or code; it is only compared with known ids and codes, and unknown values give 404 or 422."
  it('ignores prototype shaped parameter names and leaves later listings unpolluted', async () => {
    const app = createApp();
    const names = [
      '__proto__[category]=grocery',
      'constructor[prototype][category]=grocery',
      '__proto__=grocery',
      'toString=grocery',
      'hasOwnProperty=grocery',
    ].join('&');

    expectList(await browse(app, '?' + names + '&category=home'), HOME_IDS);
    expectList(await browse(app, '?' + names), ALL_IDS);
    expectList(await browse(app, ''), ALL_IDS);
  });

  // S3: "User text is never run as a query, path or code; it is only compared with known ids and codes, and unknown values give 404 or 422."
  it('never combines two conflicting category values into a wider listing', async () => {
    const app = createApp();
    const queries = ['?category=home&category=grocery', '?category=grocery&category=home', '?category=&category=home'];

    for (const query of queries) {
      const reply = await browse(app, query);
      const categories = new Set(reply.body.products?.map((product) => product.category));
      expect([200, 422]).toContain(reply.status);
      expect(reply.body.error?.code).toBe(reply.status === 422 ? 'invalid_input' : undefined);
      expect(categories.size).toBeLessThanOrEqual(1);
    }
  });

  // S6: "Bad or huge input gets a 4xx (400, 413 or 422), never a crash or 5xx."
  it('survives broken percent encoding in parameter names next to a real category', async () => {
    const app = createApp();
    const queries = ['?%=1&category=home', '?%E0%A4%A=1&category=home', '?category=home&%ZZ', '?category%=grocery&category=home'];

    for (const query of queries) {
      expectList(await browse(app, query), HOME_IDS);
    }
  });

  // S6: "Bad or huge input gets a 4xx (400, 413 or 422), never a crash or 5xx."
  it('refuses an empty category even when the parameter name is percent encoded', async () => {
    const reply = await browse(createApp(), '?%63ategory=');

    expect(reply.status).toBe(422);
    expect(reply.body.error?.code).toBe('invalid_input');
  });
});
