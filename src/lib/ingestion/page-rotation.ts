export function getNextIpoAlertsPage(
  lastPage: number | null,
  totalPages: number,
  requestedPage?: number,
): number {
  const pageCount = Number.isInteger(totalPages) && totalPages > 0 ? totalPages : 0;

  if (Number.isInteger(requestedPage) && requestedPage! > 0) {
    return pageCount > 0 ? ((requestedPage! - 1) % pageCount) + 1 : requestedPage!;
  }

  if (!pageCount || !Number.isInteger(lastPage) || lastPage! < 1) return 1;
  return (lastPage! % pageCount) + 1;
}
