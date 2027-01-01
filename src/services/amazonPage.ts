import * as cheerio from 'cheerio';
import {
  ExtractedProductPayload,
  ExtractedReviewItem,
  RatingBreakdown,
  ReviewOrigin,
  ReviewSourceError,
  ReviewTarget,
  ReviewTopic,
} from './reviewTypes.ts';
import {
  cleanText,
  isReviewId,
  readDateLine,
  readHelpful,
  readRating,
  reviewerKey,
  reviewUrl,
} from './reviewFields.ts';
import { normalizeAmazonMarketplace } from '../utils/amazonUrlResolver.ts';

const squash = (text: string | undefined) => (text ?? '').replace(/\s+/g, ' ').trim();

/** Challenge and sign-in pages arrive with HTTP 200. Reading them as "no reviews" would hide a block. */
function refuseIfNotAProduct($: cheerio.CheerioAPI) {
  const body = squash($('body').text()).slice(0, 20000);
  if (
    $('form[action*="validateCaptcha"], #captchacharacters').length ||
    /Robot Check|Enter the characters you see|Click the button below to continue shopping/i.test(body)
  ) {
    throw new ReviewSourceError('CAPTCHA', 'أمازون طلب تحقق بشري (CAPTCHA)، فتوقفنا ومجمعناش حاجة.');
  }
  if (!$('#productTitle, #title').length && $('form[name="signIn"], input[type="password"], form[action*="/ap/signin"]').length) {
    throw new ReviewSourceError('LOGIN_WALL', 'أمازون طلب تسجيل دخول، فتوقفنا ومجمعناش حاجة.');
  }
  if (!squash($('#productTitle').text() || $('#title').text())) {
    throw new ReviewSourceError('UNREADABLE', 'الصفحة مش صفحة منتج كاملة، فمقريناش منها حاجة.');
  }
}

function readBreakdown($: cheerio.CheerioAPI): RatingBreakdown | null {
  const found = new Map<number, number>();
  const note = (star: string, pct: string) => {
    if (Number(pct) <= 100 && !found.has(Number(star))) found.set(Number(star), Number(pct));
  };
  const box = $('#histogramTable, [data-hook="rating-histogram"], #cm_cr_dp_d_rating_histogram').first();
  box.find('[aria-label], [title]').each((_, el) => {
    const label = `${$(el).attr('aria-label') ?? ''} ${$(el).attr('title') ?? ''}`;
    const m = label.match(/(\d{1,3}) ?(?:%|percent) of reviews have ([1-5]) stars?/i);
    if (m) note(m[2], m[1]);
  });
  for (const m of squash(box.text()).matchAll(/\b([1-5]) stars?\s*(\d{1,3}) ?%/gi)) note(m[1], m[2]);
  if (found.size !== 5) return null;
  return {
    fiveStar: found.get(5)!,
    fourStar: found.get(4)!,
    threeStar: found.get(3)!,
    twoStar: found.get(2)!,
    oneStar: found.get(1)!,
  };
}

