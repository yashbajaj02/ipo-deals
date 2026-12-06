export interface ResearchSource {
  title: string;
  url: string;
}

export interface StoredResearchSummary {
  text?: string;
  sources?: ResearchSource[];
  issue?: IssueResearch;
}

export const issueResearchFields = [
  'priceBand', 'issuePrice', 'lotSize', 'minInvestment', 'issueSize',
  'faceValue', 'freshIssue', 'offerForSale', 'listingExchange', 'registrar',
] as const;

export type IssueResearchField = typeof issueResearchFields[number];
export type IssueResearch = Partial<Record<IssueResearchField, { value: string; approximate: boolean }>>;

export function isUsableResearchText(value: unknown): value is string {
  if (typeof value !== 'string' || !value.trim()) return false;
  return !/\b(?:insufficient_context|i(?:['’]m| am) sorry|could(?:n['’]t| not) (?:find|locate|verify)|unable to (?:find|locate|verify)|no (?:reliable|verified|official) (?:information|data|sources|documents))\b/i.test(value);
}

export function readIssueResearch(value: unknown, forceApproximate = false): IssueResearch {
  if (!value || typeof value !== 'object') return {};
  const record = value as Record<string, unknown>;
  const fields: IssueResearch = {};
  for (const key of issueResearchFields) {
    const field = record[key] as { value?: unknown; approximate?: unknown } | undefined;
    if (typeof field?.value !== 'string') continue;
    const text = field.value.trim();
    if (!text || text.length > 150 || /^(?:null|unknown|n\/a|unavailable|—)$/i.test(text)) continue;
    fields[key] = { value: text, approximate: forceApproximate || field.approximate !== false };
  }
  return fields;
}

export function readResearchSummary(value: string | null | undefined): {
  text?: string;
  sources?: ResearchSource[];
  issue?: IssueResearch;
  providers?: { about?: string | null; issue?: Partial<Record<IssueResearchField, string>> };
} {
  if (!value) return {};
  if (!value.startsWith('{')) return { text: isUsableResearchText(value) ? value : undefined };

  try {
    const stored = JSON.parse(value);
    if (typeof stored.text === 'string' && (Array.isArray(stored.sources) || stored.issue)) {
      const sources = (Array.isArray(stored.sources) ? stored.sources : []).filter((source: Partial<ResearchSource> | null) =>
        typeof source?.title === 'string' && typeof source.url === 'string' && source.url.startsWith('https://'),
      );
      return {
        text: isUsableResearchText(stored.text) ? stored.text : undefined,
        sources,
        issue: readIssueResearch(stored.issue),
        providers: stored.providers && typeof stored.providers === 'object' ? stored.providers : undefined,
      };
    }
  } catch {
    // Preserve summaries saved as plain text.
  }
  return { text: value };
}
