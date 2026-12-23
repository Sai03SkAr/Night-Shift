import { describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.ts';

interface Product {
  id: string;
  category: string;
  pricePaise: number;
}

interface ListingBody {
  products?: Product[];
  error?: { code: string };
}

interface Reply {
  status: number;
  body: ListingBody;
}

async function getListing(query: string): Promise<Reply> {
  const response = await createApp().request(`/products?${query}`);
  const text = await response.text();
  return { status: response.status, body: JSON.parse(text) as ListingBody };
}

async function expectInvalidInput(query: string): Promise<void> {
  const reply = await getListing(query);
  expect(reply.status).toBe(422);
  expect(reply.body.error?.code).toBe('invalid_input');
}

describe('blind attacks on sorting the product listing', () => {
  // S3: "User text is never run as a query, path or code; it is only compared with known ids and codes, and unknown values give 404 or 422."
  it('refuses a sort parameter given as a bare flag with no equals sign', async () => {
    await expectInvalidInput('sort');
    await expectInvalidInput('category=home&sort');
    await expectInvalidInput('sort&category=home');
  });

  // S3: "User text is never run as a query, path or code; it is only compared with known ids and codes, and unknown values give 404 or 422."
  it('refuses an unknown sort value hidden behind a percent encoded parameter name', async () => {
    await expectInvalidInput('%73ort=pricePaise');
    await expectInvalidInput('category=home&s%6Frt=stock');
  });

  // S6: "Bad or huge input gets a 4xx (400, 413 or 422), never a crash or 5xx."
  it('refuses hundreds of repeated unknown sort parameters without crashing', async () => {
    await expectInvalidInput('sort=bogus&'.repeat(300));
  });

  // S3: "User text is never run as a query, path or code; it is only compared with known ids and codes, and unknown values give 404 or 422."
  it('never merges two conflicting category values into a wider sorted listing', async () => {
    const reply = await getListing('category=home&category=grocery&sort=price_asc');
    expect([200, 422]).toContain(reply.status);
    expect([undefined, 'invalid_input']).toContain(reply.body.error?.code);
    const listed = reply.body.products ?? [];
    expect(new Set(listed.map((product) => product.category)).size).toBeLessThanOrEqual(1);
    const prices = listed.map((product) => product.pricePaise);
    expect(prices).toEqual([...prices].sort((left, right) => left - right));
  });
});
