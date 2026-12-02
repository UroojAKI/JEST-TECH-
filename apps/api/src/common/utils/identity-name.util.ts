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
 * Requires the primary given name (first token) to match (or exact same token
 * set in different order) so family members sharing a father's name and surname
 * (e.g. "Sadashiv Koli" vs "SHITAL SADASHIV KOLI") are never conflated.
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

  const eTokens = eFull.split(/\s+/).filter(Boolean);
  const iTokens = iFull.split(/\s+/).filter(Boolean);
  if (eTokens.length === 0 || iTokens.length === 0) return true;

  // Allow identical name tokens in reversed order (e.g. "Koli Sadashiv" vs "Sadashiv Koli")
  if (
    eTokens.length === iTokens.length &&
    eTokens.every((t) => iTokens.includes(t))
  ) {
    return true;
  }

  const eFirst = eTokens[0];
  const iFirst = iTokens[0];
  const eLast = eTokens[eTokens.length - 1];
  const iLast = iTokens[iTokens.length - 1];

  const firstTokensMatch =
    eFirst === iFirst ||
    (eTokens.length > 1 &&
      iTokens.length > 1 &&
      eLast === iLast &&
      ((eFirst.length === 1 && iFirst.startsWith(eFirst)) ||
        (iFirst.length === 1 && eFirst.startsWith(iFirst))));

  if (!firstTokensMatch) {
    return false;
  }

  // If both names include a surname/additional token, surnames must match
  if (eTokens.length > 1 && iTokens.length > 1 && eLast !== iLast) {
    return false;
  }

  return true;
}
