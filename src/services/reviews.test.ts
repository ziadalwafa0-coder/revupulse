// Hand-written samples in the shape of Amazon's pages and of common review files. None of this is real review data.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readProductPage } from './amazonPage.ts';
import { LiveAmazonProvider, getReviewDataProvider } from './reviewProvider.ts';
import { importReviews } from './reviewImport.ts';
import { readDate, readRating } from './reviewFields.ts';
import { buildDeterministicSummary, keepQuotedPoints } from './aiSummaryService.ts';
import { formatReviewsForScripts } from './scriptExport.ts';
import { formatReviewsToCsv, formatReviewsToExcelXml, formatReviewsToJson } from '../utils/exportFormatters.ts';
import { ReviewSourceError } from './reviewTypes.ts';
import { resolveAmazonUrl } from '../utils/amazonUrlResolver.ts';

const ASIN = 'B0TESTAAAA';
const target = { asin: ASIN, marketplace: 'amazon.com', canonicalUrl: `https://www.amazon.com/dp/${ASIN}` };
const rid = (n: number) => 'RTEST' + String(n).padStart(8, '0');
const review = (n: number, inner: string) => `<li id="customer_review-${rid(n)}" data-hook="review">${inner}</li>`;
const body = (text: string) => `<div data-hook="review-body"><span>${text}</span><a class="a-expander-prompt">Read more</a></div>`;
const kata = (data: object) =>
  `<!-- k-injected k+b64 ${Buffer.from(JSON.stringify({ 'k-data': data })).toString('base64')} -->`;
const page = (inner: string, asin = ASIN) =>
  `<!doctype html><html><head><link rel="canonical" href="https://www.amazon.com/x/dp/${asin}"></head><body>
   <span id="productTitle"> Sample guard </span><input type="hidden" id="ASIN" value="${asin}">${inner}</body></html>`;
const code = (expected: string) => (e: unknown) => e instanceof ReviewSourceError && e.code === expected;

test('a review that states nothing but its text has only its text', () => {
  const p = readProductPage(page(review(1, body('It ripped and is total garbage.'))), target, 'html');
  const r = p.reviews[0];
  assert.equal(r.body, 'It ripped and is total garbage.');
  for (const key of ['rating', 'title', 'reviewDate', 'verifiedPurchase', 'helpfulVotes', 'reviewerName', 'reviewerKey', 'country', 'vineVoice', 'variant', 'reviewedAsin'] as const) {
    assert.equal(r[key], null, key);
  }
  for (const key of ['price', 'averageRating', 'ratingBreakdown', 'brand', 'imageUrl'] as const) assert.equal(p[key], null, key);
});

test('stated facts are read as stated, and another product\'s price is not ours', () => {
  const p = readProductPage(
    page(`<div class="advert"><span class="a-price"><span class="a-offscreen">$99.00</span></span></div>
      <div id="corePrice_feature_div"><span class="a-price"><span class="a-offscreen">$12.50</span></span></div>
      <span id="acrPopover" title="4.3 out of 5 stars"></span>
      <ul id="histogramTable">${[70, 10, 8, 4, 8].map((n, i) => `<li><a aria-label="${n} percent of reviews have ${5 - i} stars"></a></li>`).join('')}</ul>
      ${review(1, `<span class="a-profile-name">Sample Buyer</span>
        <a data-hook="review-title"><i data-hook="review-star-rating"><span class="a-icon-alt">2.0 out of 5 stars</span></i><span class="a-letter-space"></span><span>Fell out</span></a>
        <span data-hook="review-date">Reviewed in the United Kingdom on 3 May 2026</span><span data-hook="avp-badge">Verified Purchase</span>
        ${body('Line one<br>Line two')}<span data-hook="helpful-vote-statement">12 people found this helpful</span>`)}`),
    target,
    'html'
  );
  const r = p.reviews[0];
  assert.deepEqual(
    [r.rating, r.title, r.reviewDate, r.country, r.verifiedPurchase, r.helpfulVotes, r.body, r.reviewerName],
    [2, 'Fell out', '2026-05-03', 'United Kingdom', true, 12, 'Line one\nLine two', 'Sample Buyer']
  );
  assert.equal(r.sourceUrl, `https://www.amazon.com/gp/customer-reviews/${rid(1)}`);
  assert.deepEqual([p.price, p.averageRating, p.ratingBreakdown?.fiveStar, p.ratingBreakdown?.oneStar], ['$12.50', '4.3', 70, 8]);
});

