import type { AiReviewSummary, ReviewTopic } from './db/schema.ts';

export type { AiReviewSummary };

export interface RatingBreakdown {
  fiveStar: number;
  fourStar: number;
  threeStar: number;
  twoStar: number;
  oneStar: number;
}

export interface ProductRecord {
  id: number;
  marketplace: string;
  asin: string;
  canonicalUrl: string;
  title: string | null;
  brand: string | null;
  imageUrl: string | null;
  price: string | null;
  averageRating: string | null;
  totalReviews: number;
  ratingBreakdown: RatingBreakdown | null;
  aiSummary: AiReviewSummary | null;
  lastFetchedAt: string;
}

export interface ReviewRecord {
  id: number;
  productId: number;
  reviewId: string;
  reviewerName: string | null;
  reviewerKey: string | null;
  createdAt: string;
  rating: number | null;
  title: string | null;
  body: string;
  reviewDate: string | null;
  verifiedPurchase: boolean | null;
  helpfulVotes: number | null;
  variant: string | null;
  mediaUrls: string[];
  vineVoice: boolean | null;
  country: string | null;
  reviewedAsin: string | null;
  parentAsin: string | null;
  sourceHash: string | null;
  sourceUrl: string | null;
  textKind: 'full' | 'excerpt' | 'unknown';
  origin: 'live' | 'html' | 'paste' | 'csv' | 'json';
  topics: ReviewTopic[];
}

export interface ExtractionJobRecord {
  id: number;
  userId: number;
  productId: number | null;
  sourceUrl: string;
  resolvedAsin: string | null;
  resolvedMarketplace: string | null;
  status: 'pending' | 'resolving' | 'fetching' | 'completed' | 'failed';
  cacheHit: boolean;
  providerUsed: string;
  creditsCharged: number;
  creditsRefunded: boolean;
  progressCurrent: number;
  progressTotal: number;
  errorMessage: string | null;
  notes: string[];
  createdAt: string;
  completedAt: string | null;
  product?: ProductRecord | null;
}

export interface SubscriptionRecord {
  id: number;
  userId: number;
  stripeCustomerId: string;
  stripeSubscriptionId: string | null;
  plan: 'starter' | 'pro' | 'scale';
  status: string;
  creditsRemaining: number;
  creditsMonthlyQuota: number;
  currentPeriodEnd: string;
}

export interface CreditLedgerRecord {
  id: number;
  userId: number;
  jobId: number | null;
  delta: number;
  balanceAfter: number;
  reason: string;
  createdAt: string;
}

export interface JobBundle {
  job: ExtractionJobRecord;
  product: ProductRecord | null;
  reviews: ReviewRecord[];
  creditsRemaining?: number;
}
