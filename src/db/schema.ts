import { relations } from 'drizzle-orm';
import {
  boolean,
  index,
  integer,
  jsonb,
  numeric,
  pgTable,
  serial,
  text,
  timestamp,
  uniqueIndex,
} from 'drizzle-orm/pg-core';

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

// 1. Auth & Identity Tables (Users, Sessions, Accounts, Verifications)
export const users = pgTable('users', {
  id: serial('id').primaryKey(),
  uid: text('uid').notNull().unique(), // Firebase Auth UID
  email: text('email').notNull(),
  name: text('name').default('Amazon Seller'),
  avatarUrl: text('avatar_url'),
  apiKeyPrefix: text('api_key_prefix'),
  apiKeyHash: text('api_key_hash'),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

export const sessions = pgTable('sessions', {
  id: serial('id').primaryKey(),
  userId: integer('user_id')
    .references(() => users.id, { onDelete: 'cascade' })
    .notNull(),
  token: text('token').notNull().unique(),
  ipAddress: text('ip_address'),
  userAgent: text('user_agent'),
  expiresAt: timestamp('expires_at').notNull(),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

export const accounts = pgTable('accounts', {
  id: serial('id').primaryKey(),
  userId: integer('user_id')
    .references(() => users.id, { onDelete: 'cascade' })
    .notNull(),
  providerId: text('provider_id').notNull(),
  accountId: text('account_id').notNull(),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

export const verifications = pgTable('verifications', {
  id: serial('id').primaryKey(),
  identifier: text('identifier').notNull(),
  value: text('value').notNull(),
  expiresAt: timestamp('expires_at').notNull(),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

// 2. Subscriptions & Credit Ledger
export const subscriptions = pgTable('subscriptions', {
  id: serial('id').primaryKey(),
  userId: integer('user_id')
    .references(() => users.id, { onDelete: 'cascade' })
    .notNull()
    .unique(),
  stripeCustomerId: text('stripe_customer_id').notNull(),
  stripeSubscriptionId: text('stripe_subscription_id'),
  plan: text('plan').default('pro').notNull(), // 'starter' | 'pro' | 'scale'
  status: text('status').default('active').notNull(), // 'active' | 'trialing' | 'past_due' | 'canceled'
  creditsRemaining: integer('credits_remaining').default(500).notNull(),
  creditsMonthlyQuota: integer('credits_monthly_quota').default(500).notNull(),
  currentPeriodEnd: timestamp('current_period_end').notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});

export const creditLedger = pgTable(
  'credit_ledger',
  {
    id: serial('id').primaryKey(),
    userId: integer('user_id')
      .references(() => users.id, { onDelete: 'cascade' })
      .notNull(),
    jobId: integer('job_id'),
    delta: integer('delta').notNull(), // e.g. -1 for extraction, +1 for refund, +500 for plan top-up
    balanceAfter: integer('balance_after').notNull(),
    reason: text('reason').notNull(),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [index('credit_ledger_user_idx').on(table.userId)]
);

// 3. Cached Amazon Products (Unique by marketplace + asin)
export const products = pgTable(
  'products',
  {
    id: serial('id').primaryKey(),
    marketplace: text('marketplace').notNull(), // e.g. 'amazon.com', 'amazon.co.uk', 'amazon.de'
    asin: text('asin').notNull(), // 10-character alphanumeric ASIN
    canonicalUrl: text('canonical_url').notNull(),
    title: text('title').notNull(),
    brand: text('brand').notNull(),
    imageUrl: text('image_url').notNull(),
    price: text('price').notNull(),
    averageRating: numeric('average_rating', { precision: 3, scale: 2 }).notNull(),
    totalReviews: integer('total_reviews').default(0).notNull(),
    ratingBreakdown: jsonb('rating_breakdown').$type<RatingBreakdown>().notNull(),
    aiSummary: jsonb('ai_summary').$type<AiReviewSummary | null>(),
    lastFetchedAt: timestamp('last_fetched_at').defaultNow().notNull(),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('products_marketplace_asin_uidx').on(table.marketplace, table.asin),
  ]
);

// 4. Async Extraction Jobs
export const extractionJobs = pgTable(
  'extraction_jobs',
  {
    id: serial('id').primaryKey(),
    userId: integer('user_id')
      .references(() => users.id, { onDelete: 'cascade' })
      .notNull(),
    productId: integer('product_id').references(() => products.id, {
      onDelete: 'set null',
    }),
    sourceUrl: text('source_url').notNull(),
    resolvedAsin: text('resolved_asin'),
    resolvedMarketplace: text('resolved_marketplace'),
    status: text('status').default('pending').notNull(), // 'pending' | 'resolving' | 'fetching' | 'completed' | 'failed'
    cacheHit: boolean('cache_hit').default(false).notNull(),
    providerUsed: text('provider_used').default('mock').notNull(),
    creditsCharged: integer('credits_charged').default(1).notNull(),
    creditsRefunded: boolean('credits_refunded').default(false).notNull(),
    progressCurrent: integer('progress_current').default(0).notNull(),
    progressTotal: integer('progress_total').default(0).notNull(),
    errorMessage: text('error_message'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    completedAt: timestamp('completed_at'),
  },
  (table) => [
    index('extraction_jobs_user_idx').on(table.userId),
    index('extraction_jobs_product_idx').on(table.productId),
  ]
);

// 5. Extracted Reviews (Unique by productId + reviewId for deduplication)
export const reviews = pgTable(
  'reviews',
  {
    id: serial('id').primaryKey(),
    productId: integer('product_id')
      .references(() => products.id, { onDelete: 'cascade' })
      .notNull(),
    reviewId: text('review_id').notNull(),
    reviewerName: text('reviewer_name').notNull(),
    rating: integer('rating').notNull(), // 1 to 5
    title: text('title').notNull(),
    body: text('body').notNull(),
    reviewDate: text('review_date').notNull(), // YYYY-MM-DD
    verifiedPurchase: boolean('verified_purchase').default(true).notNull(),
    helpfulVotes: integer('helpful_votes').default(0).notNull(),
    variant: text('variant'),
    mediaUrls: jsonb('media_urls').$type<string[]>().default([]).notNull(),
    vineVoice: boolean('vine_voice').default(false).notNull(),
    country: text('country').default('United States').notNull(),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('reviews_product_review_uidx').on(table.productId, table.reviewId),
    index('reviews_product_rating_idx').on(table.productId, table.rating),
  ]
);

// Relations
export const usersRelations = relations(users, ({ one, many }) => ({
  subscription: one(subscriptions, {
    fields: [users.id],
    references: [subscriptions.userId],
  }),
  ledgerEntries: many(creditLedger),
  extractionJobs: many(extractionJobs),
}));

export const productsRelations = relations(products, ({ many }) => ({
  reviews: many(reviews),
  extractionJobs: many(extractionJobs),
}));

export const extractionJobsRelations = relations(extractionJobs, ({ one }) => ({
  user: one(users, {
    fields: [extractionJobs.userId],
    references: [users.id],
  }),
  product: one(products, {
    fields: [extractionJobs.productId],
    references: [products.id],
  }),
}));

export const reviewsRelations = relations(reviews, ({ one }) => ({
  product: one(products, {
    fields: [reviews.productId],
    references: [products.id],
  }),
}));