test('reviews of another variant are left out and counted, and topic excerpts carry no stars', () => {
  const p = readProductPage(
    page(
      review(1, `<a data-hook="format-strip" href="/product-reviews/B0TESTBBBB/x">Size: L</a>${body('other variant')}`) +
        kata({
          aspectsFlattened: [
            { aspectName: 'Fit', polarity: 'NEGATIVE', reviews: [{ id: rid(1), textWithCustomerHighlights: 'other variant' }, { id: rid(2), textWithCustomerHighlights: 'It slips at night' }] },
            { aspectName: 'Comfort', reviews: [{ id: rid(2), textWithCustomerHighlights: 'It slips at night' }] },
          ],
        })
    ),
    target,
    'html'
  );
  assert.deepEqual(p.reviews.map((r) => r.reviewId), [rid(2)]);
  assert.match(p.notes[0], /1 ريفيو/);
  assert.equal(p.reviews[0].rating, null);
  assert.equal(p.reviews[0].textKind, 'excerpt');
  assert.deepEqual(p.reviews[0].topics, [{ name: 'Fit', polarity: 'NEGATIVE' }, { name: 'Comfort', polarity: null }]);
});

test('challenge, sign-in and wrong-product pages are refusals, not empty results', () => {
  assert.throws(() => readProductPage('<body>Enter the characters you see below</body>', target, 'live'), code('CAPTCHA'));
  assert.throws(() => readProductPage('<body><form name="signIn"></form></body>', target, 'live'), code('LOGIN_WALL'));
  assert.throws(() => readProductPage(page('', 'B0TESTBBBB'), target, 'live'), code('WRONG_PRODUCT'));
});

const site = (robots: string, answer: () => Response) => {
  const calls: { url: string; agent: string }[] = [];
  const fetcher: typeof fetch = async (input, init) => {
    calls.push({ url: String(input), agent: new Headers(init?.headers).get('user-agent') ?? '' });
    return String(input).endsWith('/robots.txt') ? new Response(robots) : answer();
  };
  return { calls, provider: new LiveAmazonProvider({ fetcher, gapMs: 0 }) };
};

test('live reading opens one page under its own name', async () => {
  const { calls, provider } = site('User-agent: *\nDisallow: /gp/', () =>
    new Response(page(review(1, body('Good <a href="/dp/B0TESTCCCC">x</a>')))));
  assert.equal((await provider.extractProductReviews(target)).reviews.length, 1);
  assert.deepEqual(calls.map((c) => c.url), ['https://www.amazon.com/robots.txt', `https://www.amazon.com/dp/${ASIN}`]);
  assert.ok(calls.every((c) => c.agent === 'RevuPulse/1.0'));
});

test('live reading stays out where robots.txt says no, and stops at the first refusal', async () => {
  const barred = site('User-agent: *\nDisallow: /dp/', () => new Response(page('')));
  await assert.rejects(barred.provider.extractProductReviews(target), code('ROBOTS'));
  assert.equal(barred.calls.length, 1);
  for (const [status, expected] of [[503, 'BLOCKED'], [403, 'BLOCKED'], [429, 'RATE_LIMITED'], [404, 'NOT_FOUND']] as const) {
    const s = site('', () => new Response('', { status }));
    await assert.rejects(s.provider.extractProductReviews(target), code(expected));
    assert.equal(s.calls.length, 2, 'no retry');
  }
  const signIn = site('', () => new Response(null, { status: 302, headers: { location: '/ap/signin' } }));
  await assert.rejects(signIn.provider.extractProductReviews(target), code('LOGIN_WALL'));
});

test('live reading is off by default', () => {
  delete process.env.AMAZON_LIVE;
  assert.throws(() => getReviewDataProvider(), code('LIVE_OFF'));
});

