import { and, desc, eq, isNotNull, sql } from 'drizzle-orm';
import { getDb } from './index.ts';
import {
  AiReviewSummary,
  DATA_VERSION,
  creditLedger,
  extractionJobs,
  products,
  reviews,
  subscriptions,
  users,
} from './schema.ts';
import { buildDeterministicSummary } from '../services/aiSummaryService.ts';
import type { ExtractedProductPayload, ExtractedReviewItem } from '../services/reviewTypes.ts';

export const DEFAULT_DEMO_UID = 'demo-workspace-architect';
export const DEFAULT_DEMO_EMAIL = 'architect@revupulse.io';

export async function getOrCreateUserWithSubscription(
  uid: string,
  email: string,
  name?: string
) {
  try {
    const db = getDb();
    const apiKeyPrefix = `rvp_live_${uid.replace(/[^a-zA-Z0-9]/g, '').slice(0, 8).toLowerCase()}`;
    const [userRecord] = await db
      .insert(users)
      .values({
        uid,
        email,
        name: name || email.split('@')[0] || 'Amazon Seller',
        apiKeyPrefix,
      })
      .onConflictDoUpdate({
        target: users.uid,
        set: {
          email,
        },
      })
      .returning();

    const periodEnd = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000);
    await db
      .insert(subscriptions)
      .values({
        userId: userRecord.id,
        stripeCustomerId: `cus_neon_${userRecord.id}`,
        stripeSubscriptionId: `sub_pro_${userRecord.id}`,
        plan: 'pro',
        status: 'active',
        creditsRemaining: 500,
        creditsMonthlyQuota: 500,
        currentPeriodEnd: periodEnd,
      })
      .onConflictDoNothing({
        target: subscriptions.userId,
      });

    const [subRecord] = await db
      .select()
      .from(subscriptions)
      .where(eq(subscriptions.userId, userRecord.id));

    // Ensure initial ledger entry exists
    const existingLedger = await db
      .select()
      .from(creditLedger)
      .where(eq(creditLedger.userId, userRecord.id))
      .limit(1);

    if (existingLedger.length === 0) {
      await db.insert(creditLedger).values({
        userId: userRecord.id,
        delta: 500,
        balanceAfter: subRecord?.creditsRemaining ?? 500,
        reason: 'Pro Plan Monthly Credit Allocation (500 extractions)',
      });
    }

    return {
      user: userRecord,
      subscription: subRecord,
    };
  } catch (error) {
    console.error('Database query failed in getOrCreateUserWithSubscription:', error);
    throw new Error('Failed to synchronize user account and subscription.', {
      cause: error,
    });
  }
}

/**
 * Checks if a product in `(marketplace, asin)` exists in PostgreSQL and was fetched within TTL (default 24h).
 */
export async function findCachedProductWithinTtl(
  marketplace: string,
  asin: string,
  ttlHours = 24
) {
  try {
    const db = getDb();
    const [existing] = await db
      .select()
      .from(products)
      .where(and(eq(products.marketplace, marketplace), eq(products.asin, asin)))
      .limit(1);

    if (!existing) {
      return { product: null, isFresh: false, reviewsCount: 0 };
    }

    const ageMs = Date.now() - new Date(existing.lastFetchedAt).getTime();
    const isFresh = existing.dataVersion === DATA_VERSION && ageMs <= ttlHours * 60 * 60 * 1000;

    const storedReviews = await db
      .select()
      .from(reviews)
      .where(and(eq(reviews.productId, existing.id), isNotNull(reviews.origin)));

    return {
      product: existing,
      isFresh: isFresh && storedReviews.length > 0,
      reviewsCount: storedReviews.length,
    };
  } catch (error) {
    console.error('Database query failed in findCachedProductWithinTtl:', error);
    throw new Error('Failed to check product cache.', { cause: error });
  }
}

const sameText = (a: string, b: string) => a.replace(/\s+/g, ' ').trim() === b.replace(/\s+/g, ' ').trim();
/** Only keys of the same kind can be compared: an account id says nothing about a shown name. */
const differentBuyers = (a: string | null, b: string | null) =>
  Boolean(a && b && a.split('-')[0] === b.split('-')[0] && a !== b);
const isLocal = (reviewId: string) => reviewId.startsWith('local-');

/**
 * Saves a product and its reviews. A fact the new source does not state never erases one an earlier source did,
 * except for what the old extractor saved, which is replaced outright.
 */
