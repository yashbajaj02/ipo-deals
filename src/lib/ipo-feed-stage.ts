import type { IpoDatesData, IpoItem } from '@/types/ipo';

export function getPastIpoDate(dates: IpoDatesData, asOfDate: string): string | undefined {
  if (dates.listingDate && dates.listingDate <= asOfDate) return dates.listingDate;
}

export function getIpoFeedStage(status: IpoItem['status']) {
  if (status === 'LISTED') return 'PAST';
  if (status === 'OPEN') return 'CURRENT';
  return status;
}
