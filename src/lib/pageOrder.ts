/**
 * Pure helpers for the page-reorder UI. The order is a list of 0-based
 * source page indices; the UI edits it, reorderPdf writes it.
 */

/** Move the item at `from` to position `to`. Out-of-range moves are ignored. */
export function movePage(order: readonly number[], from: number, to: number): number[] {
  const n = order.length;
  if (from < 0 || from >= n || to < 0 || to >= n || from === to) return [...order];
  const next = [...order];
  const [item] = next.splice(from, 1);
  next.splice(to, 0, item);
  return next;
}

/** Remove the item at `at`. A document must keep at least one page. */
export function removePage(order: readonly number[], at: number): number[] {
  if (order.length <= 1 || at < 0 || at >= order.length) return [...order];
  return order.filter((_, i) => i !== at);
}
