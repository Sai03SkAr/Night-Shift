import { describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.ts';

type App = ReturnType<typeof createApp>;

interface ListBody {
  products?: { id: string }[];
  error?: { code: string };
}

interface Reply {
  status: number;
  body: ListBody;
}

async function list(app: App, query: string): Promise<Reply> {
  const response = await app.request('/products?' + query);
  return { status: response.status, body: (await response.json()) as ListBody };
}

function idsOf(reply: Reply): string[] | undefined {
  return reply.body.products?.map((product) => product.id);
}

function expectNothingListedOrRefused(reply: Reply): void {
  expect([200, 400, 422]).toContain(reply.status);
  expect(reply.body.products ?? []).toEqual([]);
}

describe('blind attacks on sorting the product list', () => {
  // S6: "Bad or huge input gets a 4xx (400, 413 or 422), never a crash or 5xx."
  it('refuses an empty category even when a valid sort comes with it', async () => {
    const app = createApp();
    for (const query of ['category=&sort=price_asc', 'sort=price_desc&category=']) {
      const reply = await list(app, query);
      expect(reply.status).toBe(422);
      expect(reply.body.error?.code).toBe('invalid_input');
    }
  });

  // S3: "User text is never run as a query, path or code; it is only compared with known ids and codes, and unknown values give 404 or 422."
  it('lists nothing for categories named after built-in object properties when sorting', async () => {
    const app = createApp();
    for (const name of ['__proto__', 'constructor', 'toString', 'hasOwnProperty']) {
      const reply = await list(app, 'sort=price_asc&category=' + name);
      expect(reply.status).toBe(200);
      expect(reply.body.products).toEqual([]);
    }
  });

  // S3: "User text is never run as a query, path or code; it is only compared with known ids and codes, and unknown values give 404 or 422."
  it('keeps the requested sort when extra parameters try to pollute object prototypes', async () => {
    const app = createApp();
    const reply = await list(app, '__proto__[sort]=price_desc&constructor[prototype][category]=home&sort=price_asc');
    expect(reply.status).toBe(200);
    expect(idsOf(reply)).toEqual(['p-pen', 'p-soap', 'p-book', 'p-rice', 'p-tea', 'p-lamp']);
  });

  // S6: "Bad or huge input gets a 4xx (400, 413 or 422), never a crash or 5xx."
  it('survives a sort parameter repeated with conflicting values', async () => {
    const app = createApp();
    for (const query of ['sort=price_asc&sort=bogus', 'sort=bogus&sort=price_asc', 'sort=price_asc&sort=price_desc']) {
      const reply = await list(app, query);
      const outcome = [reply.status, reply.body.error?.code ?? 'listed'].join(' ');
      expect(['200 listed', '422 invalid_input']).toContain(outcome);
    }
  });

  // S6: "Bad or huge input gets a 4xx (400, 413 or 422), never a crash or 5xx."
  it('survives a several thousand character category combined with a sort', async () => {
    const reply = await list(createApp(), 'sort=price_desc&category=' + 'home'.repeat(1000));
    expectNothingListedOrRefused(reply);
  });

  // S6: "Bad or huge input gets a 4xx (400, 413 or 422), never a crash or 5xx."
  it('survives a category with broken percent encoding combined with a sort', async () => {
    const app = createApp();
    for (const category of ['%', '%zz', '%E0%A4%A', '%ff%fe', '%00']) {
      const reply = await list(app, 'sort=price_asc&category=' + category);
      expectNothingListedOrRefused(reply);
    }
  });
});
