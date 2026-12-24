export interface DefaultPolicyDates {
  startDate: string;
  endDate: string;
}

function toYmd(value?: string | Date | null): string | null {
  if (!value) return null;
  if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value.trim())) {
    return value.trim();
  }
  const d = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(d.getTime())) return null;
  return d.toISOString().split('T')[0];
}

function addDaysYmd(ymd: string, days: number): string {
  const [y, m, d] = ymd.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  dt.setUTCDate(dt.getUTCDate() + days);
  return dt.toISOString().split('T')[0];
}

function addYearsMinusOneDayYmd(ymd: string, years: number): string {
  const [y, m, d] = ymd.split('-').map(Number);
  const dt = new Date(Date.UTC(y + Math.max(1, years), m - 1, d));
  dt.setUTCDate(dt.getUTCDate() - 1);
  return dt.toISOString().split('T')[0];
}

/**
 * Resolves default policy start/end dates for issuance forms.
 * For active continuous renewals, starts the day after the expiring policy's end date
 * instead of today so issuance does not collide with the still-running predecessor window.
 */
export function resolveDefaultPolicyDates(quote: any): DefaultPolicyDates {
  const today = new Date().toISOString().split('T')[0];
  const explicitStart = toYmd(
    quote?.policyStartDate || (quote?.healthMetadata as any)?.policyStartDate,
  );
  const explicitEnd = toYmd(
    quote?.policyEndDate || (quote?.healthMetadata as any)?.policyEndDate,
  );

  const tenureRaw = Number(
    quote?.policyTenure ??
      quote?.calculationSnapshot?.inputs?.tpTenureYears ??
      quote?.calculationSnapshot?.inputs?.policyTenure ??
      1,
  );
  const tenureYears =
    Number.isFinite(tenureRaw) && tenureRaw > 0 ? Math.floor(tenureRaw) : 1;

  if (explicitStart) {
    return {
      startDate: explicitStart,
      endDate: explicitEnd || addYearsMinusOneDayYmd(explicitStart, tenureYears),
    };
  }

  const prevExpiry = toYmd(
    quote?.motorMetadata?.previousPolicyDetails?.policyExpiryDate ||
      quote?.calculationSnapshot?.inputs?.previousPolicyExpiryDate ||
      quote?.renewalOfPolicy?.expiryDate,
  );
  const authStart = toYmd(
    quote?.calculationSnapshot?.authoritativeDates?.effectiveStartDate,
  );
  const authEnd = toYmd(
    quote?.calculationSnapshot?.authoritativeDates?.effectiveEndDate,
  );

  let startDate = today;
  if (prevExpiry && prevExpiry >= today) {
    startDate = addDaysYmd(prevExpiry, 1);
  } else if (authStart && authStart > today) {
    startDate = authStart;
  }

  const endDate =
    explicitEnd ||
    (authStart === startDate && authEnd
      ? authEnd
      : addYearsMinusOneDayYmd(startDate, tenureYears));

  return { startDate, endDate };
}