export async function upsertProductAndReviews(payload: ExtractedProductPayload) {
  try {
    return await getDb().transaction(async (db) => {
      const key = and(eq(products.marketplace, payload.marketplace), eq(products.asin, payload.asin));
      await db
        .insert(products)
        .values({ marketplace: payload.marketplace, asin: payload.asin, canonicalUrl: payload.canonicalUrl })
        .onConflictDoNothing({ target: [products.marketplace, products.asin] });
      const [before] = await db.select().from(products).where(key).for('update');
      const old = before.dataVersion === DATA_VERSION ? before : null;

      const stored = await db.select().from(reviews).where(eq(reviews.productId, before.id));
      for (const rev of payload.reviews) {
        // The same review may first arrive as copied text, with no Amazon id, and later from a page that has one.
        const match =
          stored.find((s) => s.reviewId === rev.reviewId) ??
          stored.find(
            (s) =>
              s.origin &&
              isLocal(s.reviewId) !== isLocal(rev.reviewId) &&
              rev.body.length >= 40 &&
              sameText(s.body, rev.body) &&
              !differentBuyers(s.reviewerKey, rev.reviewerKey) &&
              (!s.reviewDate || !rev.reviewDate || s.reviewDate === rev.reviewDate)
          );
        if (!match) {
          const [row] = await db.insert(reviews).values({ productId: before.id, ...rev }).returning();
          stored.push(row);
          continue;
        }
        const merged = match.origin ? mergeReview(match, rev) : rev;
        const [row] = await db.update(reviews).set(merged).where(eq(reviews.id, match.id)).returning();
        stored[stored.indexOf(match)] = row;
      }

      const trusted = stored.filter((r) => r.origin);
      const title = payload.title ?? old?.title ?? null;
      const [saved] = await db
        .update(products)
        .set({
          canonicalUrl: payload.canonicalUrl,
          title,
          brand: payload.brand ?? old?.brand ?? null,
          imageUrl: payload.imageUrl ?? old?.imageUrl ?? null,
          price: payload.price ?? old?.price ?? null,
          averageRating: payload.averageRating ?? old?.averageRating ?? null,
          ratingBreakdown: payload.ratingBreakdown ?? old?.ratingBreakdown ?? null,
          totalReviews: trusted.length,
          aiSummary: buildDeterministicSummary(title ?? payload.asin, trusted),
          dataVersion: DATA_VERSION,
          lastFetchedAt: new Date(),
        })
        .where(eq(products.id, before.id))
        .returning();
      return saved;
    });
  } catch (error) {
    console.error('Database query failed in upsertProductAndReviews:', error);
    throw new Error('Failed to save extracted product and reviews.', {
      cause: error,
    });
  }
}

function mergeReview(old: typeof reviews.$inferSelect, next: ExtractedReviewItem) {
  // The whole text beats a part of it; between two equals the newer one wins.
  const keepText = old.textKind === 'full' && next.textKind !== 'full';
  return {
    reviewId: isLocal(next.reviewId) ? old.reviewId : next.reviewId,
    reviewerName: next.reviewerName ?? old.reviewerName,
    reviewerKey: next.reviewerKey ?? old.reviewerKey,
    rating: next.rating ?? old.rating,
    title: next.title ?? old.title,
    body: keepText ? old.body : next.body,
    textKind: keepText ? old.textKind : next.textKind,
    origin: keepText ? old.origin : next.origin,
    sourceHash: keepText ? old.sourceHash : next.sourceHash,
    parentAsin: next.parentAsin ?? old.parentAsin,
    reviewDate: next.reviewDate ?? old.reviewDate,
    verifiedPurchase: next.verifiedPurchase ?? old.verifiedPurchase,
    helpfulVotes: next.helpfulVotes ?? old.helpfulVotes,
    variant: next.variant ?? old.variant,
    mediaUrls: next.mediaUrls.length ? next.mediaUrls : old.mediaUrls,
    vineVoice: next.vineVoice ?? old.vineVoice,
    country: next.country ?? old.country,
    reviewedAsin: next.reviewedAsin ?? old.reviewedAsin,
    sourceUrl: next.sourceUrl ?? old.sourceUrl,
    topics: next.topics.length ? next.topics : old.topics,
  };
}

/** Records an import in the history. It reads nothing from Amazon, so it costs no credit. */
export async function createImportJob(params: {
  userId: number;
  productId: number;
  sourceUrl: string;
  asin: string;
  marketplace: string;
  totalReviews: number;
  notes: string[];
}) {
  try {
    const [job] = await getDb()
      .insert(extractionJobs)
      .values({
        userId: params.userId,
        productId: params.productId,
        sourceUrl: params.sourceUrl,
        resolvedAsin: params.asin,
        resolvedMarketplace: params.marketplace,
        status: 'completed',
        providerUsed: 'import',
        creditsCharged: 0,
        progressCurrent: params.totalReviews,
        progressTotal: params.totalReviews,
        notes: params.notes,
        completedAt: new Date(),
      })
      .returning();
    return job;
  } catch (error) {
    console.error('Database query failed in createImportJob:', error);
    throw new Error('Failed to record the import.', { cause: error });
  }
}

