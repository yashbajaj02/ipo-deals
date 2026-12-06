type Offering = {
  slug: string;
  companyName: string;
  category: string;
  dates?: { offerStartDate?: string; offerEndDate?: string };
};

export function uniqueIpoOfferings<T extends Offering>(items: T[], score: (item: T) => number): T[] {
  const offerings = new Map<string, T>();
  for (const item of items) {
    const name = item.companyName.toLowerCase()
      .replace(/\b(?:private|limited|ltd)\.?$/g, '')
      .replace(/\bprivate\s*$/g, '')
      .replace(/[^a-z0-9]/g, '');
    const key = name && item.dates?.offerStartDate && item.dates.offerEndDate
      ? JSON.stringify([item.category, name, item.dates.offerStartDate, item.dates.offerEndDate])
      : item.slug;
    const previous = offerings.get(key);
    if (!previous || score(item) > score(previous)) offerings.set(key, item);
  }
  return [...offerings.values()];
}
