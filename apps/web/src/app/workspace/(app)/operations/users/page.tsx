'use client';

import React from 'react';
import { UserCheck } from 'lucide-react';
import { BackOfficeAgentDirectory } from '../../../../../components/operations/BackOfficeAgentDirectory';

export default function BackOfficeUsersPage() {
  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4 pb-2 border-b border-border">
        <div className="flex items-center gap-3">
          <div className="p-2.5 rounded-xl bg-primary/10 text-primary border border-primary/20">
            <UserCheck className="h-6 w-6" />
          </div>
          <div>
            <h1 className="text-xl font-black">User Management</h1>
            <p className="text-xs text-muted-foreground">
              Read-only agent directory, assigned leads, and click-to-call access for Back Office.
            </p>
          </div>
        </div>
      </div>

      <BackOfficeAgentDirectory />
    </div>
  );
}
