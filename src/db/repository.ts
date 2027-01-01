import { and, desc, eq, sql } from 'drizzle-orm';
import crypto from 'node:crypto';
import { getDb } from './index.ts';
import {
  AiReviewSummary,
  creditLedger,
  extractionJobs,
  products,
  reviews,
  subscriptions,
  users,
} from './schema.ts';
import { ExtractedProductPayload, LiveCheerioAmazonProvider } from '../services/reviewProvider.ts';
import { resolveAmazonUrl } from '../utils/amazonUrlResolver.ts';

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
    const isFresh = ageMs <= ttlHours * 60 * 60 * 1000;

    const storedReviews = await db
      .select()
      .from(reviews)
      .where(eq(reviews.productId, existing.id));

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

/**
 * Upserts a product and all extracted reviews with deduplication on `(productId, reviewId)`.
 */
export async function upsertProductAndReviews(payload: ExtractedProductPayload) {
  try {
    const db = getDb();
    const now = new Date();

    const [savedProduct] = await db
      .insert(products)
      .values({
        marketplace: payload.marketplace,
        asin: payload.asin,
        canonicalUrl: payload.canonicalUrl,
        title: payload.title,
        brand: payload.brand,
        imageUrl: payload.imageUrl,
        price: payload.price,
        averageRating: payload.averageRating,
        totalReviews: payload.reviews.length,
        ratingBreakdown: payload.ratingBreakdown,
        aiSummary: payload.defaultAiSummary,
        lastFetchedAt: now,
      })
      .onConflictDoUpdate({
        target: [products.marketplace, products.asin],
        set: {
          canonicalUrl: payload.canonicalUrl,
          title: payload.title,
          brand: payload.brand,
          imageUrl: payload.imageUrl,
          price: payload.price,
          averageRating: payload.averageRating,
          totalReviews: payload.reviews.length,
          ratingBreakdown: payload.ratingBreakdown,
          lastFetchedAt: now,
        },
      })
      .returning();

    for (const rev of payload.reviews) {
      await db
        .insert(reviews)
        .values({
          productId: savedProduct.id,
          reviewId: rev.reviewId,
          reviewerName: rev.reviewerName,
          rating: rev.rating,
          title: rev.title,
          body: rev.body,
          reviewDate: rev.reviewDate,
          verifiedPurchase: rev.verifiedPurchase,
          helpfulVotes: rev.helpfulVotes,
          variant: rev.variant,
          mediaUrls: rev.mediaUrls,
          vineVoice: rev.vineVoice,
          country: rev.country,
        })
        .onConflictDoUpdate({
          target: [reviews.productId, reviews.reviewId],
          set: {
            helpfulVotes: rev.helpfulVotes,
            title: rev.title,
            body: rev.body,
            rating: rev.rating,
          },
        });
    }

    return savedProduct;
  } catch (error) {
    console.error('Database query failed in upsertProductAndReviews:', error);
    throw new Error('Failed to save extracted product and reviews.', {
      cause: error,
    });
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
      product = foundProduct ?? null;

      if (product) {
        productReviews = await db
          .select()
          .from(reviews)
          .where(eq(reviews.productId, product.id))
          .orderBy(desc(reviews.helpfulVotes), desc(reviews.reviewDate));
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

/**
 * Seeds the workspace on first request so the user immediately sees realistic cached products,
 * completed extraction history, and a live review dataset ready to explore.
 */
export async function ensureDemoWorkspaceSeeded(userId: number) {
  try {
    const db = getDb();
    const existingJobs = await db
      .select()
      .from(extractionJobs)
      .where(eq(extractionJobs.userId, userId))
      .limit(1);

    if (existingJobs.length > 0) {
      return;
    }

    const liveProvider = new LiveCheerioAmazonProvider();
    const seedUrls = [
      'https://www.amazon.com/dp/B0FCSKZJ2J?th=1',
    ];

    for (const url of seedUrls) {
      const resolved = await resolveAmazonUrl(url);
      const payload = await liveProvider.extractProductReviews(resolved);
      const savedProduct = await upsertProductAndReviews(payload);

      await db.insert(extractionJobs).values({
        userId,
        productId: savedProduct.id,
        sourceUrl: url,
        resolvedAsin: resolved.asin,
        resolvedMarketplace: resolved.marketplace,
        status: 'completed',
        cacheHit: false,
        providerUsed: liveProvider.name,
        creditsCharged: 1,
        creditsRefunded: false,
        progressCurrent: payload.reviews.length,
        progressTotal: payload.reviews.length,
        completedAt: new Date(),
      });
    }
  } catch (error) {
    console.error('Seed check warning:', error);
  }
}
