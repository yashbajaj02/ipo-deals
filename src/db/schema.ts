import {
  pgTable,
  uuid,
  varchar,
  numeric,
  integer,
  date,
  timestamp,
  boolean,
  text,
  jsonb,
  pgEnum,
  index,
  uniqueIndex,
} from 'drizzle-orm/pg-core';
import { relations, sql } from 'drizzle-orm';

// Enums
export const ipoStatusEnum = pgEnum('ipo_status', [
  'UPCOMING',
  'OPEN',
  'CLOSED',
  'LISTED',
]);

export const ipoCategoryEnum = pgEnum('ipo_category', [
  'MAINBOARD', // Eligible for public listing feeds
  'SME',       // Strictly excluded from public user experience
  'UNKNOWN',   // Held in unverified/staging state; not published
]);

export const verificationStatusEnum = pgEnum('verification_status', [
  'UNVERIFIED',
  'PROVISIONAL',
  'VERIFIED',
]);

// Core Users Table
export const users = pgTable('users', {
  id: uuid('id').defaultRandom().primaryKey(),
  email: varchar('email', { length: 255 }).notNull().unique(),
  createdAt: timestamp('created_at', { withTimezone: true })
    .defaultNow()
    .notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true })
    .defaultNow()
    .notNull(),
});

// Profiles Table
export const profiles = pgTable('profiles', {
  id: uuid('id').defaultRandom().primaryKey(),
  userId: uuid('user_id')
    .notNull()
    .references(() => users.id, { onDelete: 'cascade' }),
  displayName: varchar('display_name', { length: 100 }),
  avatarUrl: text('avatar_url'),
  googleId: varchar('google_id', { length: 255 }),
  preferences: jsonb('preferences').default({}),
  termsAcceptedAt: timestamp('terms_accepted_at', { withTimezone: true }),
  termsVersion: varchar('terms_version', { length: 20 }),
  privacyAcceptedAt: timestamp('privacy_accepted_at', { withTimezone: true }),
  privacyVersion: varchar('privacy_version', { length: 20 }),
  createdAt: timestamp('created_at', { withTimezone: true })
    .defaultNow()
    .notNull(),
});

// User PAN Cards Table (Secure server-side storage)
export const userPans = pgTable(
  'user_pans',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    holderName: varchar('holder_name', { length: 255 }).notNull(),
    panNumber: text('pan_number').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    index('idx_user_pans_user_id').on(table.userId),
  ]
);

