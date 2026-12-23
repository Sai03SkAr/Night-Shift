import { describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.ts';

interface Reply {
  status: number;
  body: {
    products?: { id: string }[];
    error?: { code: string };
  };
}

async function getProducts(query: string): Promise<Reply> {
  const response = await createApp().request(`/products?${query}`);
  const text = await response.text();
  return { status: response.status, body: JSON.parse(text) as Reply['body'] };
}

function searchFor(text: string): Promise<Reply> {
  return getProducts(`q=${encodeURIComponent(text)}`);
}

async function expectRejected(text: string): Promise<void> {
  const reply = await searchFor(text);
  expect(reply.status).toBe(422);
  expect(reply.body.error?.code).toBe('invalid_input');
}

async function expectNoMatch(text: string): Promise<void> {
  const reply = await searchFor(text);
  expect(reply.status).toBe(200);
  expect(reply.body.products).toEqual([]);
}

describe('attacks on product name search', () => {
  // S6: "Bad or huge input gets a 4xx (400, 413 or 422), never a crash or 5xx."
  it('refuses a search text of several thousand characters', async () => {
    await expectRejected('a'.repeat(4000));
  });

  // S6: "Bad or huge input gets a 4xx (400, 413 or 422), never a crash or 5xx."
  it('refuses a search text that is blank or one character too long', async () => {
    await expectRejected('   ');
    await expectRejected('a'.repeat(51));
  });

  // S3: "User text is never run as a query, path or code; it is only compared with known ids and codes, and unknown values give 404 or 422."
  it('treats regular expression syntax in the search text as plain characters', async () => {
    for (const text of ['.*', '^Assam', 'Tea|Rice', '(a+)+$', '[', '\\']) {
      await expectNoMatch(text);
    }
  });

  // S3: "User text is never run as a query, path or code; it is only compared with known ids and codes, and unknown values give 404 or 422."
  it('treats path, query and code shaped search text as plain characters', async () => {
    for (const text of ['../admin/reports/sales', "' OR '1'='1", '__proto__', 'constructor', '{{7*7}}']) {
      await expectNoMatch(text);
    }
  });

  // S6: "Bad or huge input gets a 4xx (400, 413 or 422), never a crash or 5xx."
  it('survives broken percent encoding and repeated search parameters without a server error', async () => {
    for (const query of ['q=%', 'q=%E0%A4%A', 'q=%ZZ', 'q=tea&q=rice', 'q[]=tea', 'q=%00']) {
      const reply = await getProducts(query);
      expect(reply.status).toBeLessThan(500);
    }
  });
});
