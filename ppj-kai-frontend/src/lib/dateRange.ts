/** YYYY-MM-DD in the viewer's local time, matching what an `<input type="date">` returns. */
export function localDateKey(value: string | Date): string {
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return '';
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/** Inclusive range check on YYYY-MM-DD keys; an empty `from`/`to` leaves that side open. */
export function inDateRange(dateKey: string, from: string, to: string): boolean {
  if (from && dateKey < from) return false;
  if (to && dateKey > to) return false;
  return true;
}
