import type { IssueResearch } from '@/lib/data/research-summary';

/**
 * ==============================================================================
 * CORE IPO TYPES & INTERFACES
 * ==============================================================================
 * Production types for IPO checking, tracking, and detail views.
 * Data is populated strictly from Neon PostgreSQL cache / API.
 * ==============================================================================
 */

export interface IpoGmpPoint {
  date: string;
  gmpAmount: number;
  gmpPercentage: number;
}

export interface IpoSubscriptionData {
  qib?: number;
  sNii?: number;
  bNii?: number;
  niiTotal?: number;
  retail?: number;
  employee?: number;
  shareholder?: number;
  total: number;
  retailAllotmentProbability?: number;
  totalDemandInCrores?: number;
  lastUpdated?: string;
}

export interface IpoDatesData {
  offerStartDate?: string;
  offerEndDate?: string;
  allotmentDate?: string;
  refundDate?: string;
  unblockingDate?: string;
  creditDate?: string;
  creditToDematDate?: string;
  listingDate?: string;
  upiMandateDeadline?: string;
}

export interface IpoListingData {
  issuePrice?: number;
  listingPrice?: number;
  gainLossPercent?: number;
  finalGmp?: number;
  gmpVariance?: number;
}

export interface IpoMarketQuote {
  source?: string;
  ltp?: number;
  /** Exact listing/opening price, only when the source explicitly returns it. */
  listingPrice?: number;
  change?: number;
  changePercent?: number;
  previousClose?: number;
  volume?: number;
  lastUpdated?: string;
}

export type IpoFeedStage = 'UPCOMING' | 'CURRENT' | 'CLOSED' | 'PAST';

export interface IpoItem {
  id: string;
  companyName: string;
  symbol: string;
  slug: string;
  category: 'MAINBOARD' | 'SME';
  status: 'OPEN' | 'UPCOMING' | 'CLOSED' | 'LISTED';
  feedStage?: IpoFeedStage;
  pastDate?: string;
  priceBandMin?: number;
  priceBandMax?: number;
  issuePrice?: number;
  lotSize?: number;
  minInvestment?: number;
  issueSizeCrores?: number;
  freshIssueCrores?: number;
  ofsCrores?: number;
  faceValue?: number;
  retailQuotaPercent?: number;
  qibQuotaPercent?: number;
  niiQuotaPercent?: number;
  drhpUrl?: string;
  rhpUrl?: string;
  listingExchange?: string;
  registrar?: string;
  registrarUrl?: string;
  logoUrl?: string;
  logoSource?: string;
  logoFetchedAt?: string;
  logoStatus?: 'verified' | 'not_found' | 'error';
  lastPreListingRumor?: number;
  lastPreListingRumorAt?: string;
  description?: string;
  aiDescription?: string;
  aiResearchSources?: Array<{ title: string; url: string }>;
  issueResearch?: IssueResearch;
  researchProviders?: { about?: string | null; issue?: Partial<Record<keyof IssueResearch, string>> };
  sourceMetadata?: { fields?: Record<string, { provider: string; source: string; official: boolean; fetchedAt: string; indicative?: boolean }> };
  strengths?: string[];
  risks?: string[];
  dates: IpoDatesData;
  gmp?: {
    amount: number;
    percentage: number;
    estimatedListingPrice?: number;
    estimatedGainPercent?: number;
    trend?: 'up' | 'down' | 'flat';
    source?: string;
    sourceTimestamp?: string;
    /** True when the quote is historical and must not be presented as live GMP. */
    isStale?: boolean;
    staleReason?: string;
    history?: IpoGmpPoint[];
  };
  subscription?: IpoSubscriptionData;
  listing?: IpoListingData;
  marketQuote?: IpoMarketQuote;
  daysRemaining?: number;
  closingTag?: string;
  logoText?: string;
  logoBg?: string;

  // Backend Automatic Action Engine fields
  action?: IpoAction;
  actionScore?: number;
  actionConfidence?: IpoActionConfidence;
  actionBreakdown?: IpoActionBreakdown;
}

export type IpoAction = 'APPLY' | 'MAY_APPLY' | 'AVOID';
export type IpoActionConfidence = 'HIGH' | 'MEDIUM' | 'LOW';

export interface IpoActionComponentScore {
  score: number;
  maxScore: number;
  available: boolean;
  reason: string;
}

export interface IpoActionBreakdown {
  gmp: IpoActionComponentScore;
  qib: IpoActionComponentScore;
  nii: IpoActionComponentScore;
  financials: IpoActionComponentScore;
  valuation: IpoActionComponentScore;
  issueStructure: IpoActionComponentScore;
  risks: IpoActionComponentScore;
}

export interface IpoActionScoreData {
  action: IpoAction;
  score: number;
  confidence: IpoActionConfidence;
  breakdown: IpoActionBreakdown;
  calculatedAt?: string;
  engineVersion?: string;
}
