/**
 * Returns true if the given name is a generic placeholder rather than a real person's name.
 */
export function isPlaceholderPersonName(
  firstName?: string | null,
  lastName?: string | null,
): boolean {
  const norm = (firstName || '').trim().toLowerCase();
  return (
    !norm ||
    norm === 'provisional' ||
    norm === 'unknown' ||
    norm === 'prospect' ||
    (norm === 'customer' && !lastName)
  );
}

/**
 * Checks whether two person names plausibly refer to the same individual.
 * Used to avoid silently attaching a new customer onto an unrelated contact
 * when phone numbers or emails are shared (e.g. agent/family numbers).
 */
export function arePersonNamesCompatible(
  existingFirst?: string | null,
  existingLast?: string | null,
  incomingFirst?: string | null,
  incomingLast?: string | null,
): boolean {
  if (
    isPlaceholderPersonName(existingFirst, existingLast) ||
    isPlaceholderPersonName(incomingFirst, incomingLast)
  ) {
    return true;
  }
  const clean = (s?: string | null) =>
    (s || '').toLowerCase().replace(/[^a-z0-9]/g, ' ').trim();
  const eFull = `${clean(existingFirst)} ${clean(existingLast)}`.trim();
  const iFull = `${clean(incomingFirst)} ${clean(incomingLast)}`.trim();
  if (!eFull || !iFull || eFull === iFull) return true;
  const eWords = eFull.split(/\s+/).filter((w) => w.length > 2);
  const iWords = iFull.split(/\s+/).filter((w) => w.length > 2);
  if (eWords.length === 0 || iWords.length === 0) return eFull === iFull;
  return iWords.some((w) => eWords.includes(w));
}
