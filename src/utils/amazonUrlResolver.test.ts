import test from 'node:test';
import assert from 'node:assert/strict';
import {
  resolveAmazonUrl,
  AmazonUrlResolutionError,
  isPrivateOrForbiddenHost,
  normalizeAmazonMarketplace,
} from './amazonUrlResolver';

test('resolves standard US Amazon /dp/ product URL and strips tracking parameters', async () => {
  const url =
    'https://www.amazon.com/Sony-WH-1000XM5-Canceling-Headphones-Hands-Free/dp/B0CHWRXH8B/ref=sr_1_3?crid=2X9&keywords=headphones&qid=1710000000&sprefix=head%2Caps%2C120&sr=8-3&th=1';
  const result = await resolveAmazonUrl(url);

  assert.equal(result.asin, 'B0CHWRXH8B');
  assert.equal(result.marketplace, 'amazon.com');
  assert.equal(result.marketplaceCode, 'US');
  assert.equal(result.canonicalUrl, 'https://www.amazon.com/dp/B0CHWRXH8B');
  assert.equal(result.reviewsUrl, 'https://www.amazon.com/product-reviews/B0CHWRXH8B');
  assert.equal(result.wasShortened, false);
});

test('resolves /gp/product/ and /product-reviews/ URLs across UK, DE, AE, SA, EG, CA, IN marketplaces', async () => {
  const cases = [
    {
      input: 'https://www.amazon.co.uk/gp/product/B09V3KXJPB?psc=1',
      asin: 'B09V3KXJPB',
      marketplace: 'amazon.co.uk',
      code: 'UK',
    },
    {
      input: 'https://www.amazon.de/product-reviews/B0C8M7K9LP/ref=cm_cr_dp_d_show_all_btm?ie=UTF8&reviewerType=all_reviews',
      asin: 'B0C8M7K9LP',
      marketplace: 'amazon.de',
      code: 'DE',
    },
    {
      input: 'https://www.amazon.ae/-/en/dp/B09V3KXJPB/ref=Oct_d_oup_d',
      asin: 'B09V3KXJPB',
      marketplace: 'amazon.ae',
      code: 'AE',
    },
    {
      input: 'https://m.amazon.sa/gp/aw/d/B0C8M7K9LP/?tag=mobile-21',
      asin: 'B0C8M7K9LP',
      marketplace: 'amazon.sa',
      code: 'SA',
    },
    {
      input: 'https://www.amazon.eg/-/en/gp/product/B0CHWRXH8B',
      asin: 'B0CHWRXH8B',
      marketplace: 'amazon.eg',
      code: 'EG',
    },
    {
      input: 'https://www.amazon.ca/dp/B0CHWRXH8B',
      asin: 'B0CHWRXH8B',
      marketplace: 'amazon.ca',
      code: 'CA',
    },
    {
      input: 'https://www.amazon.in/dp/B09V3KXJPB',
      asin: 'B09V3KXJPB',
      marketplace: 'amazon.in',
      code: 'IN',
    },
  ];

  for (const c of cases) {
    const res = await resolveAmazonUrl(c.input);
    assert.equal(res.asin, c.asin);
    assert.equal(res.marketplace, c.marketplace);
    assert.equal(res.marketplaceCode, c.code);
    assert.equal(res.canonicalUrl, `https://www.${c.marketplace}/dp/${c.asin}`);
  }
});

test('resolves shortened amzn.to and a.co URLs via server-side redirect follower', async () => {
  const mockFetch: typeof fetch = async (input) => {
    const urlStr = input.toString();
    if (urlStr === 'https://amzn.to/customShort1') {
      return new Response(null, {
        status: 301,
        headers: {
          location: 'https://www.amazon.co.uk/dp/B09V3KXJPB?tag=short-21',
        },
      });
    }
    throw new Error('Unexpected fetch call');
  };

  const resolved = await resolveAmazonUrl('https://amzn.to/customShort1', {
    customFetch: mockFetch,
  });

  assert.equal(resolved.asin, 'B09V3KXJPB');
  assert.equal(resolved.marketplace, 'amazon.co.uk');
  assert.equal(resolved.canonicalUrl, 'https://www.amazon.co.uk/dp/B09V3KXJPB');
  assert.equal(resolved.wasShortened, true);
});

test('blocks SSRF attempts targeting localhost, metadata IPs, non-Amazon domains, and malicious redirects', async () => {
  // 1. Direct AWS metadata IP
  await assert.rejects(
    () => resolveAmazonUrl('http://169.254.169.254/latest/meta-data/'),
    (err: unknown) =>
      err instanceof AmazonUrlResolutionError && err.code === 'SSRF_BLOCKED'
  );

  // 2. Direct localhost
  await assert.rejects(
    () => resolveAmazonUrl('http://localhost:3000/dp/B0CHWRXH8B'),
    (err: unknown) =>
      err instanceof AmazonUrlResolutionError && err.code === 'SSRF_BLOCKED'
  );

  // 3. Non-Amazon spoofed domain
  await assert.rejects(
    () => resolveAmazonUrl('https://amazon.com.evil.example.com/dp/B0CHWRXH8B'),
    (err: unknown) =>
      err instanceof AmazonUrlResolutionError && err.code === 'UNSUPPORTED_DOMAIN'
  );

  // 4. Shortener redirecting to internal metadata IP (SSRF redirect attack)
  const maliciousRedirectFetch: typeof fetch = async () =>
    new Response(null, {
      status: 302,
      headers: {
        location: 'http://169.254.169.254/latest/meta-data/iam',
      },
    });

  await assert.rejects(
    () =>
      resolveAmazonUrl('https://amzn.to/maliciousHop', {
        customFetch: maliciousRedirectFetch,
      }),
    (err: unknown) =>
      err instanceof AmazonUrlResolutionError && err.code === 'SSRF_BLOCKED'
  );

  assert.equal(isPrivateOrForbiddenHost('127.0.0.1'), true);
  assert.equal(isPrivateOrForbiddenHost('10.0.0.1'), true);
  assert.equal(isPrivateOrForbiddenHost('192.168.1.1'), true);
  assert.equal(normalizeAmazonMarketplace('www.amazon.com')?.code, 'US');
});
