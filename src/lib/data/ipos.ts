import { gainFromUpperPriceBand, hasListingStarted, isBeforeListing } from '@/lib/ipo-prices';
import { getISTTimeString } from '@/lib/ingestion/offer-window';
import { getIpoFeedStage, getPastIpoDate } from '@/lib/ipo-feed-stage';
import { db, isDatabaseConfigured } from '@/db';
import {
  dataSources,
  ipos,
  ipoDates,
  ipoGmpHistory,
  ipoSubscriptionHistory,
  ipoListingResults,
  ipoActionScores,
} from '@/db/schema';
import { desc, and, eq, gte, lte, isNotNull, ne, inArray } from 'drizzle-orm';
import { IpoItem, IpoGmpPoint, IpoAction, IpoActionConfidence, IpoActionBreakdown } from '@/types/ipo';
import { compareIpoByDateAsc } from '@/lib/utils';
import { readMarketQuoteSnapshot } from './market-quote-snapshot';
import { readResearchSummary } from './research-summary';
import { calculateIpoActionScore } from '@/lib/services/ipo-action-engine';
import { isCanonicalIpo } from '@/lib/ingestion/canonical';
export { compareIpoByDateAsc };

function formatGmpProvider(provider: string | null): string | undefined {
  if (provider === 'ipo_guru') return 'IPO Guru';
  if (provider === 'ipo_alerts') return 'IPO Alerts';
  return provider ?? undefined;
}

function canonicalRecordScore(item: typeof ipos.$inferSelect): number {
  return (item.isin ? 4 : 0)
    + (item.symbol && !['UNKNOWN', 'TBD', 'N/A', 'NA'].includes(item.symbol.toUpperCase()) ? 2 : 0)
    + (item.logoUrl ? 1 : 0)
    + (item.rhpUrl || item.drhpUrl ? 1 : 0)
    + (item.updatedAt ? item.updatedAt.getTime() / 1e13 : 0);
}

/**
 * A read-time identity must be stable. Legal-name normalization is deliberately
 * not used here: two issuers can share a short name, while provider slugs can
 * change. Prefer exchange identifiers and only use the row slug as a final key.
 */
function stableIpoIdentity(item: typeof ipos.$inferSelect): string {
  const isin = item.isin?.trim().toUpperCase();
  if (isin) return `isin:${isin}`;
  const symbol = item.symbol?.trim().toUpperCase();
  if (symbol && !['UNKNOWN', 'TBD', 'N/A', 'NA'].includes(symbol)) return `symbol:${symbol}`;
  return `slug:${item.slug.trim().toLowerCase()}`;
}

const GMP_STALE_AFTER_MS = 24 * 60 * 60 * 1000;

function gmpStaleState(row: GmpQuote | null, status: IpoItem['status'], feedStage?: IpoItem['feedStage']): { isStale: boolean; reason?: string } {
  if (!row) return { isStale: false };
  if (status === 'LISTED' || feedStage === 'PAST') {
    return { isStale: true, reason: 'IPO is listed' };
  }
  if (!row.sourceTimestamp || Date.now() - row.sourceTimestamp.getTime() > GMP_STALE_AFTER_MS) {
    return { isStale: true, reason: 'Quote older than 24 hours' };
  }
  return { isStale: false };
}

function frozenPreListingGmp(item: typeof ipos.$inferSelect, priceBandMax?: number): IpoItem['gmp'] {
  if (item.lastPreListingRumor == null || !['CLOSED', 'LISTED'].includes(item.status)) return undefined;
  const amount = Number(item.lastPreListingRumor);
  if (!Number.isFinite(amount)) return undefined;
  const date = item.lastPreListingRumorAt;
  return {
    amount,
    percentage: priceBandMax && priceBandMax > 0 ? amount / priceBandMax * 100 : 0,
    estimatedListingPrice: priceBandMax != null ? priceBandMax + amount : undefined,
    source: 'IPO Guru',
    sourceTimestamp: date?.toISOString(),
    isStale: true,
    staleReason: 'Last saved pre-listing Rumors quote',
    history: date ? [{ date: formatDateToIST(date) || date.toISOString().slice(0, 10), gmpAmount: amount, gmpPercentage: priceBandMax && priceBandMax > 0 ? amount / priceBandMax * 100 : 0 }] : [],
  };
}

function selectGmpQuotes() {
  return db
    .select({ quote: ipoGmpHistory, provider: dataSources.providerName })
    .from(ipoGmpHistory)
    .leftJoin(dataSources, eq(ipoGmpHistory.dataSourceId, dataSources.id));
}

type GmpQuote = typeof ipoGmpHistory.$inferSelect & { provider: string | null };

export function getISTDateString(d: Date = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(d);
}

export function getDaysPriorIST(dateStr: string, days: number = 7): string {
  const d = new Date(`${dateStr}T12:00:00Z`);
  d.setDate(d.getDate() - days);
  return d.toISOString().split('T')[0];
}


/**
 * ==============================================================================
 * SERVER-SIDE / NEON CACHE DATA ACCESS LAYER
 * ==============================================================================
 * Rule: User pages must read from Neon/cache, NOT directly from external APIs.
 * If Neon has ingested records, returns them. Otherwise returns empty array.
 * ==============================================================================
 */

