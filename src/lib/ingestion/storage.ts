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
  ipoListingResults,
  ingestionLogs,
  ipoStagingRecords,
} from '@/db/schema';
import { eq, and, or, sql, desc } from 'drizzle-orm';
import {
  NormalizedIpoPayload,
  NormalizedGmpPayload,
  NormalizedSubscriptionPayload,
} from './types';
import {
  validateIpoPayload,
  validateGmpPayload,
  validateSubscriptionPayload,
} from './validator';
import {
  mergeIpoRecord,
  mergeIpoDates,
  mergeSubscriptionSnapshot,
  mergeGmpSnapshot,
  mergeListingResults,
} from './merger';
import { DOCUMENT_FIELDS, isCanonicalIpo, isOfficialDocumentPayload, normalizeCompanyIdentity, stageFingerprint, type IpoSourceMetadata } from './canonical';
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

function offerWindowsOverlap(
  existingStart: string | Date | null | undefined,
  existingEnd: string | Date | null | undefined,
  incomingStart: string | null | undefined,
  incomingEnd: string | null | undefined,
): boolean {
  if (!existingStart || !existingEnd || !incomingStart || !incomingEnd) return false;
  const priorStart = String(existingStart).slice(0, 10);
  const priorEnd = String(existingEnd).slice(0, 10);
  return incomingStart <= priorEnd && priorStart <= incomingEnd;
}

