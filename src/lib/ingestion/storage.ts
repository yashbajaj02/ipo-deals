import { LISTED_IPO_RETENTION_DAYS } from '@/lib/data/retention';
import { isBeforeListing } from '@/lib/ipo-prices';
import { saveMarketQuoteSnapshot } from '@/lib/data/market-quote-snapshot';
import type { IpoMarketQuote } from '@/types/ipo';
import { db, isDatabaseConfigured } from '@/db';
import { getDaysPriorIST, getISTDateString } from '@/lib/data/ipos';
import {
  ipos,
  ipoDates,
  dataSources,
  ipoGmpHistory,
  ipoSubscriptionHistory,
  ingestionLogs,
  ipoStagingRecords,
} from '@/db/schema';
import { eq, and, sql, desc } from 'drizzle-orm';
import {
  NormalizedIpoPayload,
  NormalizedGmpPayload,
  NormalizedSubscriptionPayload,
} from './types';
import {
  parseAndNormalizeDate,
  validateIpoPayload,
  validateGmpPayload,
  validateSubscriptionPayload,
} from './validator';
import {
  mergeIpoRecord,
  mergeIpoDates,
  mergeSubscriptionSnapshot,
  mergeGmpSnapshot,
} from './merger';
import { DOCUMENT_FIELDS, isCanonicalIpo, isOfficialDocumentPayload, stageFingerprint, type IpoSourceMetadata } from './canonical';
import { resolveIpoMatch } from './ipo-matcher';
import { getISTTimeString, isSubscriptionOfferOpen } from './offer-window';

const EMPTY_PROVIDER_VALUES = /^(?:-|–|—|unavailable|not available|n\/a|na|null|none|unknown)$/i;

function cleanProviderText(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const cleaned = value.trim();
  return !cleaned || EMPTY_PROVIDER_VALUES.test(cleaned) ? undefined : cleaned;
}

function cleanIncomingIpo(item: NormalizedIpoPayload): NormalizedIpoPayload {
  const textFields = [
    'symbol', 'isin', 'officialWebsite', 'drhpUrl', 'rhpUrl', 'listingExchange',
    'registrar', 'registrarUrl', 'logoUrl', 'description',
  ] as const;
  const cleaned = { ...item, dates: { ...item.dates } };
  for (const field of textFields) {
    const value = cleanProviderText(item[field]);
    (cleaned as unknown as Record<string, unknown>)[field] = value;
  }
  // Provider-supplied logo URLs are not assumed to be issuer-verified. The
  // paced Brandfetch/Cloudinary worker handles logos separately.
  cleaned.logoUrl = undefined;
  for (const field of ['offerStartDate', 'offerEndDate', 'allotmentDate', 'unblockingDate', 'creditToDematDate', 'listingDate'] as const) {
    cleaned.dates[field] = cleanProviderText(item.dates?.[field]);
  }
  return cleaned;
}

function cleanExistingIpo(row: typeof ipos.$inferSelect): typeof ipos.$inferSelect {
  const cleaned = { ...row };
  for (const field of [
    'symbol', 'isin', 'officialWebsite', 'drhpUrl', 'rhpUrl', 'listingExchange',
    'registrar', 'registrarUrl', 'logoUrl', 'logoSource', 'description',
  ] as const) {
    if (!cleanProviderText(cleaned[field])) (cleaned as unknown as Record<string, unknown>)[field] = null;
  }
  for (const field of ['priceBandMin', 'priceBandMax', 'issueSizeCrores', 'freshIssueCrores', 'ofsCrores', 'faceValue'] as const) {
    const value = cleaned[field];
    if (typeof value === 'string' && EMPTY_PROVIDER_VALUES.test(value.trim())) (cleaned as unknown as Record<string, unknown>)[field] = null;
  }
  return cleaned;
}

function cleanExistingDates(row: typeof ipoDates.$inferSelect): typeof ipoDates.$inferSelect {
  const cleaned = { ...row };
  for (const field of ['offerStartDate', 'offerEndDate', 'allotmentDate', 'unblockingDate', 'creditToDematDate', 'listingDate'] as const) {
    const value = cleaned[field];
    if (typeof value === 'string' && EMPTY_PROVIDER_VALUES.test(value.trim())) (cleaned as unknown as Record<string, unknown>)[field] = null;
  }
  return cleaned;
}