export function formatDateToIST(val: unknown): string | undefined {
  if (!val) return undefined;
  if (typeof val === 'string') {
    const trimmed = val.trim();
    if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
      return trimmed;
    }
    if (trimmed.includes('T')) {
      const d = new Date(trimmed);
      if (!isNaN(d.getTime())) {
        return new Intl.DateTimeFormat('en-CA', {
          timeZone: 'Asia/Kolkata',
          year: 'numeric',
          month: '2-digit',
          day: '2-digit',
        }).format(d);
      }
    }
    // Try Date.parse for formats like "22 Sep 2026"
    const parsed = Date.parse(trimmed);
    if (!isNaN(parsed)) {
      const d = new Date(parsed);
      return new Intl.DateTimeFormat('en-CA', {
        timeZone: 'Asia/Kolkata',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
      }).format(d);
    }
  }
  if (val instanceof Date && !isNaN(val.getTime())) {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Kolkata',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(val);
  }
  return undefined;
}

export function calculateIpoLifecycleStatus(
  status: 'UPCOMING' | 'OPEN' | 'CLOSED' | 'LISTED',
  offerStartDate?: string,
  offerEndDate?: string,
  listingDate?: string,
  istToday = getISTDateString(),
  istTime = getISTTimeString(),
): 'UPCOMING' | 'OPEN' | 'CLOSED' | 'LISTED' {
  // 1. Listed: listing date has passed (or is today)
  if (hasListingStarted(listingDate, istToday, istTime)) {
    return 'LISTED';
  }
  if (status === 'LISTED' && !listingDate && (!offerStartDate || istToday >= offerStartDate)) {
    return 'LISTED';
  }

  // 2. Upcoming: opening date is in the future
  if (offerStartDate && istToday < offerStartDate) {
    return 'UPCOMING';
  }

  // Offers remain open through the published close date until the exchange
  // application window closes at 17:30 IST.
  if (offerEndDate && offerEndDate === istToday && istTime >= '17:30') {
    return 'CLOSED';
  }

  // 3. Open: current date is between opening and closing dates (inclusive)
  if (offerStartDate && offerEndDate && istToday >= offerStartDate && istToday <= offerEndDate) {
    return 'OPEN';
  }
  if (offerStartDate && !offerEndDate && istToday === offerStartDate) {
    return 'OPEN';
  }

  // 4. Closed: closing date has passed and listing has not happened
  if (offerEndDate && istToday > offerEndDate) {
    return 'CLOSED';
  }

  // Fallback to persisted database/provider status when lifecycle dates are missing
  return status || 'UPCOMING';
}


