import type { ReviewOrigin, ReviewTextKind } from './reviewTypes.ts';
import type { ReviewTopic } from '../db/schema.ts';

interface ScriptSourceReview {
  reviewId: string;
  reviewerKey: string | null;
  createdAt: Date | string;
  rating: number | null;
  title: string | null;
  body: string;
  reviewDate: string | null;
  verifiedPurchase: boolean | null;
  reviewedAsin: string | null;
  sourceUrl: string | null;
  textKind: ReviewTextKind | null;
  origin: ReviewOrigin | null;
  topics: ReviewTopic[];
  country: string | null;
}

/** What still has to be checked before an ad may quote the review. An empty list means it can be quoted. */
export function quoteGaps(review: Pick<ScriptSourceReview, 'sourceUrl' | 'reviewedAsin' | 'reviewerKey'>): string[] {
  const gaps: string[] = [];
  if (!review.sourceUrl) gaps.push('no_review_link');
  if (!review.reviewerKey) gaps.push('buyer_not_identified');
  if (!review.reviewedAsin) gaps.push('variant_not_stated');
  return gaps;
}

/**
 * The file the script step reads: a plain list whose field names Creative Radaar's import also accepts.
 * Unknown facts are null, and buyer names are left out because a script has no use for them.
 */
export function formatReviewsForScripts(
  product: { asin: string; marketplace: string; title: string | null },
  reviews: ScriptSourceReview[]
): string {
  return JSON.stringify(
    reviews.map((r) => ({
      asin: product.asin,
      marketplace: product.marketplace,
      productTitle: product.title,
      reviewId: r.reviewId,
      reviewerKey: r.reviewerKey,
      title: r.title,
      body: r.body,
      // The import on the other side treats an absent rating as "not stated" but rejects null.
      ...(r.rating === null ? {} : { rating: r.rating }),
      date: r.reviewDate,
      country: r.country,
      verifiedPurchase: r.verifiedPurchase,
      sourceUrl: r.sourceUrl,
      reviewedAsin: r.reviewedAsin,
      textKind: r.textKind,
      origin: r.origin,
      savedAt: r.createdAt,
      topics: r.topics,
      quoteGaps: quoteGaps(r),
    })),
    null,
    2
  );
}