const PENDING_GMP = 'Unmatched GMP snapshot';

export interface StorageIngestionPayload {
  providerId: string;
  providerName: string;
  ipos: NormalizedIpoPayload[];
  gmpData: NormalizedGmpPayload[];
  subscriptionData: NormalizedSubscriptionPayload[];
  fetchedAt: Date;
}

export interface StorageSaveResult {
  savedToDatabase: boolean;
  iposProcessed: number;
  gmpProcessed: number;
  subscriptionsProcessed: number;
  gmpOutcomes?: Array<Record<string, unknown>>;
  subscriptionOutcomes?: Array<Record<string, unknown>>;
  dataSourceId?: string;
  error?: string;
}

/**
 * Persist fetched normalized data from an external provider into Neon PostgreSQL.
 * Validates data integrity, enforces state machine guards, and protects existing valid DB values.
 */
export async function saveIngestionDataToNeon(
  payload: StorageIngestionPayload
): Promise<StorageSaveResult> {
  const { providerId, providerName, ipos: ipoList, gmpData, subscriptionData, fetchedAt } = payload;

  if (!isDatabaseConfigured()) {
    return {
      savedToDatabase: false,
      iposProcessed: ipoList.length,
      gmpProcessed: gmpData.length,
      subscriptionsProcessed: subscriptionData.length,
      error: 'Neon DATABASE_URL is not configured. Ingestion data processed in memory only.',
    };
  }

  try {
    // 1. Resolve or create data_sources entry
    const [existingDs] = await db
      .select()
      .from(dataSources)
      .where(eq(dataSources.providerName, providerId))
      .limit(1);

    let dataSourceRow = existingDs;

    if (!dataSourceRow) {
      const [inserted] = await db
        .insert(dataSources)
        .values({
          providerName: providerId,
          isActive: true,
          priorityRank: 1,
        })
        .returning();
      dataSourceRow = inserted;
    }

    const dataSourceId = dataSourceRow.id;
    const validationIssues: Array<{ slug: string; warnings: string[]; errors: string[] }> = [];
    let savedIposCount = 0;
    let savedGmpCount = 0;
    let savedSubscriptionsCount = 0;
    const gmpOutcomes: Array<Record<string, unknown>> = [];
    const subscriptionOutcomes: Array<Record<string, unknown>> = [];
    const asOfDate = getISTDateString(fetchedAt);
    const listingCutoff = getDaysPriorIST(asOfDate, LISTED_IPO_RETENTION_DAYS);
    const marketQuotes = new Map<string, IpoMarketQuote>();

    // 2. Validate and upsert each IPO and its dates
    for (const providerItem of ipoList) {
      const rawItem = cleanIncomingIpo(providerItem);
      const candidates = await db.select({
        ipo: ipos, offerStartDate: ipoDates.offerStartDate, offerEndDate: ipoDates.offerEndDate,
      }).from(ipos).leftJoin(ipoDates, eq(ipoDates.ipoId, ipos.id)).where(eq(ipos.isArchived, false));
      const { match, ambiguous } = resolveIpoMatch({
        ...rawItem, offerStartDate: parseAndNormalizeDate(rawItem.dates.offerStartDate),
        offerEndDate: parseAndNormalizeDate(rawItem.dates.offerEndDate),
      }, candidates.map(({ ipo, ...dates }) => ({ ...ipo, ...dates })), true);
      const matchedIpo = match && candidates.find(({ ipo }) => ipo.id === match.id)?.ipo;
      if (ambiguous) {
        await db.insert(ipoStagingRecords).values({
          fingerprint: stageFingerprint(rawItem), providerId, companyName: rawItem.companyName,
          symbol: rawItem.symbol, isin: rawItem.isin, reason: 'Ambiguous or conflicting IPO identity',
          payload: rawItem, lastSeenAt: fetchedAt,
        }).onConflictDoUpdate({
          target: ipoStagingRecords.fingerprint,
          set: { payload: rawItem, lastSeenAt: fetchedAt },
        });
        continue;
      }

      const existingIpo: typeof ipos.$inferSelect | undefined = matchedIpo ? cleanExistingIpo(matchedIpo) : undefined;

      let existingDates: typeof ipoDates.$inferSelect | undefined = undefined;
      if (existingIpo) {
        const [foundDates] = await db
          .select()
          .from(ipoDates)
          .where(eq(ipoDates.ipoId, existingIpo.id))
          .limit(1);
        existingDates = foundDates ? cleanExistingDates(foundDates) : undefined;
      }

      // Run validation with existing DB context
      const validation = validateIpoPayload(
        rawItem,
        existingIpo
          ? {
              status: existingIpo.status,
              listingDate: existingDates?.listingDate ? String(existingDates.listingDate) : undefined,
            }
          : undefined
      );

      if (!validation.isValid || !validation.data) {
        validationIssues.push({
          slug: rawItem.slug || 'unknown',
          warnings: validation.warnings,
          errors: validation.errors,
        });
        continue;
      }

      if (validation.warnings.length > 0) {
        validationIssues.push({
          slug: validation.data.slug,
          warnings: validation.warnings,
          errors: [],
        });
      }

      const item = validation.data;
      if (!existingIpo && !isCanonicalIpo(item)) {
        const fingerprint = stageFingerprint(item);
        await db.insert(ipoStagingRecords).values({
          fingerprint,
          providerId,
          companyName: item.companyName,
          symbol: item.symbol,
          isin: item.isin,
          reason: 'Missing canonical ISIN or exchange symbol',
          payload: item,
          lastSeenAt: fetchedAt,
        }).onConflictDoUpdate({
          target: ipoStagingRecords.fingerprint,
          set: { providerId, companyName: item.companyName, symbol: item.symbol, isin: item.isin, payload: item, lastSeenAt: fetchedAt },
        });
        continue;
      }
      const retentionDate = item.dates.listingDate ?? existingDates?.listingDate;
      if (retentionDate && retentionDate <= listingCutoff) continue;

      // 1. Field-level non-destructive merge of IPO core fields
      // Keep the first canonical slug stable when a provider changes its slug.
      if (existingIpo) {
        item.slug = existingIpo.slug;
        item.companyName = existingIpo.companyName;
        item.category = existingIpo.category;
        item.symbol = existingIpo.symbol ?? item.symbol;
        item.isin = existingIpo.isin ?? item.isin;
        // The lifecycle job owns the transition for an existing IPO.
        if (item.status === 'LISTED') item.status = existingIpo.status;
      } else if (item.status === 'LISTED' && item.dates.listingDate && isBeforeListing(fetchedAt, item.dates.listingDate)) {
        item.status = 'CLOSED';
      }
      const mergedIpo = mergeIpoRecord(existingIpo, item);
      mergedIpo.isArchived = false;
      mergedIpo.logoSource = existingIpo?.logoSource ?? null;
      mergedIpo.logoFetchedAt = existingIpo?.logoFetchedAt ?? null;
      const priorMetadata = (existingIpo?.sourceMetadata ?? {}) as IpoSourceMetadata;
      const officialDocument = isOfficialDocumentPayload(item);
      // Static offer terms are first-write cached. Only an IPO row accompanied
      // by an official offer document may revise already populated terms.
      if (existingIpo && !officialDocument) {
        for (const field of ['priceBandMin', 'priceBandMax', 'lotSize', 'issueSizeCrores', 'freshIssueCrores', 'ofsCrores', 'faceValue', 'listingExchange', 'registrar', 'registrarUrl'] as const) {
          const previous = existingIpo[field];
          if (previous !== null && previous !== undefined && previous !== '') mergedIpo[field] = previous as never;
        }
      }
      const sourceMetadata: IpoSourceMetadata = { fields: { ...(priorMetadata.fields ?? {}) } };
      for (const field of DOCUMENT_FIELDS) {
        const value = item[field];
        if (value == null) continue;
        const previous = sourceMetadata.fields?.[field];
        if (previous?.official && !officialDocument) {
          (mergedIpo as unknown as Record<string, unknown>)[field] = existingIpo?.[field] ?? null;
          continue;
        }
        sourceMetadata.fields![field] = {
          provider: providerId,
          source: item.rhpUrl || item.drhpUrl || providerName,
          official: officialDocument,
          fetchedAt: fetchedAt.toISOString(),
        };
      }
      mergedIpo.sourceMetadata = sourceMetadata;

      // Upsert into ipos table matching on unique slug
      const [upsertedIpo] = await db
        .insert(ipos)
        .values({
          companyName: mergedIpo.companyName,
          symbol: mergedIpo.symbol,
          isin: mergedIpo.isin,
          isArchived: mergedIpo.isArchived,
          currentMarketPrice: mergedIpo.currentMarketPrice,
          currentGainPct: mergedIpo.currentGainPct,
          listingGainPct: mergedIpo.listingGainPct,
          slug: mergedIpo.slug,
          category: mergedIpo.category,
          status: mergedIpo.status,
          priceBandMin: mergedIpo.priceBandMin,
          priceBandMax: mergedIpo.priceBandMax,
          lotSize: mergedIpo.lotSize,
          issueSizeCrores: mergedIpo.issueSizeCrores,
          freshIssueCrores: mergedIpo.freshIssueCrores,
          ofsCrores: mergedIpo.ofsCrores,
          faceValue: mergedIpo.faceValue,
          retailQuotaPercent: mergedIpo.retailQuotaPercent,
          qibQuotaPercent: mergedIpo.qibQuotaPercent,
          niiQuotaPercent: mergedIpo.niiQuotaPercent,
          drhpUrl: mergedIpo.drhpUrl,
          rhpUrl: mergedIpo.rhpUrl,
          listingExchange: mergedIpo.listingExchange,
          registrar: mergedIpo.registrar,
          registrarUrl: mergedIpo.registrarUrl,
          logoUrl: mergedIpo.logoUrl,
          logoSource: mergedIpo.logoSource,
          logoFetchedAt: mergedIpo.logoFetchedAt,
          officialWebsite: mergedIpo.officialWebsite,
          logoAttemptedAt: mergedIpo.logoAttemptedAt,
          logoStatus: mergedIpo.logoStatus,
          lastPreListingRumor: mergedIpo.lastPreListingRumor,
          lastPreListingRumorAt: mergedIpo.lastPreListingRumorAt,
          description: mergedIpo.description,
          strengths: mergedIpo.strengths,
          risks: mergedIpo.risks,
          sourceMetadata: mergedIpo.sourceMetadata,
          updatedAt: fetchedAt,
        })
        .onConflictDoUpdate({
          target: ipos.slug,
          set: {
            companyName: mergedIpo.companyName,
            symbol: mergedIpo.symbol,
            isin: mergedIpo.isin,
            isArchived: mergedIpo.isArchived,
            currentMarketPrice: mergedIpo.currentMarketPrice,
            currentGainPct: mergedIpo.currentGainPct,
            listingGainPct: mergedIpo.listingGainPct,
            category: mergedIpo.category,
            status: sql`CASE WHEN ${ipos.status} = 'LISTED' THEN ${ipos.status} ELSE EXCLUDED.status END`,
            priceBandMin: mergedIpo.priceBandMin,
            priceBandMax: mergedIpo.priceBandMax,
            lotSize: mergedIpo.lotSize,
            issueSizeCrores: mergedIpo.issueSizeCrores,
            freshIssueCrores: mergedIpo.freshIssueCrores,
            ofsCrores: mergedIpo.ofsCrores,
            faceValue: mergedIpo.faceValue,
            retailQuotaPercent: mergedIpo.retailQuotaPercent,
            qibQuotaPercent: mergedIpo.qibQuotaPercent,
            niiQuotaPercent: mergedIpo.niiQuotaPercent,
            drhpUrl: mergedIpo.drhpUrl,
            rhpUrl: mergedIpo.rhpUrl,
            listingExchange: mergedIpo.listingExchange,
            registrar: mergedIpo.registrar,
            registrarUrl: mergedIpo.registrarUrl,
            logoUrl: mergedIpo.logoUrl,
            logoSource: mergedIpo.logoSource,
            logoFetchedAt: mergedIpo.logoFetchedAt,
            officialWebsite: mergedIpo.officialWebsite,
            logoAttemptedAt: mergedIpo.logoAttemptedAt,
            logoStatus: mergedIpo.logoStatus,
            description: mergedIpo.description,
            strengths: mergedIpo.strengths,
            risks: mergedIpo.risks,
            sourceMetadata: mergedIpo.sourceMetadata,
            updatedAt: fetchedAt,
          },
        })
        .returning({ id: ipos.id });

      savedIposCount++;

      // 2. Field-level non-destructive merge of IPO dates
      const mergedDates = mergeIpoDates(existingDates, item.dates);
      if (existingDates && !officialDocument) {
        for (const field of ['offerStartDate', 'offerEndDate', 'allotmentDate', 'unblockingDate', 'creditToDematDate', 'listingDate'] as const) {
          const previous = existingDates[field];
          if (previous !== null && previous !== undefined && previous !== '') mergedDates[field] = previous as never;
        }
      }

      if (
        upsertedIpo &&
        (mergedDates.offerStartDate ||
          mergedDates.offerEndDate ||
          mergedDates.allotmentDate ||
          mergedDates.unblockingDate ||
          mergedDates.creditToDematDate ||
          mergedDates.listingDate)
      ) {
        if (existingDates) {
          await db
            .update(ipoDates)
            .set({
              offerStartDate: mergedDates.offerStartDate,
              offerEndDate: mergedDates.offerEndDate,
              allotmentDate: mergedDates.allotmentDate,
              unblockingDate: mergedDates.unblockingDate,
              creditToDematDate: mergedDates.creditToDematDate,
              listingDate: mergedDates.listingDate,
              updatedAt: fetchedAt,
            })
            .where(eq(ipoDates.id, existingDates.id));
        } else {
          await db.insert(ipoDates).values({
            ipoId: upsertedIpo.id,
            offerStartDate: mergedDates.offerStartDate,
            offerEndDate: mergedDates.offerEndDate,
            allotmentDate: mergedDates.allotmentDate,
            unblockingDate: mergedDates.unblockingDate,
            creditToDematDate: mergedDates.creditToDematDate,
            listingDate: mergedDates.listingDate,
            updatedAt: fetchedAt,
          });
        }
      }

      const listedDate = mergedDates.listingDate ?? undefined;
      if (item.currentPrice && listedDate && (listedDate < asOfDate || (listedDate === asOfDate && getISTTimeString(fetchedAt) >= '11:30'))) {
        marketQuotes.set(upsertedIpo.id, { ltp: item.currentPrice, lastUpdated: fetchedAt.toISOString(), source: providerName });
      }
    }

    // Resolve dynamic feed rows by stable identity first, then normalized name
    // as a unique fallback. Ambiguous names are intentionally left untouched.
    const catalogRows = await db.select({
      id: ipos.id, slug: ipos.slug, companyName: ipos.companyName, symbol: ipos.symbol, isin: ipos.isin,
      status: ipos.status, category: ipos.category, priceBandMax: ipos.priceBandMax, lotSize: ipos.lotSize,
      issueSizeCrores: ipos.issueSizeCrores, listingDate: ipoDates.listingDate,
      offerStartDate: ipoDates.offerStartDate, offerEndDate: ipoDates.offerEndDate,
    }).from(ipos).leftJoin(ipoDates, eq(ipoDates.ipoId, ipos.id)).where(eq(ipos.isArchived, false));

    // Re-evaluate unresolved observations after catalog enrichment without calling the source again.
    if (ipoList.length) await db.delete(ipoStagingRecords).where(and(
      eq(ipoStagingRecords.reason, PENDING_GMP),
      sql`${ipoStagingRecords.lastSeenAt} < ${new Date(fetchedAt.getTime() - 7 * 86_400_000).toISOString()}::timestamptz`,
    ));
    const pending = ipoList.length ? await db.select({
      id: ipoStagingRecords.id, payload: ipoStagingRecords.payload, seen: ipoStagingRecords.lastSeenAt,
      sourceId: dataSources.id,
    }).from(ipoStagingRecords).innerJoin(dataSources, eq(dataSources.providerName, ipoStagingRecords.providerId))
      .where(and(eq(ipoStagingRecords.reason, PENDING_GMP), sql`${ipoStagingRecords.lastSeenAt} >= ${new Date(fetchedAt.getTime() - 7 * 86_400_000).toISOString()}::timestamptz`))
      .orderBy(desc(ipoStagingRecords.lastSeenAt)).limit(500) : [];
    const observations = [
      ...gmpData.map((gmp) => ({ gmp, observedAt: fetchedAt, sourceId: dataSourceId, pendingId: undefined as string | undefined })),
      ...pending.map((row) => {
        const gmp = row.payload as NormalizedGmpPayload;
        return { gmp: { ...gmp, sourceTimestamp: new Date(gmp.sourceTimestamp) }, observedAt: row.seen, sourceId: row.sourceId, pendingId: row.id };
      }),
    ];

    for (const { gmp, observedAt, sourceId, pendingId } of observations) {
      const validation = validateGmpPayload(gmp);
      const rowIdentity = { companyName: gmp.companyName || gmp.companySlug, providerSlug: gmp.companySlug };
      if (!validation.isValid || !validation.data) {
        gmpOutcomes.push({ ...rowIdentity, outcome: 'invalid', reason: validation.errors.join('; ') || 'GMP validation failed' });
        continue;
      }
      const resolution = resolveIpoMatch(gmp, catalogRows);
      const target = resolution.match;
      const snapshotDate = getISTDateString(observedAt);
      if (!target) {
        if (!pendingId) await db.insert(ipoStagingRecords).values({
          fingerprint: `gmp:${providerId}:${gmp.companySlug.slice(0, 250)}:${snapshotDate}`,
          providerId, companyName: (gmp.companyName || gmp.companySlug).slice(0, 255),
          reason: PENDING_GMP, payload: gmp, lastSeenAt: observedAt,
        }).onConflictDoUpdate({
          target: ipoStagingRecords.fingerprint, set: { payload: gmp, lastSeenAt: observedAt },
          setWhere: sql`(${ipoStagingRecords.payload}->>'sourceTimestamp')::timestamptz <= ${gmp.sourceTimestamp.toISOString()}::timestamptz`,
        });
        gmpOutcomes.push({ ...rowIdentity, outcome: 'unmatched_staged', ambiguous: resolution.ambiguous });
        continue;
      }
      const listingDate = target.listingDate ?? undefined;
      if (target.status === 'LISTED' || !isBeforeListing(new Date(), listingDate) ||
          !isBeforeListing(observedAt, listingDate) || !isBeforeListing(gmp.sourceTimestamp, listingDate)) {
        gmpOutcomes.push({ ...rowIdentity, matchedSlug: target.slug, outcome: 'after_listing_boundary' });
        continue;
      }

      const [latest] = await db.select().from(ipoGmpHistory)
        .where(and(eq(ipoGmpHistory.ipoId, target.id), eq(ipoGmpHistory.snapshotDateIst, snapshotDate)))
        .orderBy(desc(ipoGmpHistory.sourceTimestamp)).limit(1);
      const sourceTime = validation.data.sourceTimestamp.getTime();
      if (latest?.sourceTimestamp && sourceTime < latest.sourceTimestamp.getTime()) {
        gmpOutcomes.push({ ...rowIdentity, matchedSlug: target.slug, outcome: 'older_than_saved_quote' });
        continue;
      }
      if (latest?.sourceTimestamp && sourceTime === latest.sourceTimestamp.getTime() &&
          Number(latest.gmpAmount) === validation.data.gmpAmount && Number(latest.gmpPercentage) === validation.data.gmpPercentage) {
        gmpOutcomes.push({ ...rowIdentity, matchedSlug: target.slug, outcome: 'unchanged' });
        continue;
      }

      const merged = mergeGmpSnapshot(latest, validation.data);
      await db.insert(ipoGmpHistory).values({
        ipoId: target.id, snapshotDateIst: snapshotDate, dataSourceId: sourceId,
        gmpAmount: merged.gmpAmount,
        gmpPercentage: merged.gmpPercentage,
        estimatedListingPrice: merged.estimatedListingPrice,
        sourceTimestamp: validation.data.sourceTimestamp,
        fetchedTimestamp: observedAt,
        verificationStatus: 'PROVISIONAL',
      }).onConflictDoUpdate({
        target: [ipoGmpHistory.ipoId, ipoGmpHistory.snapshotDateIst],
        set: {
          dataSourceId: sourceId,
          gmpAmount: merged.gmpAmount,
          gmpPercentage: merged.gmpPercentage,
          estimatedListingPrice: merged.estimatedListingPrice,
          sourceTimestamp: validation.data.sourceTimestamp,
          fetchedTimestamp: observedAt,
          verificationStatus: 'PROVISIONAL',
        },
        setWhere: sql`EXCLUDED.source_timestamp > ${ipoGmpHistory.sourceTimestamp}
          OR (EXCLUDED.source_timestamp = ${ipoGmpHistory.sourceTimestamp}
            AND EXCLUDED.fetched_timestamp > ${ipoGmpHistory.fetchedTimestamp})`,
      });
      if (pendingId) await db.delete(ipoStagingRecords).where(and(eq(ipoStagingRecords.id, pendingId), eq(ipoStagingRecords.lastSeenAt, observedAt)));
      savedIposCount++;
      savedGmpCount++;
      gmpOutcomes.push({
        ...rowIdentity,
        matchedSlug: target.slug,
        outcome: 'saved',
        amount: merged.gmpAmount,
        percentage: merged.gmpPercentage,
        sourceTimestamp: validation.data.sourceTimestamp.toISOString(),
      });
    }

    for (const sub of subscriptionData) {
      const rowIdentity = {
        companyName: sub.companyName || sub.companySlug,
        providerSlug: sub.companySlug,
        reportedTotal: sub.totalSubscription,
        qib: sub.qibSubscription ?? null,
        nii: sub.niiSubscription ?? null,
        retail: sub.retailSubscription ?? null,
      };
      const resolution = resolveIpoMatch(sub, catalogRows);
      const target = resolution.match;
      if (!target) {
        subscriptionOutcomes.push({ ...rowIdentity, outcome: resolution.ambiguous ? 'ambiguous_match' : 'no_match' });
        continue;
      }
      const openDate = target.offerStartDate ? String(target.offerStartDate) : undefined;
      const closeDate = target.offerEndDate ? String(target.offerEndDate) : undefined;
      if (!isSubscriptionOfferOpen(target.status, openDate, closeDate, asOfDate, getISTTimeString(fetchedAt)) || !isSubscriptionOfferOpen(target.status, openDate, closeDate, getISTDateString(), getISTTimeString())) {
        subscriptionOutcomes.push({ ...rowIdentity, matchedSlug: target.slug, outcome: 'outside_offer_window' });
        continue;
      }

      const validation = validateSubscriptionPayload(sub);
      if (!validation.isValid || !validation.data) {
        subscriptionOutcomes.push({ ...rowIdentity, matchedSlug: target.slug, outcome: 'invalid', reason: validation.errors.join('; ') || 'Subscription validation failed' });
        continue;
      }
      const [latest] = await db.select().from(ipoSubscriptionHistory)
        .where(eq(ipoSubscriptionHistory.ipoId, target.id)).limit(1);
      if (latest && latest.snapshotTimestamp.getTime() > validation.data.snapshotTimestamp.getTime()) {
        subscriptionOutcomes.push({ ...rowIdentity, matchedSlug: target.slug, outcome: 'older_than_saved_snapshot' });
        continue;
      }
      const merged = mergeSubscriptionSnapshot(latest, validation.data);
      if (latest && latest.snapshotTimestamp.getTime() === validation.data.snapshotTimestamp.getTime() &&
          Number(latest.totalSubscription) === Number(merged.totalSubscription) &&
          latest.qibSubscription === merged.qibSubscription &&
          latest.niiSubscription === merged.niiSubscription &&
          latest.retailSubscription === merged.retailSubscription &&
          latest.bNiiSubscription === merged.bNiiSubscription &&
          latest.sNiiSubscription === merged.sNiiSubscription &&
          latest.employeeSubscription === merged.employeeSubscription &&
          latest.shareholderSubscription === merged.shareholderSubscription &&
          latest.sharesOffered === merged.sharesOffered &&
          latest.sharesBid === merged.sharesBid) {
        subscriptionOutcomes.push({ ...rowIdentity, matchedSlug: target.slug, outcome: 'unchanged' });
        continue;
      }

      await db.insert(ipoSubscriptionHistory).values({
        ipoId: target.id, dataSourceId,
        snapshotTimestamp: validation.data.snapshotTimestamp,
        qibSubscription: merged.qibSubscription,
        niiSubscription: merged.niiSubscription,
        bNiiSubscription: merged.bNiiSubscription,
        sNiiSubscription: merged.sNiiSubscription,
        retailSubscription: merged.retailSubscription,
        employeeSubscription: merged.employeeSubscription,
        shareholderSubscription: merged.shareholderSubscription,
        totalSubscription: merged.totalSubscription,
        sharesOffered: merged.sharesOffered,
        sharesBid: merged.sharesBid,
        fetchedTimestamp: fetchedAt,
      }).onConflictDoUpdate({
        target: ipoSubscriptionHistory.ipoId,
        set: {
          dataSourceId,
          snapshotTimestamp: validation.data.snapshotTimestamp,
          qibSubscription: merged.qibSubscription,
          niiSubscription: merged.niiSubscription,
          bNiiSubscription: merged.bNiiSubscription,
          sNiiSubscription: merged.sNiiSubscription,
          retailSubscription: merged.retailSubscription,
          employeeSubscription: merged.employeeSubscription,
          shareholderSubscription: merged.shareholderSubscription,
          totalSubscription: merged.totalSubscription,
          sharesOffered: merged.sharesOffered,
          sharesBid: merged.sharesBid,
          fetchedTimestamp: fetchedAt,
        },
        setWhere: sql`EXCLUDED.snapshot_timestamp >= ${ipoSubscriptionHistory.snapshotTimestamp}`,
      });
      savedIposCount++;
      savedSubscriptionsCount++;
      subscriptionOutcomes.push({ ...rowIdentity, matchedSlug: target.slug, outcome: 'saved' });
    }

    await saveMarketQuoteSnapshot(marketQuotes);

    // 5. Record audit ingestion log including validation summary
    await db.insert(ingestionLogs).values({
      dataSourceId,
      status: validationIssues.some((v) => v.errors.length > 0) ? 'PARTIAL_SUCCESS' : 'SUCCESS',
      recordsProcessed: savedIposCount,
      details: {
        providerId,
        providerName,
        fetchedAt: fetchedAt.toISOString(),
        totalPayloadCount: ipoList.length,
        savedIposCount,
        gmpRecordsCount: gmpData.length,
        subscriptionRecordsCount: subscriptionData.length,
        savedGmpCount,
        savedSubscriptionsCount,
        gmpOutcomes: gmpOutcomes.slice(0, 100),
        subscriptionOutcomes: subscriptionOutcomes.slice(0, 100),
        validationIssuesCount: validationIssues.length,
        validationIssues: validationIssues.slice(0, 50),
      },
      createdAt: fetchedAt,
    });

    return {
      savedToDatabase: true,
      iposProcessed: savedIposCount,
      gmpProcessed: savedGmpCount,
      subscriptionsProcessed: savedSubscriptionsCount,
      gmpOutcomes: gmpOutcomes.slice(0, 100),
      subscriptionOutcomes: subscriptionOutcomes.slice(0, 100),
      dataSourceId,
    };
  } catch (err) {
    return {
      savedToDatabase: false,
      iposProcessed: 0,
      gmpProcessed: 0,
      subscriptionsProcessed: 0,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

/**
 * Record a provider failure or rate limit directly into Neon ingestion_logs.
 * Never stores or exposes secrets or API keys.
 */
export async function recordIngestionFailureLog(params: {
  providerId: string;
  providerName?: string;
  error: string;
  statusCode?: number;
  rateLimited?: boolean;
  attemptedAt?: Date;
}): Promise<void> {
  if (!isDatabaseConfigured()) return;

  try {
    const fetchedAt = params.attemptedAt || new Date();

    const [existingDs] = await db
      .select()
      .from(dataSources)
      .where(eq(dataSources.providerName, params.providerId))
      .limit(1);

    let dataSourceRow = existingDs;

    if (!dataSourceRow) {
      const [inserted] = await db
        .insert(dataSources)
        .values({
          providerName: params.providerId,
          isActive: true,
          priorityRank: 1,
        })
        .returning();
      dataSourceRow = inserted;
    }

    await db.insert(ingestionLogs).values({
      dataSourceId: dataSourceRow.id,
      status: params.rateLimited ? 'RATE_LIMITED' : 'FAILED',
      recordsProcessed: 0,
      details: {
        providerId: params.providerId,
        providerName: params.providerName || params.providerId,
        requestTimestamp: fetchedAt.toISOString(),
        status: params.rateLimited ? 'RATE_LIMITED' : 'FAILED',
        rateLimited: Boolean(params.rateLimited),
        responseStatus: params.statusCode || null,
        error: params.error,
        ingestionResult: 'Failed - snapshot preserved',
      },
      createdAt: fetchedAt,
    });
  } catch (err) {
    console.warn('Failed to record ingestion failure log in Neon:', err);
  }
}