/** Reviews Amazon prints in full on the page. */
function readWrittenReviews($: cheerio.CheerioAPI, target: ReviewTarget, origin: ReviewOrigin) {
  const reviews = new Map<string, ExtractedReviewItem>();
  const otherProduct = new Set<string>();
  $('[data-hook="review"], [id^="customer_review"]').each((_, el) => {
    const node = $(el);
    const reviewId = (node.attr('id') ?? '').match(/(?:^|-)(R[A-Z0-9]{9,20})$/)?.[1];
    if (!reviewId || reviews.has(reviewId)) return;

    const bodyNode = node.find('[data-hook="review-body"], .review-text-content').first().clone();
    bodyNode.find('script, style, .a-expander-prompt, [data-hook*="expand"]').remove();
    bodyNode.find('br').replaceWith('\n');
    const body = cleanText(bodyNode.text());
    if (!body) return;

    const strip = node.find('[data-hook="format-strip"]').first();
    const named = (
      node.attr('data-reviewed-asin') ||
      strip.attr('href')?.match(/\/(?:dp|product-reviews)\/([A-Z0-9]{10})/i)?.[1] ||
      ''
    ).toUpperCase();
    const reviewedAsin = /^[A-Z0-9]{10}$/.test(named) ? named : null;
    if (reviewedAsin && reviewedAsin !== target.asin) {
      otherProduct.add(reviewId);
      return;
    }

    const heading = node.find('[data-hook="review-title"]').first();
    const plainSpans = heading.find('span').filter((__, s) => !$(s).attr('class'));
    const title = squash(plainSpans.last().text()) || squash(heading.clone().find('i').remove().end().text());
    const where = readDateLine(node.find('[data-hook="review-date"]').first().text());
    const badge = node.find('[data-hook="avp-badge"], [data-hook="avp-badge-linkless"]').length > 0;
    const vine = /vine/i.test(node.find('[data-hook="review-vine-badge"], .a-color-success').text());
    const mediaUrls = node
      .find('img[data-hook="review-image-tile"], img.review-image-tile')
      .map((__, img) => $(img).attr('data-src') || $(img).attr('src') || '')
      .get()
      .filter((src) => src.startsWith('https://'));

    const name = squash(node.find('.a-profile-name').first().text()) || null;
    reviews.set(reviewId, {
      reviewId,
      reviewerName: name,
      reviewerKey: reviewerKey('name', name),
      rating: readRating(
        squash(node.find('[data-hook="review-star-rating"], [data-hook="cmps-review-star-rating"]').first().text())
      ),
      title: title || null,
      body,
      reviewDate: where?.date ?? null,
      // No badge means the page does not say, which is not the same as "not verified".
      verifiedPurchase: badge || null,
      helpfulVotes: readHelpful(squash(node.find('[data-hook="helpful-vote-statement"]').first().text())),
      variant: squash(strip.text()) || null,
      mediaUrls: [...new Set(mediaUrls)],
      vineVoice: vine || null,
      country: where?.country ?? null,
      reviewedAsin,
      parentAsin: null,
      sourceHash: null,
      sourceUrl: reviewUrl(target.marketplace, reviewId),
      textKind: 'full',
      origin,
      topics: [],
    });
  });
  return { reviews, otherProduct };
}

/**
 * Amazon's "Customers say" block: real sentences from real reviews, grouped by topic. It shows no stars, date or
 * buyer name, so those stay null, and the text may be part of a longer review, so it is marked as an excerpt.
 */
function readTopicExcerpts(html: string, target: ReviewTarget, origin: ReviewOrigin) {
  const found = new Map<string, { text: string; topics: ReviewTopic[] }>();
  for (const [, b64] of html.matchAll(/<!--\s*k-injected\s+k\+b64\s+([A-Za-z0-9+/=]+)\s*-->/g)) {
    let data: any;
    try {
      data = JSON.parse(Buffer.from(b64, 'base64').toString('utf8'))?.['k-data'];
    } catch {
      continue;
    }
    const groups = [data?.aspectsFlattened, data?.useCasesFlattened].filter(Array.isArray).flat();
    for (const group of groups) {
      const name = squash(String(group?.aspectName ?? group?.useCaseName ?? ''));
      const polarity = ['POSITIVE', 'NEGATIVE', 'MIXED'].includes(group?.polarity) ? group.polarity : null;
      for (const row of Array.isArray(group?.reviews) ? group.reviews : []) {
        const text = cleanText(row?.textWithCustomerHighlights);
        if (!isReviewId(row?.id) || !text) continue;
        const entry = found.get(row.id) ?? { text, topics: [] };
        if (text.length > entry.text.length) entry.text = text;
        if (name && !entry.topics.some((t) => t.name === name)) entry.topics.push({ name, polarity });
        found.set(row.id, entry);
      }
    }
  }
  return [...found].map(
    ([reviewId, { text, topics }]): ExtractedReviewItem => ({
      reviewId,
      reviewerName: null,
      reviewerKey: null,
      rating: null,
      title: null,
      body: text,
      reviewDate: null,
      verifiedPurchase: null,
      helpfulVotes: null,
      variant: null,
      mediaUrls: [],
      vineVoice: null,
      country: null,
      reviewedAsin: null,
      parentAsin: null,
      sourceHash: null,
      sourceUrl: reviewUrl(target.marketplace, reviewId),
      textKind: 'excerpt',
      origin,
      topics,
    })
  );
}

