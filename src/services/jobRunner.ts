import { resolveAmazonUrl } from '../utils/amazonUrlResolver.ts';
import { getReviewDataProvider } from './reviewProvider.ts';
import {
  completeExtractionJob,
  failExtractionJobAndRefund,
  findCachedProductWithinTtl,
  updateJobFetchingProgress,
  updateJobResolving,
  upsertProductAndReviews,
} from '../db/repository.ts';

export interface RunJobOptions {
  jobId: number;
  userId: number;
  sourceUrl: string;
  forceRefresh?: boolean;
}

/**
 * Serverless-safe async job runner with in-process execution fallback.
 * Resolves the URL, checks PostgreSQL 24h Smart Cache, streams progress updates to `extraction_jobs`,
 * upserts deduplicated reviews, and automatically refunds credits in `credit_ledger` on failure.
 */
export async function executeExtractionJob(options: RunJobOptions): Promise<void> {
  const { jobId, userId, sourceUrl, forceRefresh = false } = options;

  try {
    // Stage 1: Resolve Amazon URL & ASIN (handles regional domains, shortlinks, SSRF checks)
    const resolved = await resolveAmazonUrl(sourceUrl);
    await updateJobResolving(jobId, resolved.asin, resolved.marketplace);

    // Brief pause so UI polling shows the resolving stage cleanly
    await new Promise((r) => setTimeout(r, 180));

    // Stage 2: Check PostgreSQL Smart Cache (24h TTL) unless forceRefresh is set
    if (!forceRefresh) {
      const cached = await findCachedProductWithinTtl(
        resolved.marketplace,
        resolved.asin,
        24
      );
      if (cached.isFresh && cached.product) {
        await updateJobFetchingProgress(
          jobId,
          cached.reviewsCount,
          cached.reviewsCount,
          'postgres-cache'
        );
        await completeExtractionJob({
          jobId,
          productId: cached.product.id,
          totalReviews: cached.reviewsCount,
          cacheHit: true,
          providerUsed: 'postgres-cache',
        });
        return;
      }
    }

    // Stage 3: Extract via active ReviewDataProvider (Mock or Rainforest API adapter)
    const provider = getReviewDataProvider();
    const extractedPayload = await provider.extractProductReviews(
      resolved,
      async (current, total) => {
        await updateJobFetchingProgress(jobId, current, total, provider.name);
      }
    );

    // Stage 4: Upsert product & deduplicated reviews into PostgreSQL
    const savedProduct = await upsertProductAndReviews(extractedPayload);

    // Stage 5: Mark job completed
    await completeExtractionJob({
      jobId,
      productId: savedProduct.id,
      totalReviews: extractedPayload.reviews.length,
      cacheHit: false,
      providerUsed: provider.name,
    });
  } catch (error: any) {
    const message =
      error?.message || 'Unexpected error during Amazon review extraction.';
    await failExtractionJobAndRefund(jobId, userId, message);
  }
}
