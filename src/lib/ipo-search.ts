import type { IpoItem } from '@/types/ipo';

const normalize = (value: string) => value.normalize('NFKD').toLowerCase()
  .replace(/\p{M}/gu, '').replace(/[^a-z0-9]+/g, ' ').trim();

function editDistance(left: string, right: string): number {
  let previous = Array.from({ length: right.length + 1 }, (_, index) => index);
  for (let i = 1; i <= left.length; i++) {
    const row = [i];
    for (let j = 1; j <= right.length; j++) {
      row[j] = Math.min(row[j - 1] + 1, previous[j] + 1, previous[j - 1] + Number(left[i - 1] !== right[j - 1]));
    }
    previous = row;
  }
  return previous[right.length];
}

function typoScore(query: string, word: string): number {
  if (query.length < 4 || word.length < 4 || Math.abs(query.length - word.length) > 3) return 0;
  const distance = editDistance(query, word);
  if (distance <= 1) return 60 - distance;
  if (distance === 2 && query[0] === word[0] &&
      (query.length >= 5 || query.at(-1) === word.at(-1))) return 48;
  if (distance === 3 && query.length >= 8 && query.slice(0, 2) === word.slice(0, 2)) return 37;
  return 0;
}

export function searchIpos(ipos: readonly IpoItem[], input: string) {
  const query = normalize(input);
  if (!query) return [];
  const compactQuery = query.replace(/ /g, '');
  const terms = query.split(' ');

  return ipos.flatMap((ipo) => {
    const company = normalize(ipo.companyName);
    const symbol = normalize(ipo.symbol);
    const slug = normalize(ipo.slug);
    const tokens = [...new Set(`${company} ${symbol} ${slug}`.split(' '))];
    let score = 0;
    if (symbol.replace(/ /g, '') === compactQuery || company === query) score = 100;
    else if (company.startsWith(query) || symbol.startsWith(query)) score = 90;
    else if (`${company} ${symbol} ${slug}`.includes(query)) score = 80;
    else if (terms.every((term) => tokens.some((token) => token.startsWith(term)))) score = 70;
    else {
      const scores = terms.map((term) => Math.max(0, ...tokens.map((token) =>
        token.startsWith(term) ? 65 : typoScore(term, token))));
      if (scores.every(Boolean)) score = Math.min(...scores);
    }

    return score > 0 ? [{ ipo, approximate: score < 70, score }] : [];
  }).sort((a, b) => b.score - a.score || a.ipo.companyName.localeCompare(b.ipo.companyName));
}