function matchesProviderIdentity(
  provider: Pick<NormalizedGmpPayload | NormalizedSubscriptionPayload, 'companySlug' | 'companyName' | 'symbol' | 'isin'>,
  ipo: Pick<NormalizedIpoPayload, 'slug' | 'companyName' | 'symbol' | 'isin'>
): boolean {
  if (provider.isin && ipo.isin && provider.isin.trim().toUpperCase() === ipo.isin.trim().toUpperCase()) return true;
  if (provider.symbol && ipo.symbol && provider.symbol.trim().toUpperCase() === ipo.symbol.trim().toUpperCase()) return true;
  if (provider.companySlug && ipo.slug && provider.companySlug.trim().toLowerCase() === ipo.slug.trim().toLowerCase()) return true;
  const providerName = normalizeCompanyIdentity(provider.companyName);
  return providerName.length >= 5 && providerName === normalizeCompanyIdentity(ipo.companyName);
}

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
    const asOfDate = getISTDateString(fetchedAt);
    const listingCutoff = getDaysPriorIST(asOfDate, LISTED_IPO_RETENTION_DAYS);
    const marketQuotes = new Map<string, IpoMarketQuote>();

    // 2. Validate and upsert each IPO and its dates
    for (const providerItem of ipoList) {
      const rawItem = cleanIncomingIpo(providerItem);
      // Match in stable-key priority order. If ISIN and symbol point to
      // different live records, quarantine the feed row rather than merging
      // two issuers or letting an arbitrary LIMIT 1 choose the winner.
      const identityClauses = [sql`${ipos.slug} = ${rawItem.slug}`];
      if (rawItem.isin) identityClauses.push(sql`upper(btrim(${ipos.isin})) = ${rawItem.isin.trim().toUpperCase()}`);
      if (rawItem.symbol) identityClauses.push(sql`upper(btrim(${ipos.symbol})) = ${rawItem.symbol.trim().toUpperCase()}`);
      const identityCandidates = await db
        .select()
        .from(ipos)
        .where(and(eq(ipos.isArchived, false), or(...identityClauses)));
      const isinMatches = rawItem.isin
        ? identityCandidates.filter((row) => row.isin?.trim().toUpperCase() === rawItem.isin?.trim().toUpperCase())
        : [];
      const symbolMatches = rawItem.symbol
        ? identityCandidates.filter((row) => row.symbol?.trim().toUpperCase() === rawItem.symbol?.trim().toUpperCase())
        : [];
      const slugMatches = identityCandidates.filter((row) => row.slug === rawItem.slug);
      const stableMatches = [
        ...isinMatches,
        ...symbolMatches.filter((row) => !isinMatches.some((candidate) => candidate.id === row.id)),
      ];
      if (isinMatches.length > 1 || symbolMatches.length > 1 ||
          (isinMatches.length === 1 && symbolMatches.length === 1 && isinMatches[0].id !== symbolMatches[0].id)) {
        validationIssues.push({ slug: rawItem.slug, warnings: [], errors: ['Provider identifiers resolve to conflicting IPO rows'] });
        continue;
      }
      let matchedIpo = isinMatches[0] ?? symbolMatches[0] ?? slugMatches[0] ?? stableMatches[0];

      // A provider can publish the same IPO under a changed slug or mistaken
      // exchange ticker. Use normalized issuer name only when the offer window
      // overlaps; conflicting canonical identifiers are quarantined instead
      // of creating a second public IPO row.
      if (!matchedIpo) {
        const normalizedName = normalizeCompanyIdentity(rawItem.companyName);
        if (normalizedName.length >= 5) {
          const sameBoardRows = await db
            .select({
              ipo: ipos,
              offerStartDate: ipoDates.offerStartDate,
              offerEndDate: ipoDates.offerEndDate,
            })
            .from(ipos)
            .leftJoin(ipoDates, eq(ipoDates.ipoId, ipos.id))
            .where(and(eq(ipos.isArchived, false), eq(ipos.category, rawItem.category)));
          const sameOfferRows = sameBoardRows.filter((row) =>
            normalizeCompanyIdentity(row.ipo.companyName) === normalizedName &&
            offerWindowsOverlap(
              row.offerStartDate,
              row.offerEndDate,
              rawItem.dates.offerStartDate,
              rawItem.dates.offerEndDate,
            )
          );

          if (sameOfferRows.length === 1) {
            const candidate = sameOfferRows[0].ipo;
            const conflictingIsin = Boolean(rawItem.isin && candidate.isin && rawItem.isin.trim().toUpperCase() !== candidate.isin.trim().toUpperCase());
            const conflictingSymbol = Boolean(rawItem.symbol && candidate.symbol && rawItem.symbol.trim().toUpperCase() !== candidate.symbol.trim().toUpperCase());
            if (conflictingIsin || conflictingSymbol) {
              const fingerprint = stageFingerprint(rawItem);
              await db.insert(ipoStagingRecords).values({
                fingerprint,
                providerId,
                companyName: rawItem.companyName,
                symbol: rawItem.symbol,
                isin: rawItem.isin,
                reason: 'Same issuer and offer dates have conflicting canonical identifiers',
                payload: rawItem,
                lastSeenAt: fetchedAt,
              }).onConflictDoUpdate({
                target: ipoStagingRecords.fingerprint,
                set: { providerId, companyName: rawItem.companyName, symbol: rawItem.symbol, isin: rawItem.isin, payload: rawItem, lastSeenAt: fetchedAt },
              });
              validationIssues.push({ slug: rawItem.slug, warnings: [], errors: ['Issuer/date match has conflicting ISIN or exchange symbol; record quarantined'] });
              continue;
            }
            matchedIpo = candidate;
          } else if (sameOfferRows.length > 1) {
            const fingerprint = stageFingerprint(rawItem);
            await db.insert(ipoStagingRecords).values({
              fingerprint,
              providerId,
              companyName: rawItem.companyName,
              symbol: rawItem.symbol,
              isin: rawItem.isin,
              reason: 'Multiple canonical rows match issuer name and overlapping offer dates',
              payload: rawItem,
              lastSeenAt: fetchedAt,
            }).onConflictDoUpdate({
              target: ipoStagingRecords.fingerprint,
              set: { providerId, companyName: rawItem.companyName, symbol: rawItem.symbol, isin: rawItem.isin, payload: rawItem, lastSeenAt: fetchedAt },
            });
            validationIssues.push({ slug: rawItem.slug, warnings: [], errors: ['Issuer/date identity is ambiguous; record quarantined'] });
            continue;
          }
        }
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
      if (!isCanonicalIpo(item)) {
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
        if (existingIpo) {
          await db.update(ipos).set({ isArchived: true, updatedAt: fetchedAt }).where(eq(ipos.id, existingIpo.id));
        }
        continue;
      }
      const retentionDate = item.dates.listingDate ?? existingDates?.listingDate;
      if (retentionDate && retentionDate <= listingCutoff) continue;

      // 1. Field-level non-destructive merge of IPO core fields
      // Keep the first canonical slug stable when a provider changes its slug.
      if (existingIpo?.slug && (existingIpo.isin === item.isin || existingIpo.symbol === item.symbol)) {
        item.slug = existingIpo.slug;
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

      // 3. Field-level non-destructive merge of Listing Results
      if (upsertedIpo && item.listingPrice != null && !isNaN(item.listingPrice) && item.listingPrice > 0) {
        const [existingListing] = await db
          .select()
          .from(ipoListingResults)
          .where(eq(ipoListingResults.ipoId, upsertedIpo.id))
          .limit(1);

        const mergedListing = mergeListingResults(existingListing, {
          issuePrice: item.issuePrice ?? (item.priceBandMin && item.priceBandMin === item.priceBandMax ? item.priceBandMax : undefined),
          listingPrice: item.listingPrice,
          listedDate: mergedDates.listingDate || undefined,
        });

        if (existingListing) {
          await db
            .update(ipoListingResults)
            .set({
              issuePrice: mergedListing.issuePrice,
              listingPrice: mergedListing.listingPrice,
              listedDate: mergedListing.listedDate,
            })
            .where(eq(ipoListingResults.id, existingListing.id));
        } else {
          await db.insert(ipoListingResults).values({
            ipoId: upsertedIpo.id,
            issuePrice: mergedListing.issuePrice,
            listingPrice: mergedListing.listingPrice,
            listedDate: mergedListing.listedDate,
          });
        }
      }

      const listedDate = mergedDates.listingDate ?? undefined;
      if (item.currentPrice && listedDate && listedDate <= asOfDate) {
        marketQuotes.set(upsertedIpo.id, { ltp: item.currentPrice, lastUpdated: fetchedAt.toISOString(), source: providerName });
      }
    }

    // Resolve dynamic feed rows by stable identity first, then normalized name
    // as a unique fallback. Ambiguous names are intentionally left untouched.
    const catalogRows = await db.select({
      id: ipos.id, slug: ipos.slug, companyName: ipos.companyName, symbol: ipos.symbol, isin: ipos.isin,
      status: ipos.status, isArchived: ipos.isArchived, listingDate: ipoDates.listingDate,
      offerStartDate: ipoDates.offerStartDate, offerEndDate: ipoDates.offerEndDate,
    }).from(ipos).leftJoin(ipoDates, eq(ipoDates.ipoId, ipos.id));

    for (const gmp of gmpData) {
      const matches = catalogRows.filter((row) => !row.isArchived && matchesProviderIdentity(gmp, row));
      if (matches.length !== 1) continue;
      const target = matches[0];
      const listingDate = target.listingDate ? String(target.listingDate) : undefined;
      if (!['UPCOMING', 'OPEN', 'CLOSED'].includes(target.status) ||
          (listingDate && listingDate <= asOfDate) || !isBeforeListing(fetchedAt, listingDate) ||
          !isBeforeListing(gmp.sourceTimestamp, listingDate)) continue;

      const validation = validateGmpPayload(gmp);
      if (!validation.isValid || !validation.data) continue;
      const [latest] = await db.select().from(ipoGmpHistory)
        .where(and(eq(ipoGmpHistory.ipoId, target.id), eq(ipoGmpHistory.snapshotDateIst, asOfDate)))
        .orderBy(desc(ipoGmpHistory.sourceTimestamp)).limit(1);
      const sourceTime = validation.data.sourceTimestamp.getTime();
      if (latest?.sourceTimestamp && sourceTime < latest.sourceTimestamp.getTime()) continue;
      if (latest?.sourceTimestamp && sourceTime === latest.sourceTimestamp.getTime() &&
          Number(latest.gmpAmount) === validation.data.gmpAmount && Number(latest.gmpPercentage) === validation.data.gmpPercentage) continue;

      const merged = mergeGmpSnapshot(latest, validation.data);
      await db.insert(ipoGmpHistory).values({
        ipoId: target.id, snapshotDateIst: asOfDate, dataSourceId,
        gmpAmount: merged.gmpAmount,
        gmpPercentage: merged.gmpPercentage,
        estimatedListingPrice: merged.estimatedListingPrice,
        sourceTimestamp: validation.data.sourceTimestamp,
        fetchedTimestamp: fetchedAt,
        verificationStatus: 'PROVISIONAL',
      }).onConflictDoUpdate({
        target: [ipoGmpHistory.ipoId, ipoGmpHistory.snapshotDateIst],
        set: {
          dataSourceId,
          gmpAmount: merged.gmpAmount,
          gmpPercentage: merged.gmpPercentage,
          estimatedListingPrice: merged.estimatedListingPrice,
          sourceTimestamp: validation.data.sourceTimestamp,
          fetchedTimestamp: fetchedAt,
          verificationStatus: 'PROVISIONAL',
        },
        setWhere: sql`EXCLUDED.source_timestamp > ${ipoGmpHistory.sourceTimestamp}
          OR (EXCLUDED.source_timestamp = ${ipoGmpHistory.sourceTimestamp}
            AND EXCLUDED.fetched_timestamp > ${ipoGmpHistory.fetchedTimestamp})`,
      });
      savedIposCount++;
    }

    for (const sub of subscriptionData) {
      const matches = catalogRows.filter((row) => !row.isArchived && matchesProviderIdentity(sub, row));
      if (matches.length !== 1) continue;
      const target = matches[0];
      const openDate = target.offerStartDate ? String(target.offerStartDate) : undefined;
      const closeDate = target.offerEndDate ? String(target.offerEndDate) : undefined;
      if (!isSubscriptionOfferOpen(target.status, openDate, closeDate, asOfDate, getISTTimeString(fetchedAt))) continue;

      const validation = validateSubscriptionPayload(sub);
      if (!validation.isValid || !validation.data) continue;
      const [latest] = await db.select().from(ipoSubscriptionHistory)
        .where(eq(ipoSubscriptionHistory.ipoId, target.id)).limit(1);
      if (latest && latest.snapshotTimestamp.getTime() > validation.data.snapshotTimestamp.getTime()) continue;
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
          latest.sharesBid === merged.sharesBid) continue;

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
        validationIssuesCount: validationIssues.length,
        validationIssues: validationIssues.slice(0, 50),
      },
      createdAt: fetchedAt,
    });

    return {
      savedToDatabase: true,
      iposProcessed: savedIposCount,
      gmpProcessed: gmpData.length,
      subscriptionsProcessed: subscriptionData.length,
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