// User Device Sessions Table (Real server-side session tracking)
export const userSessions = pgTable(
  'user_sessions',
  {
    id: varchar('id', { length: 255 }).primaryKey(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    deviceType: varchar('device_type', { length: 50 }).default('mobile').notNull(),
    deviceName: varchar('device_name', { length: 255 }).notNull(),
    userAgent: text('user_agent'),
    ipAddress: varchar('ip_address', { length: 100 }),
    createdAt: timestamp('created_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
    lastActiveAt: timestamp('last_active_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  },
  (table) => [
    index('idx_user_sessions_user_id').on(table.userId),
  ]
);

// IPO Main Entity Table
export const ipos = pgTable(
  'ipos',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    companyName: varchar('company_name', { length: 255 }).notNull(),
    symbol: varchar('symbol', { length: 50 }),
    isin: varchar('isin', { length: 20 }),
    isArchived: boolean('is_archived').default(false).notNull(),
    currentMarketPrice: numeric('current_market_price', { precision: 10, scale: 2 }),
    currentGainPct: numeric('current_gain_pct', { precision: 6, scale: 2 }),
    listingGainPct: numeric('listing_gain_pct', { precision: 6, scale: 2 }),
    slug: varchar('slug', { length: 255 }).notNull().unique(),
    category: ipoCategoryEnum('category').default('UNKNOWN').notNull(),
    status: ipoStatusEnum('status').default('UPCOMING').notNull(),
    priceBandMin: numeric('price_band_min', { precision: 10, scale: 2 }),
    priceBandMax: numeric('price_band_max', { precision: 10, scale: 2 }),
    lotSize: integer('lot_size'),
    issueSizeCrores: numeric('issue_size_crores', { precision: 10, scale: 2 }),
    freshIssueCrores: numeric('fresh_issue_crores', { precision: 10, scale: 2 }),
    ofsCrores: numeric('ofs_crores', { precision: 10, scale: 2 }),
    faceValue: numeric('face_value', { precision: 6, scale: 2 }),
    retailQuotaPercent: numeric('retail_quota_percent', { precision: 5, scale: 2 }),
    qibQuotaPercent: numeric('qib_quota_percent', { precision: 5, scale: 2 }),
    niiQuotaPercent: numeric('nii_quota_percent', { precision: 5, scale: 2 }),
    drhpUrl: text('drhp_url'),
    rhpUrl: text('rhp_url'),
    listingExchange: varchar('listing_exchange', { length: 100 }),
    registrar: varchar('registrar', { length: 255 }),
    registrarUrl: text('registrar_url'),
    logoUrl: text('logo_url'),
    logoSource: varchar('logo_source', { length: 50 }),
    logoFetchedAt: timestamp('logo_fetched_at', { withTimezone: true }),
    officialWebsite: text('official_website'),
    logoAttemptedAt: timestamp('logo_attempted_at', { withTimezone: true }),
    logoStatus: varchar('logo_status', { length: 20 }),
    lastPreListingRumor: numeric('last_pre_listing_rumor', { precision: 10, scale: 2 }),
    lastPreListingRumorAt: timestamp('last_pre_listing_rumor_at', { withTimezone: true }),
    description: text('description'),
    strengths: jsonb('strengths'),
    risks: jsonb('risks'),
    aiDescription: text('ai_description'),
    aiSourceHash: varchar('ai_source_hash', { length: 64 }),
    aiGeneratedAt: timestamp('ai_generated_at', { withTimezone: true }),
    aiModelVersion: varchar('ai_model_version', { length: 50 }),
    sourceMetadata: jsonb('source_metadata').default({}).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    index('idx_ipos_status_category').on(table.status, table.category),
    uniqueIndex('uq_ipos_active_isin').on(sql`upper(${table.isin})`).where(sql`${table.isin} ~* '^[A-Z]{2}[A-Z0-9]{9}[0-9]$' AND ${table.isArchived} = false`),
    uniqueIndex('uq_ipos_active_symbol').on(sql`upper(btrim(${table.symbol}))`).where(sql`${table.symbol} IS NOT NULL AND btrim(${table.symbol}) <> '' AND upper(btrim(${table.symbol})) NOT IN ('UNKNOWN', 'TBD', 'N/A', 'NA') AND ${table.isArchived} = false`),
  ]
);

export const ipoStagingRecords = pgTable('ipo_staging_records', {
  id: uuid('id').defaultRandom().primaryKey(),
  fingerprint: varchar('fingerprint', { length: 500 }).notNull().unique(),
  providerId: varchar('provider_id', { length: 100 }).notNull(),
  companyName: varchar('company_name', { length: 255 }).notNull(),
  symbol: varchar('symbol', { length: 50 }),
  isin: varchar('isin', { length: 20 }),
  reason: varchar('reason', { length: 255 }).notNull(),
  payload: jsonb('payload').notNull(),
  firstSeenAt: timestamp('first_seen_at', { withTimezone: true }).defaultNow().notNull(),
  lastSeenAt: timestamp('last_seen_at', { withTimezone: true }).defaultNow().notNull(),
}, (table) => [index('idx_ipo_staging_last_seen').on(table.lastSeenAt)]);

// IPO Dates Table
export const ipoDates = pgTable('ipo_dates', {
  id: uuid('id').defaultRandom().primaryKey(),
  ipoId: uuid('ipo_id')
    .notNull()
    .references(() => ipos.id, { onDelete: 'cascade' }),
  offerStartDate: date('offer_start_date'),
  offerEndDate: date('offer_end_date'),
  allotmentDate: date('allotment_date'),
  unblockingDate: date('unblocking_date'),
  creditToDematDate: date('credit_to_demat_date'),
  listingDate: date('listing_date'),
  updatedAt: timestamp('updated_at', { withTimezone: true })
    .defaultNow()
    .notNull(),
}, (table) => [uniqueIndex('uq_ipo_dates_ipo_id').on(table.ipoId)]);

// Data Sources Table
export const dataSources = pgTable('data_sources', {
  id: uuid('id').defaultRandom().primaryKey(),
  providerName: varchar('provider_name', { length: 100 }).notNull().unique(),
  isActive: boolean('is_active').default(true).notNull(),
  priorityRank: integer('priority_rank').default(1).notNull(), // lower = higher priority
  createdAt: timestamp('created_at', { withTimezone: true })
    .defaultNow()
    .notNull(),
});

// Grey Market Premium (GMP) History Table
export const ipoGmpHistory = pgTable(
  'ipo_gmp_history',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    ipoId: uuid('ipo_id')
      .notNull()
      .references(() => ipos.id, { onDelete: 'cascade' }),
    snapshotDateIst: date('snapshot_date_ist').notNull(),
    dataSourceId: uuid('data_source_id').references(() => dataSources.id),
    gmpAmount: numeric('gmp_amount', { precision: 10, scale: 2 }).notNull(),
    gmpPercentage: numeric('gmp_percentage', { precision: 6, scale: 2 }).notNull(),
    estimatedListingPrice: numeric('estimated_listing_price', {
      precision: 10,
      scale: 2,
    }),
    sourceTimestamp: timestamp('source_timestamp', { withTimezone: true }).notNull(),
    fetchedTimestamp: timestamp('fetched_timestamp', { withTimezone: true })
      .defaultNow()
      .notNull(),
    verificationStatus: verificationStatusEnum('verification_status')
      .default('UNVERIFIED')
      .notNull(),
    confidenceScore: numeric('confidence_score', { precision: 3, scale: 2 }).default(
      '1.00'
    ),
  },
  (table) => [
    uniqueIndex('uq_ipo_gmp_history_ipo_date').on(table.ipoId, table.snapshotDateIst),
  ]
);

// Subscription History Table (QIB, NII, Retail, Total)
export const ipoSubscriptionHistory = pgTable(
  'ipo_subscription_history',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    ipoId: uuid('ipo_id')
      .notNull()
      .references(() => ipos.id, { onDelete: 'cascade' }),
    dataSourceId: uuid('data_source_id').references(() => dataSources.id),
    snapshotTimestamp: timestamp('snapshot_timestamp', {
      withTimezone: true,
    }).notNull(),
    qibSubscription: numeric('qib_subscription', { precision: 8, scale: 2 }),
    niiSubscription: numeric('nii_subscription', { precision: 8, scale: 2 }),
    bNiiSubscription: numeric('b_nii_subscription', { precision: 8, scale: 2 }), // Big NII (>10L)
    sNiiSubscription: numeric('s_nii_subscription', { precision: 8, scale: 2 }), // Small NII (2L-10L)
    retailSubscription: numeric('retail_subscription', { precision: 8, scale: 2 }),
    employeeSubscription: numeric('employee_subscription', { precision: 8, scale: 2 }),
    shareholderSubscription: numeric('shareholder_subscription', { precision: 8, scale: 2 }),
    totalSubscription: numeric('total_subscription', { precision: 8, scale: 2 }).notNull(),
    sharesOffered: integer('shares_offered'),
    sharesBid: integer('shares_bid'),
    fetchedTimestamp: timestamp('fetched_timestamp', { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    uniqueIndex('uq_ipo_subscription_history_ipo_id').on(table.ipoId),
  ]
);

// Listing Results & Comparison Table
export const ipoListingResults = pgTable('ipo_listing_results', {
  id: uuid('id').defaultRandom().primaryKey(),
  ipoId: uuid('ipo_id')
    .notNull()
    .unique()
    .references(() => ipos.id, { onDelete: 'cascade' }),
  issuePrice: numeric('issue_price', { precision: 10, scale: 2 }).notNull(),
  listingPrice: numeric('listing_price', { precision: 10, scale: 2 }).notNull(),
  finalGmpBeforeListing: numeric('final_gmp_before_listing', {
    precision: 10,
    scale: 2,
  }),
  gmpVsActualVariance: numeric('gmp_vs_actual_variance', {
    precision: 6,
    scale: 2,
  }),
  listedDate: date('listed_date').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true })
    .defaultNow()
    .notNull(),
});

// One live market quote per IPO. The row is replaced on every successful CMP sync.
export const ipoMarketQuotes = pgTable('ipo_market_quotes', {
  ipoId: uuid('ipo_id').primaryKey().references(() => ipos.id, { onDelete: 'cascade' }),
  source: varchar('source', { length: 100 }),
  ltp: numeric('ltp', { precision: 10, scale: 2 }).notNull(),
  change: numeric('change', { precision: 10, scale: 2 }),
  changePercent: numeric('change_percent', { precision: 8, scale: 2 }),
  previousClose: numeric('previous_close', { precision: 10, scale: 2 }),
  volume: numeric('volume', { precision: 20, scale: 0 }),
  lastUpdated: timestamp('last_updated', { withTimezone: true }).notNull(),
  fetchedAt: timestamp('fetched_at', { withTimezone: true }).defaultNow().notNull(),
});



// Ingestion Audit Logs Table
export const ingestionLogs = pgTable('ingestion_logs', {
  id: uuid('id').defaultRandom().primaryKey(),
  dataSourceId: uuid('data_source_id').references(() => dataSources.id),
  status: varchar('status', { length: 20 }).notNull(), // 'SUCCESS', 'FAILED', 'CONFLICT'
  recordsProcessed: integer('records_processed').default(0),
  details: jsonb('details'),
  createdAt: timestamp('created_at', { withTimezone: true })
    .defaultNow()
    .notNull(),
});

// Automatic IPO Action Scores Table (Backend Automatic Action Engine)
export const ipoActionScores = pgTable(
  'ipo_action_scores',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    ipoId: uuid('ipo_id')
      .notNull()
      .unique()
      .references(() => ipos.id, { onDelete: 'cascade' }),
    score: numeric('score', { precision: 5, scale: 2 }).notNull(),
    action: varchar('action', { length: 20 }).notNull(), // 'APPLY' | 'MAY_APPLY' | 'AVOID'
    confidence: varchar('confidence', { length: 10 }).notNull(), // 'HIGH' | 'MEDIUM' | 'LOW'
    gmpScore: numeric('gmp_score', { precision: 5, scale: 2 }),
    qibScore: numeric('qib_score', { precision: 5, scale: 2 }),
    niiScore: numeric('nii_score', { precision: 5, scale: 2 }),
    financialScore: numeric('financial_score', { precision: 5, scale: 2 }),
    valuationScore: numeric('valuation_score', { precision: 5, scale: 2 }),
    issueStructureScore: numeric('issue_structure_score', { precision: 5, scale: 2 }),
    riskScore: numeric('risk_score', { precision: 5, scale: 2 }),
    explanations: jsonb('explanations'),
    engineVersion: varchar('engine_version', { length: 20 }).default('1.0').notNull(),
    calculatedAt: timestamp('calculated_at', { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    index('idx_action_scores_ipo_id').on(table.ipoId),
  ]
);

// Drizzle Relations
export const iposRelations = relations(ipos, ({ one, many }) => ({
  dates: one(ipoDates, {
    fields: [ipos.id],
    references: [ipoDates.ipoId],
  }),
  gmpHistory: many(ipoGmpHistory),
  subscriptionHistory: many(ipoSubscriptionHistory),
  listingResult: one(ipoListingResults, {
    fields: [ipos.id],
    references: [ipoListingResults.ipoId],
  }),
  marketQuote: one(ipoMarketQuotes, {
    fields: [ipos.id],
    references: [ipoMarketQuotes.ipoId],
  }),
  actionScore: one(ipoActionScores, {
    fields: [ipos.id],
    references: [ipoActionScores.ipoId],
  }),
}));