export async function createExtractionJobAndChargeCredit(params: {
  userId: number;
  sourceUrl: string;
  creditsToCharge?: number;
}) {
  try {
    const db = getDb();
    const cost = params.creditsToCharge ?? 1;

    const [sub] = await db
      .select()
      .from(subscriptions)
      .where(eq(subscriptions.userId, params.userId))
      .limit(1);

    if (!sub || sub.creditsRemaining < cost) {
      throw new Error('INSUFFICIENT_CREDITS');
    }

    const newBalance = sub.creditsRemaining - cost;
    await db
      .update(subscriptions)
      .set({ creditsRemaining: newBalance, updatedAt: new Date() })
      .where(eq(subscriptions.userId, params.userId));

    const [job] = await db
      .insert(extractionJobs)
      .values({
        userId: params.userId,
        sourceUrl: params.sourceUrl,
        status: 'pending',
        creditsCharged: cost,
        progressCurrent: 0,
        progressTotal: 0,
      })
      .returning();

    await db.insert(creditLedger).values({
      userId: params.userId,
      jobId: job.id,
      delta: -cost,
      balanceAfter: newBalance,
      reason: `Review extraction initiated for URL (${params.sourceUrl.slice(0, 48)})`,
    });

    return { job, creditsRemaining: newBalance };
  } catch (error: any) {
    if (error?.message === 'INSUFFICIENT_CREDITS') {
      throw error;
    }
    console.error('Database query failed in createExtractionJobAndChargeCredit:', error);
    throw new Error('Failed to create extraction job.', { cause: error });
  }
}

export async function updateJobResolving(
  jobId: number,
  resolvedAsin: string,
  resolvedMarketplace: string
) {
  try {
    const db = getDb();
    await db
      .update(extractionJobs)
      .set({
        status: 'resolving',
        resolvedAsin,
        resolvedMarketplace,
      })
      .where(eq(extractionJobs.id, jobId));
  } catch (error) {
    console.error('Database query failed in updateJobResolving:', error);
    throw new Error('Failed to update job resolution status.', { cause: error });
  }
}

export async function updateJobFetchingProgress(
  jobId: number,
  progressCurrent: number,
  progressTotal: number,
  providerUsed: string
) {
  try {
    const db = getDb();
    await db
      .update(extractionJobs)
      .set({
        status: 'fetching',
        progressCurrent,
        progressTotal,
        providerUsed,
      })
      .where(eq(extractionJobs.id, jobId));
  } catch (error) {
    console.error('Database query failed in updateJobFetchingProgress:', error);
    throw new Error('Failed to update job extraction progress.', { cause: error });
  }
}

export async function completeExtractionJob(params: {
  jobId: number;
  productId: number;
  totalReviews: number;
  cacheHit: boolean;
  providerUsed: string;
  notes?: string[];
}) {
  try {
    const db = getDb();
    const [updated] = await db
      .update(extractionJobs)
      .set({
        status: 'completed',
        productId: params.productId,
        cacheHit: params.cacheHit,
        providerUsed: params.providerUsed,
        progressCurrent: params.totalReviews,
        progressTotal: params.totalReviews,
        notes: params.notes ?? [],
        completedAt: new Date(),
      })
      .where(eq(extractionJobs.id, params.jobId))
      .returning();
    return updated;
  } catch (error) {
    console.error('Database query failed in completeExtractionJob:', error);
    throw new Error('Failed to complete extraction job.', { cause: error });
  }
}

/**
 * Automatically refunds credits in `credit_ledger` and `subscriptions` when an extraction job fails.
 */
export async function failExtractionJobAndRefund(
  jobId: number,
  userId: number,
  errorMessage: string
) {
  try {
    const db = getDb();
    const [job] = await db
      .select()
      .from(extractionJobs)
      .where(eq(extractionJobs.id, jobId))
      .limit(1);

    const refundAmount = job && !job.creditsRefunded ? job.creditsCharged : 0;

    if (refundAmount > 0) {
      const [sub] = await db
        .select()
        .from(subscriptions)
        .where(eq(subscriptions.userId, userId))
        .limit(1);

      const newBalance = (sub?.creditsRemaining ?? 0) + refundAmount;
      await db
        .update(subscriptions)
        .set({ creditsRemaining: newBalance, updatedAt: new Date() })
        .where(eq(subscriptions.userId, userId));

      await db.insert(creditLedger).values({
        userId,
        jobId,
        delta: refundAmount,
        balanceAfter: newBalance,
        reason: `Automatic credit refund — Job #${jobId} failed (${errorMessage.slice(0, 64)})`,
      });
    }

    const [failedJob] = await db
      .update(extractionJobs)
      .set({
        status: 'failed',
        errorMessage,
        creditsRefunded: true,
        completedAt: new Date(),
      })
      .where(eq(extractionJobs.id, jobId))
      .returning();

    return failedJob;
  } catch (error) {
    console.error('Database query failed in failExtractionJobAndRefund:', error);
    throw new Error('Failed to record job failure and refund.', { cause: error });
  }
}