test('copied page text becomes reviews, without mixing one into the next', () => {
  const p = importReviews(
    `Top reviews from the United States
Sample One
5.0 out of 5 stars Works for me
Reviewed in the United States on January 5, 2026
Size: 8 CountVerified Purchase
I sleep better.
No more noise.
12 people found this helpful
Helpful
Report
Sample Two
1.0 out of 5 stars
Too big
Reviewed in Canada on March 7, 2026
Cut my gums.
Read more
Helpful
مشتري تجريبي
٢٫٠ من 5 نجوم مش ثابت
تمت المراجعة في مصر في ٣ مايو ٢٠٢٦
عملية شراء معتمدة
بيقع وأنا نايم`,
    target
  );
  assert.deepEqual(
    p.reviews.map((r) => [r.reviewerName, r.rating, r.title, r.reviewDate, r.verifiedPurchase, r.helpfulVotes, r.body, r.textKind]),
    [
      ['Sample One', 5, 'Works for me', '2026-01-05', true, 12, 'I sleep better.\nNo more noise.', 'full'],
      ['Sample Two', 1, 'Too big', '2026-03-07', null, null, 'Cut my gums.', 'excerpt'],
      ['مشتري تجريبي', 2, 'مش ثابت', '2026-05-03', true, null, 'بيقع وأنا نايم', 'full'],
    ]
  );
  assert.ok(p.reviews.every((r) => r.reviewId.startsWith('local-') && r.sourceUrl === null));
});

test('text with no review date line is not accepted as reviews', () => {
  assert.throws(() => importReviews('The best night guard ever!\nBuy it now.', target), code('NO_REVIEWS'));
});

test('review files: dataset TSV and JSONL, quoted CSV, and rows of other products', () => {
  const tsv = `marketplace\tcustomer_id\treview_id\tproduct_id\tproduct_title\tstar_rating\thelpful_votes\tvine\tverified_purchase\treview_headline\treview_body\treview_date
US\t11\t${rid(1)}\t${ASIN}\tGuard\t2\t3\tN\tY\tLoose\tSays "one size"<br />but no\t2015-08-31
US\t11\t${rid(2)}\tB0TESTBBBB\tOther\t5\t0\tN\tY\tx\ty\t2015-08-31`;
  const t = importReviews(tsv, target);
  assert.equal(t.reviews.length, 1);
  assert.deepEqual(
    [t.reviews[0].rating, t.reviews[0].body, t.reviews[0].verifiedPurchase, t.reviews[0].vineVoice, t.reviews[0].reviewDate, t.title],
    [2, 'Says "one size"\nbut no', true, false, '2015-08-31', 'Guard']
  );
  assert.match(t.reviews[0].reviewerKey!, /^buyer-/);

  const jsonl = [1, 2].map((n) => JSON.stringify({ rating: 4.0, title: 'T', text: `Body ${n}`, asin: ASIN, user_id: 'same', timestamp: 1700000000000, verified_purchase: false, helpful_vote: 0 })).join('\n');
  const j = importReviews(jsonl, target).reviews;
  assert.equal(j.length, 2);
  assert.equal(j[0].reviewerKey, j[1].reviewerKey);
  assert.deepEqual([j[0].reviewDate, j[0].verifiedPurchase, j[0].helpfulVotes, j[0].textKind], ['2023-11-14', false, 0, 'unknown']);

  const csv = importReviews('\uFEFFtext,stars\r\n"Said ""no"", twice\nreally",\r\n', target).reviews[0];
  assert.deepEqual([csv.body, csv.rating, csv.reviewDate], ['Said "no", twice\nreally', null, null]);
});

test('our own exports come back unchanged, and exports of the old version are refused', () => {
  const product = { ...readProductPage(page(review(1, body('=Good guard'))), target, 'html'), totalReviews: 1 };
  const csv = formatReviewsToCsv(product, product.reviews);
  const json = formatReviewsToJson(product, product.reviews);
  for (const text of [csv, json]) {
    const [r] = importReviews(text, target).reviews;
    assert.deepEqual([r.reviewId, r.body, r.rating, r.verifiedPurchase, r.helpfulVotes, r.textKind], [rid(1), '=Good guard', null, null, null, 'full']);
  }
  assert.doesNotMatch(formatReviewsToExcelXml(product, product.reviews), /null|NaN|undefined/);
  const oldCsv = csv.split('\r\n').map((l) => l.split(',').slice(0, 16).join(',')).join('\r\n');
  assert.throws(() => importReviews(oldCsv, target), code('OLD_EXPORT'));
  assert.throws(() => importReviews(JSON.stringify({ exportedAt: 'x', product: {}, reviews: [{ body: 'x', rating: 5 }] }), target), code('OLD_EXPORT'));
});