export async function getIposFromDatabaseOrFallback(): Promise<IpoItem[]> {
  if (!isDatabaseConfigured()) {
    return [];
  }

  try {
    const [allIpos, allDates, allGmp, allSubs, allListings, allActionScores] = await Promise.all([
      db.select().from(ipos),
      db.select().from(ipoDates),
      selectGmpQuotes().orderBy(desc(ipoGmpHistory.sourceTimestamp), desc(ipoGmpHistory.fetchedTimestamp)),
      db.select().from(ipoSubscriptionHistory).orderBy(desc(ipoSubscriptionHistory.snapshotTimestamp), desc(ipoSubscriptionHistory.fetchedTimestamp)),
      db.select().from(ipoListingResults),
      db.select().from(ipoActionScores),
    ]);

    if (!allIpos || allIpos.length === 0) {
      return [];
    }

    // Index related records by ipoId for O(1) lookup
    const datesMap = new Map<string, typeof ipoDates.$inferSelect>();
    for (const d of allDates) {
      if (!datesMap.has(d.ipoId)) datesMap.set(d.ipoId, d);
    }

    const gmpHistoryMap = new Map<string, GmpQuote[]>();
    for (const { quote, provider } of allGmp) {
      if (!gmpHistoryMap.has(quote.ipoId)) gmpHistoryMap.set(quote.ipoId, []);
      gmpHistoryMap.get(quote.ipoId)!.push({ ...quote, provider });
    }

    const subsMap = new Map<string, typeof ipoSubscriptionHistory.$inferSelect>();
    for (const s of allSubs) {
      if (!subsMap.has(s.ipoId)) subsMap.set(s.ipoId, s);
    }

    const listingMap = new Map<string, typeof ipoListingResults.$inferSelect>();
    for (const l of allListings) {
      if (!listingMap.has(l.ipoId)) listingMap.set(l.ipoId, l);
    }

    const actionScoresMap = new Map<string, typeof ipoActionScores.$inferSelect>();
    for (const a of allActionScores) {
      if (!actionScoresMap.has(a.ipoId)) actionScoresMap.set(a.ipoId, a);
    }

    // Deduplicate only when a stable identifier is identical. Never merge by a
    // normalized company name: that caused historical GMP from a provisional row
    // to appear on a different live IPO.
    const canonicalIdByIdentity = new Map<string, string>();
    for (const item of allIpos) {
      if (item.isArchived || !isCanonicalIpo(item)) continue;
      const key = stableIpoIdentity(item);
      const currentId = canonicalIdByIdentity.get(key);
      const current = currentId ? allIpos.find((candidate) => candidate.id === currentId) : undefined;
      if (!current || canonicalRecordScore(item) > canonicalRecordScore(current)) {
        canonicalIdByIdentity.set(key, item.id);
      }
    }

    // Map Neon DB records to IpoItem interface
    const asOfDate = getISTDateString();
    const activityCutoff = getDaysPriorIST(asOfDate, 7);
    const mapped: IpoItem[] = allIpos.flatMap((item) => {
      if (item.isArchived || !isCanonicalIpo(item)) return [];
      if (canonicalIdByIdentity.get(stableIpoIdentity(item)) !== item.id) return [];
      const d = datesMap.get(item.id);
      const preferredLogo = item;
      const ipoGmpRows = (gmpHistoryMap.get(item.id) || [])
        .sort((a, b) => b.sourceTimestamp.getTime() - a.sourceTimestamp.getTime());
      const s = subsMap.get(item.id);
      const l = listingMap.get(item.id);

      // Filter out invalid or artificial zero fallback GMP records
      const validGmpRows = ipoGmpRows.filter((row) => {
        if (!isBeforeListing(row.sourceTimestamp, formatDateToIST(d?.listingDate)) ||
            !isBeforeListing(row.fetchedTimestamp, formatDateToIST(d?.listingDate))) return false;
        if (row.gmpAmount == null || isNaN(Number(row.gmpAmount))) return false;
        const amt = Number(row.gmpAmount);
        const pct = Number(row.gmpPercentage || 0);
        return amt !== 0 || pct !== 0 || row.provider === 'ipo_guru' || row.provider === 'ipo_alerts';
      });

      const latestGmpRow = validGmpRows.length > 0 ? validGmpRows[0] : null;
      const gmpHistoryPoints: IpoGmpPoint[] = validGmpRows.map((row) => ({
        date: formatDateToIST(row.sourceTimestamp) || (row.sourceTimestamp ? row.sourceTimestamp.toISOString().split('T')[0] : '—'),
        gmpAmount: Number(row.gmpAmount),
        gmpPercentage: Number(row.gmpPercentage || 0),
      }));

      const offerStartDate = formatDateToIST(d?.offerStartDate);
      const offerEndDate = formatDateToIST(d?.offerEndDate);
      const allotmentDate = formatDateToIST(d?.allotmentDate);
      const refundDate = formatDateToIST(d?.unblockingDate);
      const creditDate = formatDateToIST(d?.creditToDematDate);
      const listingDate = formatDateToIST(d?.listingDate);

      const priceBandMin = item.priceBandMin != null && !isNaN(Number(item.priceBandMin)) ? Number(item.priceBandMin) : undefined;
      const priceBandMax = item.priceBandMax != null && !isNaN(Number(item.priceBandMax)) ? Number(item.priceBandMax) : undefined;
      const lotSize = item.lotSize != null && Number(item.lotSize) > 0 ? Number(item.lotSize) : undefined;
      const minInvestment = lotSize && priceBandMax ? lotSize * priceBandMax : undefined;

      const dynamicStatus = calculateIpoLifecycleStatus(
        item.status,
        offerStartDate,
        offerEndDate,
        listingDate,
        asOfDate,
        getISTTimeString()
      );

      const dates = { offerStartDate, offerEndDate, allotmentDate, listingDate };
      const pastDate = dynamicStatus === 'LISTED' ? getPastIpoDate(dates, asOfDate) : undefined;
      const feedStage = getIpoFeedStage(dynamicStatus);
      const gmpStaleness = gmpStaleState(latestGmpRow, dynamicStatus, feedStage);
      const liveGmpRow = gmpStaleness.isStale ? null : latestGmpRow;
      const retentionDate = listingDate ?? allotmentDate;
      if (feedStage === 'PAST' && (!retentionDate || retentionDate < activityCutoff)) {
        return [];
      }

      if (feedStage === 'UPCOMING' && (!offerStartDate || offerStartDate < asOfDate)) {
        // An undated offer must still be appearing in recent provider syncs.
        const lastSeen = formatDateToIST(item.updatedAt);
        if (!lastSeen || lastSeen < activityCutoff || (offerEndDate && offerEndDate < asOfDate)) {
          return [];
        }
      }

      if (feedStage === 'CURRENT' || feedStage === 'CLOSED') {
        // A stale provider status alone is not evidence of an active issue.
        const activityDate = offerEndDate ?? offerStartDate;
        const hasUpcomingMilestone = Boolean(
          (listingDate && listingDate >= asOfDate) || (allotmentDate && allotmentDate > asOfDate)
        );
        if (!hasUpcomingMilestone && (!activityDate || activityDate < activityCutoff)) {
          return [];
        }
      }

      // Action Score (Automatic IPO Action Engine v1.0)
      const cachedScore = actionScoresMap.get(item.id);
      let action: IpoAction;
      let actionScore: number;
      let actionConfidence: IpoActionConfidence;
      let actionBreakdown: IpoActionBreakdown;

      // A cached recommendation has no input fingerprint, so it cannot be
      // trusted while GMP rows exist: those rows may have changed since the
      // score was written, or the latest quote may now be stale. Recalculate
      // from the current read-layer inputs in that case. A cache without a GMP
      // component remains safe to reuse when the IPO has no GMP history.
      if (cachedScore && !latestGmpRow && cachedScore.gmpScore == null) {
        action = (cachedScore.action as IpoAction) || 'MAY_APPLY';
        actionScore = Number(cachedScore.score) || 50;
        actionConfidence = (cachedScore.confidence as IpoActionConfidence) || 'LOW';
        const exp = (cachedScore.explanations as Record<string, string>) || {};
        actionBreakdown = {
          gmp: {
            score: cachedScore.gmpScore != null ? Number(cachedScore.gmpScore) : 0,
            maxScore: 25,
            available: cachedScore.gmpScore != null,
            reason: exp.gmp || 'GMP & Trend evaluation',
          },
          qib: {
            score: cachedScore.qibScore != null ? Number(cachedScore.qibScore) : 0,
            maxScore: 20,
            available: cachedScore.qibScore != null,
            reason: exp.qib || 'Institutional subscription demand',
          },
          nii: {
            score: cachedScore.niiScore != null ? Number(cachedScore.niiScore) : 0,
            maxScore: 10,
            available: cachedScore.niiScore != null,
            reason: exp.nii || 'Non-institutional (NII/HNI) demand',
          },
          financials: {
            score: cachedScore.financialScore != null ? Number(cachedScore.financialScore) : 0,
            maxScore: 15,
            available: cachedScore.financialScore != null,
            reason: exp.financials || 'Financial performance track record',
          },
          valuation: {
            score: cachedScore.valuationScore != null ? Number(cachedScore.valuationScore) : 0,
            maxScore: 15,
            available: cachedScore.valuationScore != null,
            reason: exp.valuation || 'Issue pricing & valuation multiples',
          },
          issueStructure: {
            score: cachedScore.issueStructureScore != null ? Number(cachedScore.issueStructureScore) : 0,
            maxScore: 5,
            available: cachedScore.issueStructureScore != null,
            reason: exp.issueStructure || 'Issue structure and proceeds allocation',
          },
          risks: {
            score: cachedScore.riskScore != null ? Number(cachedScore.riskScore) : 0,
            maxScore: 10,
            available: cachedScore.riskScore != null,
            reason: exp.risks || 'Material risk factors evaluation',
          },
        };
      } else {
        const calculated = calculateIpoActionScore({
          id: item.id,
          companyName: item.companyName,
          category: item.category === 'SME' ? 'SME' : 'MAINBOARD',
          status: dynamicStatus,
          priceBandMin,
          priceBandMax,
          lotSize,
          issueSizeCrores: item.issueSizeCrores != null && !isNaN(Number(item.issueSizeCrores)) ? Number(item.issueSizeCrores) : undefined,
          freshIssueCrores: item.freshIssueCrores != null && !isNaN(Number(item.freshIssueCrores)) ? Number(item.freshIssueCrores) : undefined,
          ofsCrores: item.ofsCrores != null && !isNaN(Number(item.ofsCrores)) ? Number(item.ofsCrores) : undefined,
          description: item.description || undefined,
          strengths: Array.isArray(item.strengths) ? (item.strengths as string[]) : undefined,
          risks: Array.isArray(item.risks) ? (item.risks as string[]) : undefined,
          gmp: liveGmpRow
            ? {
                amount: Number(liveGmpRow.gmpAmount),
                percentage: Number(liveGmpRow.gmpPercentage || 0),
                history: gmpHistoryPoints,
              }
            : undefined,
          subscription: s && s.totalSubscription != null && !isNaN(Number(s.totalSubscription))
            ? {
                qib: s.qibSubscription != null && !isNaN(Number(s.qibSubscription)) ? Number(s.qibSubscription) : undefined,
                niiTotal: s.niiSubscription != null && !isNaN(Number(s.niiSubscription)) ? Number(s.niiSubscription) : undefined,
                bNii: s.bNiiSubscription != null && !isNaN(Number(s.bNiiSubscription)) ? Number(s.bNiiSubscription) : undefined,
                sNii: s.sNiiSubscription != null && !isNaN(Number(s.sNiiSubscription)) ? Number(s.sNiiSubscription) : undefined,
                retail: s.retailSubscription != null && !isNaN(Number(s.retailSubscription)) ? Number(s.retailSubscription) : undefined,
                total: Number(s.totalSubscription),
              }
            : undefined,
        });

        action = calculated.action;
        actionScore = calculated.score;
        actionConfidence = calculated.confidence;
        actionBreakdown = calculated.breakdown;
      }

      const research = readResearchSummary(item.aiDescription);
      return {
        id: item.id,
        action,
        actionScore,
        actionConfidence,
        actionBreakdown,
        companyName: item.companyName,
        symbol: item.symbol || item.slug.substring(0, 8).toUpperCase(),
        slug: item.slug,
        category: item.category === 'SME' ? 'SME' : 'MAINBOARD',
        status: dynamicStatus,
        feedStage,
        pastDate,
        priceBandMin,
        priceBandMax,
        issuePrice: l && Number(l.issuePrice) > 0
          ? Number(l.issuePrice)
          : priceBandMin && priceBandMax && priceBandMin === priceBandMax
          ? priceBandMax
          : undefined,
        lotSize,
        minInvestment,
        issueSizeCrores: item.issueSizeCrores != null && !isNaN(Number(item.issueSizeCrores)) ? Number(item.issueSizeCrores) : undefined,
        freshIssueCrores: item.freshIssueCrores != null && !isNaN(Number(item.freshIssueCrores)) ? Number(item.freshIssueCrores) : undefined,
        ofsCrores: item.ofsCrores != null && !isNaN(Number(item.ofsCrores)) ? Number(item.ofsCrores) : undefined,
        faceValue: item.faceValue != null && !isNaN(Number(item.faceValue)) ? Number(item.faceValue) : undefined,
        retailQuotaPercent: item.retailQuotaPercent != null && !isNaN(Number(item.retailQuotaPercent)) ? Number(item.retailQuotaPercent) : undefined,
        qibQuotaPercent: item.qibQuotaPercent != null && !isNaN(Number(item.qibQuotaPercent)) ? Number(item.qibQuotaPercent) : undefined,
        niiQuotaPercent: item.niiQuotaPercent != null && !isNaN(Number(item.niiQuotaPercent)) ? Number(item.niiQuotaPercent) : undefined,
        drhpUrl: item.drhpUrl || undefined,
        rhpUrl: item.rhpUrl || undefined,
        listingExchange: item.listingExchange || undefined,
        registrar: item.registrar || undefined,
        registrarUrl: item.registrarUrl || undefined,
        logoUrl: preferredLogo?.logoUrl || item.logoUrl || undefined,
        logoSource: preferredLogo?.logoSource || item.logoSource || undefined,
        logoFetchedAt: preferredLogo?.logoFetchedAt?.toISOString() || item.logoFetchedAt?.toISOString() || undefined,
        logoStatus: item.logoStatus === 'verified' || item.logoStatus === 'not_found' || item.logoStatus === 'error' ? item.logoStatus : undefined,
        lastPreListingRumor: item.lastPreListingRumor != null && Number.isFinite(Number(item.lastPreListingRumor)) ? Number(item.lastPreListingRumor) : undefined,
        lastPreListingRumorAt: item.lastPreListingRumorAt?.toISOString() || undefined,
        description: item.description || undefined,
        aiDescription: research.sources?.length ? research.text : undefined,
        aiResearchSources: research.sources,
        issueResearch: research.issue,
        researchProviders: research.providers,
        sourceMetadata: item.sourceMetadata as IpoItem['sourceMetadata'],
        strengths: Array.isArray(item.strengths) ? (item.strengths as string[]) : undefined,
        risks: Array.isArray(item.risks) ? (item.risks as string[]) : undefined,
        dates: {
          offerStartDate,
          offerEndDate,
          allotmentDate,
          refundDate,
          unblockingDate: refundDate,
          creditDate,
          creditToDematDate: creditDate,
          listingDate,
        },
        gmp: latestGmpRow
          ? {
              amount: Number(latestGmpRow.gmpAmount),
              percentage: Number(latestGmpRow.gmpPercentage || 0),
              estimatedListingPrice: latestGmpRow.estimatedListingPrice != null && !isNaN(Number(latestGmpRow.estimatedListingPrice))
                ? Number(latestGmpRow.estimatedListingPrice)
                : priceBandMax != null
                ? priceBandMax + Number(latestGmpRow.gmpAmount)
                : undefined,
              source: formatGmpProvider(latestGmpRow.provider),
              sourceTimestamp: latestGmpRow.sourceTimestamp ? latestGmpRow.sourceTimestamp.toISOString() : undefined,
              isStale: gmpStaleness.isStale,
              staleReason: gmpStaleness.reason,
              history: gmpHistoryPoints,
            }
          : frozenPreListingGmp(item, priceBandMax),
          subscription: s && s.totalSubscription != null && !isNaN(Number(s.totalSubscription))
            ? {
                qib: s.qibSubscription != null && !isNaN(Number(s.qibSubscription)) ? Number(s.qibSubscription) : undefined,
                niiTotal: s.niiSubscription != null && !isNaN(Number(s.niiSubscription)) ? Number(s.niiSubscription) : undefined,
                bNii: s.bNiiSubscription != null && !isNaN(Number(s.bNiiSubscription)) ? Number(s.bNiiSubscription) : undefined,
                sNii: s.sNiiSubscription != null && !isNaN(Number(s.sNiiSubscription)) ? Number(s.sNiiSubscription) : undefined,
                retail: s.retailSubscription != null && !isNaN(Number(s.retailSubscription)) ? Number(s.retailSubscription) : undefined,
                employee: s.employeeSubscription != null && !isNaN(Number(s.employeeSubscription)) ? Number(s.employeeSubscription) : undefined,
                shareholder: s.shareholderSubscription != null && !isNaN(Number(s.shareholderSubscription)) ? Number(s.shareholderSubscription) : undefined,
                total: Number(s.totalSubscription),
                retailAllotmentProbability: s.retailSubscription != null ? Math.max(1, Number(s.retailSubscription)) : undefined,
                totalDemandInCrores: s.sharesBid != null && priceBandMax != null ? (Number(s.sharesBid) * priceBandMax) / 10_000_000 : undefined,
                lastUpdated: s.snapshotTimestamp ? s.snapshotTimestamp.toISOString() : undefined,
              }
            : undefined,
          listing: l && Number(l.listingPrice) > 0
            ? {
                issuePrice: Number(l.issuePrice) > 0 ? Number(l.issuePrice) : undefined,
                listingPrice: Number(l.listingPrice),
                gainLossPercent: gainFromUpperPriceBand(Number(l.listingPrice), priceBandMax),
                finalGmp: l.finalGmpBeforeListing != null && !isNaN(Number(l.finalGmpBeforeListing)) ? Number(l.finalGmpBeforeListing) : undefined,
                gmpVariance: l.gmpVsActualVariance != null && !isNaN(Number(l.gmpVsActualVariance)) ? Number(l.gmpVsActualVariance) : undefined,
              }
            : undefined,
        };
      });

    await readMarketQuoteSnapshot(mapped.filter((item) => item.status === 'LISTED'));

    return mapped.sort(compareIpoByDateAsc);

  } catch (err) {
    console.warn('Neon IPO catalog query failed:', err);
    throw new Error('Unable to load IPOs from Neon', { cause: err });
  }
}

