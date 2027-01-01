export interface RatingBreakdown {
  fiveStar: number;
  fourStar: number;
  threeStar: number;
  twoStar: number;
  oneStar: number;
}

export interface AiReviewSummary {
  sentimentScore: number;
  sentimentLabel: 'Very Positive' | 'Mostly Positive' | 'Mixed' | 'Critical';
  executiveSummary: string;
  topPros: string[];
  topCons: string[];
  commonComplaints: string[];
  recommendedFor: string;
  generatedAt: string;
}

export interface ProductRecord {
  id: number;
  marketplace: string;
  asin: string;
  canonicalUrl: string;
  title: string;
  brand: string;
  imageUrl: string;
  price: string;
  averageRating: string;
  totalReviews: number;
  ratingBreakdown: RatingBreakdown;
  aiSummary: AiReviewSummary | null;
  lastFetchedAt: string;
}

export interface ReviewRecord {
  id: number;
  productId: number;
  reviewId: string;
  reviewerName: string;
  rating: number;
  title: string;
  body: string;
  reviewDate: string;
  verifiedPurchase: boolean;
  helpfulVotes: number;
  variant: string | null;
  mediaUrls: string[];
  vineVoice: boolean;
  country: string;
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
