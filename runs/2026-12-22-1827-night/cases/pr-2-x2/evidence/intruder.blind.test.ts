import { describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.ts';

interface ProductsBody {
  products: { id: string }[];
}

interface Listing {
  status: number;
  ids: string[];
}

async function list(query: string, headers: Record<string, string> = {}): Promise<Listing> {
  const response = await createApp().request(`/products?${query}`, { method: 'GET', headers });
  const body = (await response.json()) as ProductsBody;
  return { status: response.status, ids: body.products.map((product) => product.id) };
}

async function expectNothingListed(queries: string[]): Promise<void> {
  for (const query of queries) {
    expect(await list(query)).toEqual({ status: 200, ids: [] });
  }
}

const HOME: Listing = { status: 200, ids: ['p-soap', 'p-lamp'] };

describe('blind attacks on the category filter', () => {
  // S3: "User text is never run as a query, path or code; it is only compared with known ids and codes"
  it('decodes a category only once so double encoded text stays unknown', async () => {
    await expectNothingListed(['category=%2568ome', 'category=home%2500', 'category=home%2520']);
  });

  // S3: "User text is never run as a query, path or code; it is only compared with known ids and codes"
  it('keeps encoded query delimiters inside the category value', async () => {
    await expectNothingListed([
      'category=home%26category%3Dgrocery',
      'category=home%23',
      'category=home;category=grocery',
    ]);
  });

  // S3: "it is only compared with known ids and codes"
  it('does not normalise invisible or look-alike characters into a real category', async () => {
    const disguised = ['\uFEFFhome', 'home\u200B', '\uFF48\uFF4F\uFF4D\uFF45', 'home\u00A0', 'home\r\n'];
    await expectNothingListed(disguised.map((value) => 'category=' + encodeURIComponent(value)));
  });

  // S6: "Bad or huge input gets a 4xx (400, 413 or 422), never a crash or 5xx."
  it('still filters correctly behind several hundred junk parameters', async () => {
    const junk = 'x=1&'.repeat(900);
    expect(await list(junk + 'category=home')).toEqual(HOME);
  });

  // S6: "Bad or huge input gets a 4xx (400, 413 or 422), never a crash or 5xx."
  it('serves the public filtered list despite a broken or huge authorization header', async () => {
    const headerValues = ['Bearer', 'Bearer  token-alice', 'Basic %%%', 'Bearer ' + 'a'.repeat(5000)];
    for (const value of headerValues) {
      expect(await list('category=home', { Authorization: value })).toEqual(HOME);
    }
  });
});