export async function getJobWithProductAndReviews(jobId: number) {
  try {
    const db = getDb();
    const [job] = await db
      .select()
      .from(extractionJobs)
      .where(eq(extractionJobs.id, jobId))
      .limit(1);

    if (!job) {
      return null;
    }

    let product = null;
    let productReviews: (typeof reviews.$inferSelect)[] = [];

    if (job.productId) {
      const [foundProduct] = await db
        .select()
        .from(products)
        .where(eq(products.id, job.productId))
        .limit(1);
      // A product only the old extractor saved has invented numbers, so none of them are shown.
      product =
        foundProduct && foundProduct.dataVersion !== DATA_VERSION
          ? { ...foundProduct, price: null, averageRating: null, ratingBreakdown: null, aiSummary: null, totalReviews: 0 }
          : (foundProduct ?? null);

      if (product) {
        productReviews = await db
          .select()
          .from(reviews)
          .where(and(eq(reviews.productId, product.id), isNotNull(reviews.origin)))
          .orderBy(sql`${reviews.helpfulVotes} desc nulls last`, sql`${reviews.reviewDate} desc nulls last`, reviews.id);
      }
    }

    return {
      job,
      product,
      reviews: productReviews,
    };
  } catch (error) {
    console.error('Database query failed in getJobWithProductAndReviews:', error);
    throw new Error('Failed to load extraction job details.', { cause: error });
  }
}

export async function updateProductAiSummary(
  productId: number,
  summary: AiReviewSummary
) {
  try {
    const db = getDb();
    const [updated] = await db
      .update(products)
      .set({ aiSummary: summary })
      .where(eq(products.id, productId))
      .returning();
    return updated;
  } catch (error) {
    console.error('Database query failed in updateProductAiSummary:', error);
    throw new Error('Failed to save AI review summary.', { cause: error });
  }
}

export async function getUserDashboardData(userId: number) {
  try {
    const db = getDb();
    const [sub] = await db
      .select()
      .from(subscriptions)
      .where(eq(subscriptions.userId, userId))
      .limit(1);

    const ledger = await db
      .select()
      .from(creditLedger)
      .where(eq(creditLedger.userId, userId))
      .orderBy(desc(creditLedger.createdAt))
      .limit(25);

    const recentJobs = await db
      .select({
        job: extractionJobs,
        product: products,
      })
      .from(extractionJobs)
      .leftJoin(products, eq(extractionJobs.productId, products.id))
      .where(eq(extractionJobs.userId, userId))
      .orderBy(desc(extractionJobs.createdAt))
      .limit(20);

    return {
      subscription: sub,
      ledger,
      recentJobs: recentJobs.map((r) => ({
        ...r.job,
        product: r.product,
      })),
    };
  } catch (error) {
    console.error('Database query failed in getUserDashboardData:', error);
    throw new Error('Failed to fetch dashboard history and credits.', {
      cause: error,
    });
  }
}

export async function updateSubscriptionPlanAndCredits(params: {
  userId: number;
  plan: 'starter' | 'pro' | 'scale';
  creditsDelta: number;
  reason: string;
}) {
  try {
    const db = getDb();
    const quotas: Record<'starter' | 'pro' | 'scale', number> = {
      starter: 100,
      pro: 500,
      scale: 2500,
    };

    const [sub] = await db
      .select()
      .from(subscriptions)
      .where(eq(subscriptions.userId, params.userId))
      .limit(1);

    const currentCredits = sub?.creditsRemaining ?? 0;
    const newBalance = Math.max(0, currentCredits + params.creditsDelta);
    const quota = quotas[params.plan] ?? 500;

    const [updatedSub] = await db
      .update(subscriptions)
      .set({
        plan: params.plan,
        status: 'active',
        creditsRemaining: newBalance,
        creditsMonthlyQuota: quota,
        updatedAt: new Date(),
      })
      .where(eq(subscriptions.userId, params.userId))
      .returning();

    await db.insert(creditLedger).values({
      userId: params.userId,
      delta: params.creditsDelta,
      balanceAfter: newBalance,
      reason: params.reason,
    });

    return updatedSub;
  } catch (error) {
    console.error('Database query failed in updateSubscriptionPlanAndCredits:', error);
    throw new Error('Failed to update subscription plan.', { cause: error });
  }
}