test('a saved page names its own product, and must match the link', () => {
  assert.equal(importReviews(page(review(1, body('ok then'))), null).asin, ASIN);
  assert.throws(() => importReviews(page(review(1, body('ok')), 'B0TESTBBBB'), target), code('WRONG_PRODUCT'));
});

test('dates and stars that are unclear stay empty', () => {
  assert.equal(readDate('03/04/2026'), null);
  assert.equal(readDate('February 31, 2026'), null);
  assert.equal(readDate(undefined), null);
  assert.equal(readRating('0'), null);
  assert.equal(readRating('great'), null);
});

test('a short link that fails does not turn into some product', async () => {
  const offline: typeof fetch = async () => { throw new Error('offline'); };
  await assert.rejects(resolveAmazonUrl('https://amzn.to/3xyzWH1000XM5', { customFetch: offline }), /full product link/);
});

test('the summary quotes reviews or says nothing', () => {
  const none = buildDeterministicSummary('x', [{ rating: null, title: null, body: 'plain' }]);
  assert.deepEqual([none.sentimentScore, none.sentimentLabel, none.topPros, none.topCons, none.commonComplaints, none.recommendedFor], [null, null, [], [], [], null]);
  const reviews = [{ rating: 1, title: null, body: 'It slipped out every night.' }];
  assert.deepEqual(buildDeterministicSummary('x', reviews).topCons, ['«It slipped out every night.»']);
  assert.deepEqual(
    keepQuotedPoints([{ point: 'بيقع', quote: 'slipped out every night', review: 1 }, { point: 'مخترع', quote: 'BPA free material', review: 1 }, { point: 'رقم غلط', quote: 'slipped out every night', review: 9 }], reviews),
    ['بيقع — «slipped out every night»']
  );
});

test('the script file says what is missing before a quote', () => {
  const r = readProductPage(page(review(1, body('Good'))), target, 'html').reviews[0];
  const [row] = JSON.parse(formatReviewsForScripts({ ...target, title: null }, [{ ...r, createdAt: '2027-01-01' }]));
  assert.equal(row.asin, ASIN);
  assert.ok(!('rating' in row) && !('reviewerName' in row));
  assert.deepEqual(row.quoteGaps, ['no_permission_to_quote', 'buyer_not_identified', 'variant_not_stated']);
});

test('two buyers with the same words on the same day stay two reviews; the same row twice is one', () => {
  const row = (user_id: string) => JSON.stringify({ asin: ASIN, user_id, text: 'Works great', rating: 5, timestamp: 1700000000000 });
  const p = importReviews([row('a'), row('b'), row('a')].join('\n'), target);
  assert.equal(p.reviews.length, 2);
  assert.match(p.notes.join(), /مكرر/);
});

test('a cut-off JSONL line costs only itself, and is reported', () => {
  const p = importReviews(`{"asin":"${ASIN}","text":"One"}\n{"asin":"${ASIN}","text":"Tw\n{"asin":"${ASIN}","text":"Three"}`, target);
  assert.deepEqual(p.reviews.map((r) => r.body), ['One', 'Three']);
  assert.match(p.notes[0], /^1 سطر/);
  assert.throws(() => importReviews('{"broken', target), code('UNREADABLE'));
});

test('reviews of a size or colour are pointed to from the main product, never merged into it', () => {
  const rows = [{ asin: 'B0TESTBBBB', parent_asin: ASIN, text: 'small one' }, { asin: ASIN, parent_asin: ASIN, text: 'main' }];
  const p = importReviews(JSON.stringify(rows), target);
  assert.deepEqual(p.reviews.map((r) => [r.body, r.parentAsin]), [['main', ASIN]]);
  assert.match(p.notes.join(), /B0TESTBBBB \(1\)/);
  assert.throws(() => importReviews(JSON.stringify(rows.slice(0, 1)), target), /B0TESTBBBB/);
});

test('the text keeps the spacing it was written with, and names the file it came from', () => {
  const p = importReviews(JSON.stringify([{ asin: ASIN, text: 'so  good...   really<br />  yes' }]), target);
  assert.equal(p.reviews[0].body, 'so  good...   really\n  yes');
  assert.match(p.reviews[0].sourceHash!, /^[0-9a-f]{64}$/);
  const pasted = importReviews('Sample\n5.0 out of 5 stars Ok\nReviewed in Canada on March 7, 2026\nso  good', target);
  assert.equal(pasted.reviews[0].body, 'so  good');
});