export interface AllotmentIpoSummary {
  id: string;
  companyName: string;
  symbol: string | null;
  slug: string;
  category: 'MAINBOARD' | 'SME' | 'UNKNOWN';
  status: 'UPCOMING' | 'OPEN' | 'CLOSED' | 'LISTED';
  registrar: string | null;
  registrarUrl: string | null;
  logoUrl: string | null;
  dates: {
    offerStartDate?: string;
    offerEndDate?: string;
    allotmentDate?: string;
    refundDate?: string;
    listingDate?: string;
  };
}

export interface AllotmentIposResponse {
  asOfDate: string;
  windowDays: number;
  boundaryDate: string;
  totalEligible: number;
  mainboard: AllotmentIpoSummary[];
  sme: AllotmentIpoSummary[];
  all: AllotmentIpoSummary[];
}

/**
 * Server-side / Database query for Allotment page:
 * Enforces the strict 7-day allotment window strictly in SQL:
 * - offerEndDate >= boundaryDate (today - 7 days)
 * - offerEndDate <= asOfDate (current server IST date)
 * - Excludes UPCOMING status (offer must have closed / reached verification stage)
 * - Excludes older closed IPOs from June, July, August, etc.
 */
export async function getRecentAllotmentIpos(options?: {
  asOfDate?: string;
  windowDays?: number;
}): Promise<AllotmentIposResponse> {
  const windowDays = options?.windowDays ?? 7;
  const asOfDate =
    options?.asOfDate && /^\d{4}-\d{2}-\d{2}$/.test(options.asOfDate)
      ? options.asOfDate
      : getISTDateString();
  const boundaryDate = getDaysPriorIST(asOfDate, windowDays);

  if (!isDatabaseConfigured()) {
    return {
      asOfDate,
      windowDays,
      boundaryDate,
      totalEligible: 0,
      mainboard: [],
      sme: [],
      all: [],
    };
  }

  try {
    const rows = await db
      .select({
        id: ipos.id,
        companyName: ipos.companyName,
        symbol: ipos.symbol,
        slug: ipos.slug,
        category: ipos.category,
        status: ipos.status,
        registrar: ipos.registrar,
        registrarUrl: ipos.registrarUrl,
        logoUrl: ipos.logoUrl,
        offerStartDate: ipoDates.offerStartDate,
        offerEndDate: ipoDates.offerEndDate,
        allotmentDate: ipoDates.allotmentDate,
        unblockingDate: ipoDates.unblockingDate,
        listingDate: ipoDates.listingDate,
      })
      .from(ipos)
      .innerJoin(ipoDates, eq(ipoDates.ipoId, ipos.id))
      .where(
        and(
          isNotNull(ipoDates.offerEndDate),
          gte(ipoDates.offerEndDate, boundaryDate),
          lte(ipoDates.offerEndDate, asOfDate),
          ne(ipos.status, 'UPCOMING')
        )
      )
      .orderBy(desc(ipoDates.offerEndDate), ipos.companyName);

    const allSummaries: AllotmentIpoSummary[] = rows.map((r) => ({
      id: r.id,
      companyName: r.companyName,
      symbol: r.symbol,
      slug: r.slug,
      category: r.category as 'MAINBOARD' | 'SME' | 'UNKNOWN',
      status: r.status as 'UPCOMING' | 'OPEN' | 'CLOSED' | 'LISTED',
      registrar: r.registrar,
      registrarUrl: r.registrarUrl,
      logoUrl: r.logoUrl,
      dates: {
        offerStartDate: formatDateToIST(r.offerStartDate),
        offerEndDate: formatDateToIST(r.offerEndDate),
        allotmentDate: formatDateToIST(r.allotmentDate),
        refundDate: formatDateToIST(r.unblockingDate),
        listingDate: formatDateToIST(r.listingDate),
      },
    }));

    const mainboard = allSummaries.filter((i) => i.category === 'MAINBOARD');
    const sme = allSummaries.filter((i) => i.category === 'SME');

    return {
      asOfDate,
      windowDays,
      boundaryDate,
      totalEligible: allSummaries.length,
      mainboard,
      sme,
      all: allSummaries,
    };
  } catch (err) {
    console.warn('getRecentAllotmentIpos query error:', err);
    return {
      asOfDate,
      windowDays,
      boundaryDate,
      totalEligible: 0,
      mainboard: [],
      sme: [],
      all: [],
    };
  }
}

