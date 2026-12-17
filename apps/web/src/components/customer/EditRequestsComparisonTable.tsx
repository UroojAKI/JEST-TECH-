'use client';

import React from 'react';
import type { ChangedFieldDiff } from '../../repositories/customer-edit-requests.repository';

function formatFieldValue(field: string, value: string | boolean | null | undefined): string {
  if (value === null || value === undefined || value === '') return '—';
  if (typeof value === 'boolean') return value ? 'Yes' : 'No';
  if (field.toLowerCase().includes('date') && /^\d{4}-\d{2}-\d{2}/.test(String(value))) {
    const d = new Date(String(value));
    if (!Number.isNaN(d.getTime())) {
      return d.toLocaleDateString('en-IN', {
        day: '2-digit',
        month: 'short',
        year: 'numeric',
      });
    }
  }
  return String(value);
}

const SECTION_BADGE: Record<string, string> = {
  CUSTOMER: 'bg-blue-500/10 text-blue-600 border-blue-500/20',
  VEHICLE: 'bg-amber-500/10 text-amber-700 border-amber-500/20',
  POLICY: 'bg-emerald-500/10 text-emerald-700 border-emerald-500/20',
};

export function EditRequestsComparisonTable({
  changedFields,
}: {
  changedFields: ChangedFieldDiff[];
}) {
  const rows = Array.isArray(changedFields)
    ? changedFields.filter((f) => f.previousValue !== f.newValue)
    : [];

  if (rows.length === 0) {
    return (
      <div className="p-4 rounded-xl border bg-muted/30 text-xs text-muted-foreground text-center">
        No modified fields recorded.
      </div>
    );
  }

  return (
    <div className="rounded-xl border overflow-hidden bg-card">
      <table className="w-full text-xs text-left">
        <thead className="bg-muted/50 border-b text-muted-foreground font-semibold">
          <tr>
            <th className="px-3.5 py-2.5">Field</th>
            <th className="px-3.5 py-2.5">Previous Value</th>
            <th className="px-3.5 py-2.5">New Value</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-border">
          {rows.map((item, idx) => (
            <tr key={`${item.section}-${item.entityId}-${item.field}-${idx}`} className="hover:bg-muted/20">
              <td className="px-3.5 py-2.5 align-top">
                <div className="flex items-center gap-1.5 flex-wrap">
                  <span
                    className={`px-1.5 py-0.5 rounded text-[9px] font-bold uppercase border ${
                      SECTION_BADGE[item.section] || 'bg-muted text-foreground'
                    }`}
                  >
                    {item.section}
                  </span>
                  <span className="font-semibold text-foreground">{item.label}</span>
                </div>
                {item.entityLabel && item.section !== 'CUSTOMER' && (
                  <div className="text-[10px] text-muted-foreground font-mono mt-0.5">
                    {item.entityLabel}
                  </div>
                )}
              </td>
              <td className="px-3.5 py-2.5 align-top font-mono text-muted-foreground">
                <span className="line-through decoration-rose-400/70">
                  {formatFieldValue(item.field, item.previousValue)}
                </span>
              </td>
              <td className="px-3.5 py-2.5 align-top font-mono font-semibold text-emerald-700 dark:text-emerald-400">
                {formatFieldValue(item.field, item.newValue)}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