/** Reads one product page. Only what the page states about this exact product comes out. */
export function readProductPage(html: string, target: ReviewTarget, origin: ReviewOrigin): ExtractedProductPayload {
  const $ = cheerio.load(html);
  $('script, style, noscript').remove();
  refuseIfNotAProduct($);
  const shown = ($('input#ASIN').attr('value') ?? '').toUpperCase();
  if (shown && shown !== target.asin) {
    throw new ReviewSourceError('WRONG_PRODUCT', `الصفحة لمنتج تاني (${shown}) مش ${target.asin}، فمقريناش منها حاجة.`);
  }

  const { reviews, otherProduct } = readWrittenReviews($, target, origin);
  for (const excerpt of readTopicExcerpts(html, target, origin)) {
    if (otherProduct.has(excerpt.reviewId)) continue;
    const written = reviews.get(excerpt.reviewId);
    if (written) written.topics = excerpt.topics;
    else reviews.set(excerpt.reviewId, excerpt);
  }

  // Only the product's own price box: the first price on the page can belong to an advert.
  const price = squash(
    $('#corePriceDisplay_desktop_feature_div, #corePriceDisplay_mobile_feature_div, #corePrice_feature_div, #corePrice_desktop, #price_inside_buybox')
      .find('.a-price .a-offscreen')
      .first()
      .text()
  );
  const average = squash(
    $('#acrPopover').attr('title') ||
      $('[data-hook="rating-out-of-text"]').first().text() ||
      $('#averageCustomerReviews .a-icon-alt').first().text()
  ).match(/([1-5](?:[.,]\d)?) ?(?:out of|من) ?5/)?.[1];
  const image = $('#landingImage').attr('data-old-hires') || $('#landingImage').attr('src') || $('#main-image').attr('src');
  const brand = squash($('#bylineInfo').first().text())
    .replace(/^Visit the\s+(.+?)\s+Store$/i, '$1')
    .replace(/^Brand:\s*/i, '');

  return {
    asin: target.asin,
    marketplace: target.marketplace,
    canonicalUrl: target.canonicalUrl,
    title: squash($('#productTitle').first().text()) || squash($('#title').first().text()) || null,
    brand: brand || null,
    imageUrl: image?.startsWith('https://') ? image : null,
    price: price || null,
    averageRating: average ? average.replace(',', '.') : null,
    ratingBreakdown: readBreakdown($),
    reviews: [...reviews.values()],
    notes: otherProduct.size ? [`استبعدنا ${otherProduct.size} ريفيو مكتوب على موديل تاني من نفس الصفحة.`] : [],
  };
}

/** The product a saved page belongs to, taken from the page itself. */
export function productOfSavedPage(html: string): ReviewTarget | null {
  const $ = cheerio.load(html);
  const links = [
    $('link[rel="canonical"]').attr('href'),
    $('meta[property="og:url"]').attr('content'),
    html.slice(0, 2000).match(/saved from url=\(\d+\)(\S+)/)?.[1],
  ];
  for (const link of links) {
    let url: URL;
    try {
      url = new URL(link ?? '');
    } catch {
      continue;
    }
    const marketplace = normalizeAmazonMarketplace(url.hostname)?.domain;
    const asin = (
      $('input#ASIN').attr('value') ||
      url.pathname.match(/\/(?:dp|gp\/product|gp\/aw\/d)\/([A-Z0-9]{10})(?:\/|$)/i)?.[1] ||
      ''
    ).toUpperCase();
    if (marketplace && /^[A-Z0-9]{10}$/.test(asin)) {
      return { asin, marketplace, canonicalUrl: `https://www.${marketplace}/dp/${asin}` };
    }
  }
  return null;
}