/**
 * Server-side / Database query for Past IPOs:
 * Enforces the strict 7-day listing window strictly in SQL:
 * - listing date is within the last seven days in IST and no later than today
 * - ORDER BY listing_date DESC
 * - Apply selected segment filter (All / Mainboard / SME)
 * - Never returns older IPOs from June, July, or earlier months.
 */
export async function getRecentPastIpos(options?: {
  category?: 'MAINBOARD' | 'SME' | 'ALL';
}): Promise<IpoItem[]> {
  if (!isDatabaseConfigured()) {
    return [];
  }

  const category = options?.category || 'ALL';
  const asOfDate = getISTDateString();

  try {
    const whereConditions = [
      gte(ipoDates.listingDate, getDaysPriorIST(asOfDate, 7)),
      lte(ipoDates.listingDate, asOfDate),
    ];

    if (category === 'MAINBOARD') {
      whereConditions.push(eq(ipos.category, 'MAINBOARD'));
    } else if (category === 'SME') {
      whereConditions.push(eq(ipos.category, 'SME'));
    }
    whereConditions.push(eq(ipos.isArchived, false));

    const matchedRows = await db
      .select({
        ipo: ipos,
        dates: ipoDates,
      })
      .from(ipos)
      .innerJoin(ipoDates, eq(ipoDates.ipoId, ipos.id))
      .where(and(...whereConditions))
      .orderBy(desc(ipoDates.listingDate), desc(ipos.companyName));

    if (!matchedRows || matchedRows.length === 0) {
      return [];
    }

    const canonicalPastRows = new Map<string, (typeof matchedRows)[number]>();
    for (const row of matchedRows) {
      if (!hasListingStarted(formatDateToIST(row.dates?.listingDate), asOfDate, getISTTimeString())) continue;
      if (!isCanonicalIpo(row.ipo)) continue;
      const key = stableIpoIdentity(row.ipo);
      const current = canonicalPastRows.get(key);
      if (!current || canonicalRecordScore(row.ipo) > canonicalRecordScore(current.ipo)) {
        canonicalPastRows.set(key, row);
      }
    }
    const dedupedPastRows = [...canonicalPastRows.values()];
    const matchedIds = dedupedPastRows.map((m) => m.ipo.id);

    // Fetch related records strictly for these matched IDs to avoid unnecessary DB usage
    const [matchingGmp, matchingSubs, matchingListings] = await Promise.all([
      selectGmpQuotes()
        .where(inArray(ipoGmpHistory.ipoId, matchedIds))
        .orderBy(desc(ipoGmpHistory.sourceTimestamp), desc(ipoGmpHistory.fetchedTimestamp)),
      db
        .select()
        .from(ipoSubscriptionHistory)
        .where(inArray(ipoSubscriptionHistory.ipoId, matchedIds))
        .orderBy(desc(ipoSubscriptionHistory.snapshotTimestamp), desc(ipoSubscriptionHistory.fetchedTimestamp)),
      db
        .select()
        .from(ipoListingResults)
        .where(inArray(ipoListingResults.ipoId, matchedIds)),
    ]);

    // Map by ipoId
    const gmpHistoryMap = new Map<string, GmpQuote[]>();
    for (const { quote, provider } of matchingGmp) {
      if (!gmpHistoryMap.has(quote.ipoId)) gmpHistoryMap.set(quote.ipoId, []);
      gmpHistoryMap.get(quote.ipoId)!.push({ ...quote, provider });
    }

    const subsMap = new Map<string, typeof ipoSubscriptionHistory.$inferSelect>();
    for (const s of matchingSubs) {
      if (!subsMap.has(s.ipoId)) subsMap.set(s.ipoId, s);
    }

    const listingMap = new Map<string, typeof ipoListingResults.$inferSelect>();
    for (const l of matchingListings) {
      if (!listingMap.has(l.ipoId)) listingMap.set(l.ipoId, l);
    }

    // Build IpoItem list
    const items: IpoItem[] = dedupedPastRows.map(({ ipo: item, dates: d }) => {
      const preferredLogo = item;
      const ipoGmpRows = gmpHistoryMap.get(item.id) || [];
      const s = subsMap.get(item.id);
      const l = listingMap.get(item.id);

      const validGmpRows = ipoGmpRows.filter((row) => {
        if (!isBeforeListing(row.sourceTimestamp, formatDateToIST(d?.listingDate)) ||
            !isBeforeListing(row.fetchedTimestamp, formatDateToIST(d?.listingDate))) return false;
        if (row.gmpAmount == null || isNaN(Number(row.gmpAmount))) return false;
        const amt = Number(row.gmpAmount);
        const pct = Number(row.gmpPercentage || 0);
        return amt !== 0 || pct !== 0 || row.provider === 'ipo_guru' || row.provider === 'ipo_alerts';
      });

      const activeGmpRow = validGmpRows[0] ?? null;
      const gmpHistoryPoints: IpoGmpPoint[] = validGmpRows.map((row) => ({
        date: formatDateToIST(row.sourceTimestamp) || (row.sourceTimestamp ? row.sourceTimestamp.toISOString().split('T')[0] : '—'),
        gmpAmount: Number(row.gmpAmount),
        gmpPercentage: Number(row.gmpPercentage || 0),
      }));

      const offerStartDate = formatDateToIST(d?.offerStartDate);
      const offerEndDate = formatDateToIST(d?.offerEndDate);
      const allotmentDate = formatDateToIST(d?.allotmentDate);
      const refundDate = formatDateToIST(d?.unblockingDate);
      const creditDate = formatDateToIST(d?.creditToDematDate);
      const listingDate = formatDateToIST(d?.listingDate);

      const priceBandMin = item.priceBandMin != null && !isNaN(Number(item.priceBandMin)) ? Number(item.priceBandMin) : undefined;
      const priceBandMax = item.priceBandMax != null && !isNaN(Number(item.priceBandMax)) ? Number(item.priceBandMax) : undefined;
      const lotSize = item.lotSize != null && Number(item.lotSize) > 0 ? Number(item.lotSize) : undefined;
      const minInvestment = lotSize && priceBandMax ? lotSize * priceBandMax : undefined;

      return {
        id: item.id,
        action: 'MAY_APPLY' as IpoAction,
        companyName: item.companyName,
        symbol: item.symbol || item.slug.substring(0, 8).toUpperCase(),
        slug: item.slug,
        category: item.category === 'SME' ? 'SME' : 'MAINBOARD',
        status: 'LISTED',
        feedStage: 'PAST',
        pastDate: listingDate,
        priceBandMin,
        priceBandMax,
        issuePrice: l && Number(l.issuePrice) > 0
          ? Number(l.issuePrice)
          : priceBandMin && priceBandMax && priceBandMin === priceBandMax
          ? priceBandMax
          : undefined,
        lotSize,
        minInvestment,
        issueSizeCrores: item.issueSizeCrores != null && !isNaN(Number(item.issueSizeCrores)) ? Number(item.issueSizeCrores) : undefined,
        freshIssueCrores: item.freshIssueCrores != null && !isNaN(Number(item.freshIssueCrores)) ? Number(item.freshIssueCrores) : undefined,
        ofsCrores: item.ofsCrores != null && !isNaN(Number(item.ofsCrores)) ? Number(item.ofsCrores) : undefined,
        faceValue: item.faceValue != null && !isNaN(Number(item.faceValue)) ? Number(item.faceValue) : undefined,
        retailQuotaPercent: item.retailQuotaPercent != null && !isNaN(Number(item.retailQuotaPercent)) ? Number(item.retailQuotaPercent) : undefined,
        qibQuotaPercent: item.qibQuotaPercent != null && !isNaN(Number(item.qibQuotaPercent)) ? Number(item.qibQuotaPercent) : undefined,
        niiQuotaPercent: item.niiQuotaPercent != null && !isNaN(Number(item.niiQuotaPercent)) ? Number(item.niiQuotaPercent) : undefined,
        drhpUrl: item.drhpUrl || undefined,
        rhpUrl: item.rhpUrl || undefined,
        listingExchange: item.listingExchange || undefined,
        registrar: item.registrar || undefined,
        registrarUrl: item.registrarUrl || undefined,
        logoUrl: preferredLogo?.logoUrl || item.logoUrl || undefined,
        logoSource: preferredLogo?.logoSource || item.logoSource || undefined,
        logoFetchedAt: preferredLogo?.logoFetchedAt?.toISOString() || item.logoFetchedAt?.toISOString() || undefined,
        logoStatus: item.logoStatus === 'verified' || item.logoStatus === 'not_found' || item.logoStatus === 'error' ? item.logoStatus : undefined,
        lastPreListingRumor: item.lastPreListingRumor != null && Number.isFinite(Number(item.lastPreListingRumor)) ? Number(item.lastPreListingRumor) : undefined,
        lastPreListingRumorAt: item.lastPreListingRumorAt?.toISOString() || undefined,
        description: item.description || undefined,
        strengths: Array.isArray(item.strengths) ? (item.strengths as string[]) : undefined,
        risks: Array.isArray(item.risks) ? (item.risks as string[]) : undefined,
        dates: {
          offerStartDate,
          offerEndDate,
          allotmentDate,
          refundDate,
          unblockingDate: refundDate,
          creditDate,
          creditToDematDate: creditDate,
          listingDate,
        },
        gmp: activeGmpRow
          ? {
              amount: Number(activeGmpRow.gmpAmount),
              percentage: Number(activeGmpRow.gmpPercentage || 0),
              estimatedListingPrice: activeGmpRow.estimatedListingPrice != null && !isNaN(Number(activeGmpRow.estimatedListingPrice))
                ? Number(activeGmpRow.estimatedListingPrice)
                : priceBandMax != null
                ? priceBandMax + Number(activeGmpRow.gmpAmount)
                : undefined,
              source: formatGmpProvider(activeGmpRow.provider),
              sourceTimestamp: activeGmpRow.sourceTimestamp ? activeGmpRow.sourceTimestamp.toISOString() : undefined,
              isStale: true,
              staleReason: 'IPO is closed/listed',
              history: gmpHistoryPoints,
                estimatedGainPercent: priceBandMax && Number(priceBandMax) > 0 ? ((Number(priceBandMax) + Number(activeGmpRow.gmpAmount) - Number(priceBandMax)) / Number(priceBandMax)) * 100 : undefined,
            }
          : frozenPreListingGmp(item, priceBandMax),
        subscription: s && s.totalSubscription != null && !isNaN(Number(s.totalSubscription))
          ? {
              qib: s.qibSubscription != null && !isNaN(Number(s.qibSubscription)) ? Number(s.qibSubscription) : undefined,
              niiTotal: s.niiSubscription != null && !isNaN(Number(s.niiSubscription)) ? Number(s.niiSubscription) : undefined,
              bNii: s.bNiiSubscription != null && !isNaN(Number(s.bNiiSubscription)) ? Number(s.bNiiSubscription) : undefined,
              sNii: s.sNiiSubscription != null && !isNaN(Number(s.sNiiSubscription)) ? Number(s.sNiiSubscription) : undefined,
              retail: s.retailSubscription != null && !isNaN(Number(s.retailSubscription)) ? Number(s.retailSubscription) : undefined,
              employee: s.employeeSubscription != null && !isNaN(Number(s.employeeSubscription)) ? Number(s.employeeSubscription) : undefined,
              shareholder: s.shareholderSubscription != null && !isNaN(Number(s.shareholderSubscription)) ? Number(s.shareholderSubscription) : undefined,
              total: Number(s.totalSubscription),
              lastUpdated: s.snapshotTimestamp ? s.snapshotTimestamp.toISOString() : undefined,
            }
          : undefined,
        listing: l && Number(l.listingPrice) > 0
          ? {
              issuePrice: Number(l.issuePrice) > 0 ? Number(l.issuePrice) : undefined,
              listingPrice: Number(l.listingPrice),
              gainLossPercent: gainFromUpperPriceBand(Number(l.listingPrice), priceBandMax),
              finalGmp: l.finalGmpBeforeListing != null && !isNaN(Number(l.finalGmpBeforeListing)) ? Number(l.finalGmpBeforeListing) : undefined,
              gmpVariance: l.gmpVsActualVariance != null && !isNaN(Number(l.gmpVsActualVariance)) ? Number(l.gmpVsActualVariance) : undefined,
            }
          : undefined,
      };
    });

    await readMarketQuoteSnapshot(items);

    return items;
  } catch (err) {
    console.error('getRecentPastIpos error:', err);
    return [];
  }
}


