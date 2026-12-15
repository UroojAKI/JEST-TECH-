'use client';

import React, { useState, useEffect } from 'react';
import Link from 'next/link';
import { AppShell } from '../../../components/layout/app-shell';
import { Users, Plus, Key, Lock, Unlock, Search, Loader2, CheckCircle2, Copy, Eye, Phone, ChevronLeft, ChevronRight } from 'lucide-react';
import { StatusBadge } from '../../../components/ui/status-badge';
import { ClickToCallButton } from '../../../components/telephony/ClickToCallButton';
import { toast } from 'sonner';
import { useAdminUsers } from '../../../hooks/useAdmin';
import { adminRepository } from '../../../repositories/admin.repository';
import { apiClient } from '../../../lib/api-client';
import { sanitizeTenDigitPhone, validateOptionalTenDigitPhone } from '../../../lib/user-phone';
import { useQueryClient, useQuery } from '@tanstack/react-query';

export default function UserManagementPage() {
  const queryClient = useQueryClient();
  const [statusFilter, setStatusFilter] = useState<string>('ALL');
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [debouncedSearch, setDebouncedSearch] = useState<string>('');
  const [page, setPage] = useState<number>(1);
  const [pageSize, setPageSize] = useState<number>(50);
  const [viewAll, setViewAll] = useState<boolean>(false);

  useEffect(() => {
    const timer = setTimeout(() => {
      setDebouncedSearch(searchQuery);
      setPage(1);
    }, 300);
    return () => clearTimeout(timer);
  }, [searchQuery]);
  const [showCreateForm, setShowCreateForm] = useState(false);
  const [invitationMode, setInvitationMode] = useState(false);
  const [newFirstName, setNewFirstName] = useState('');
  const [newLastName, setNewLastName] = useState('');
  const [newEmail, setNewEmail] = useState('');
  const [newPhone, setNewPhone] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [newRole, setNewRole] = useState('AGENT');
  const [newBranchId, setNewBranchId] = useState('');
  const [newCollectContacts, setNewCollectContacts] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);

  const { data: branches = [] } = useQuery({
    queryKey: ['admin-branches'],
    queryFn: adminRepository.getBranches,
  });

  const { data: roles = [] } = useQuery({
    queryKey: ['admin-roles'],
    queryFn: adminRepository.getRoles,
  });

  // Success Modal state
  const [createdCredentials, setCreatedCredentials] = useState<{ email: string; password: string } | null>(null);

  // Reset Password Modal state
  const [resetModalUser, setResetModalUser] = useState<any | null>(null);
  const [customResetPassword, setCustomResetPassword] = useState('');
  const [isResetting, setIsResetting] = useState(false);

  // Edit Mobile Modal state
  const [editPhoneModalUser, setEditPhoneModalUser] = useState<any | null>(null);
  const [editPhoneValue, setEditPhoneValue] = useState('');
  const [isSavingPhone, setIsSavingPhone] = useState(false);

  const {
    users,
    total,
    totalPages,
    isLoading,
    isFetching,
    isError,
    updateUserStatus,
    updateUser,
    isUpdating,
  } = useAdminUsers({
    status: statusFilter !== 'ALL' ? statusFilter : undefined,
    search: debouncedSearch || undefined,
    page,
    limit: pageSize,
    viewAll,
  });

  const userRows = Array.isArray(users) ? users : ((users as any)?.data || (users as any)?.items || []);
  const totalUsersCount = total ?? userRows.length;
  const computedTotalPages = totalPages ?? 1;

  if (isLoading && users.length === 0) {
    return (
      <AppShell>
        <div className="p-8 text-center text-muted-foreground text-sm animate-pulse">Loading users...</div>
      </AppShell>
    );
  }

  if (isError) {
    return (
      <AppShell>
        <div className="p-8 text-center text-red-500 text-sm">Failed to load users. Please try again.</div>
      </AppShell>
    );
  }

  const handleSetStatus = (user: any, targetStatus: string) => {
    updateUserStatus({
      id: user.id,
      status: targetStatus,
      reason: `Status transitioned to ${targetStatus} by administrator`,
    });
  };

  const handleToggleLock = (user: any) => {
    const nextStatus = user.status === 'LOCKED' || user.status === 'SUSPENDED' ? 'ACTIVE' : 'LOCKED';
    handleSetStatus(user, nextStatus);
  };

  const handleToggleCollectContacts = async (user: any) => {
    try {
      const nextVal = !user.collectContacts;
      await updateUser({ id: user.id, data: { collectContacts: nextVal } });
      toast.success(
        `Contact collection for ${user.firstName} ${user.lastName} set to ${
          nextVal ? 'REQUIRED (ON)' : 'OPTIONAL (OFF)'
        }`
      );
    } catch {
      // Error toast is already displayed by the mutation
    }
  };

  const handleOpenResetModal = (user: any) => {
    setResetModalUser(user);
    setCustomResetPassword('');
  };

  const handleOpenEditPhoneModal = (user: any) => {
    setEditPhoneModalUser(user);
    setEditPhoneValue(sanitizeTenDigitPhone(user.phone || ''));
  };

  const handleSaveEditPhone = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editPhoneModalUser) return;
    const phoneCheck = validateOptionalTenDigitPhone(editPhoneValue);
    if (!phoneCheck.valid) {
      return void toast.error(phoneCheck.error);
    }

    setIsSavingPhone(true);
    try {
      const nextPhone = phoneCheck.normalized || null;
      await updateUser({ id: editPhoneModalUser.id, data: { phone: nextPhone } });
      await queryClient.invalidateQueries({
        queryKey: ['admin', 'users', 'workspace', editPhoneModalUser.id],
      });
      toast.success(
        nextPhone
          ? `Mobile number updated for ${editPhoneModalUser.firstName} ${editPhoneModalUser.lastName}`
          : `Mobile number cleared for ${editPhoneModalUser.firstName} ${editPhoneModalUser.lastName}`
      );
      setEditPhoneModalUser(null);
      setEditPhoneValue('');
    } catch {
      // Error toast is already displayed by the mutation
    } finally {
      setIsSavingPhone(false);
    }
  };

  const handleConfirmResetPassword = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!resetModalUser) return;
    setIsResetting(true);
    try {
      const res = await adminRepository.resetUserPassword(resetModalUser.id, customResetPassword || undefined);
      toast.success(`Password reset successfully for ${resetModalUser.email}`);
      setCreatedCredentials({
        email: resetModalUser.email,
        password: res?.newPassword || customResetPassword,
      });
      setResetModalUser(null);
    } catch (error: any) {
      const errData = error?.response?.data?.error || error?.response?.data;
      const rawMessage = errData?.message || error?.message;
      const displayMsg = Array.isArray(rawMessage) ? rawMessage.join(', ') : (rawMessage || 'Failed to reset password');
      toast.error(displayMsg);
    } finally {
      setIsResetting(false);
    }
  };

  const handleCreateUser = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanFirstName = newFirstName.trim();
    const cleanLastName = newLastName.trim();
    const cleanEmail = newEmail.trim().toLowerCase();
    const cleanPassword = newPassword.trim();
    const phoneCheck = validateOptionalTenDigitPhone(newPhone);

    if (!cleanFirstName || !cleanLastName) {
      return void toast.error('First name and last name are required');
    }
    if (!cleanEmail) {
      return void toast.error('Work email address is required');
    }
    if (!phoneCheck.valid) {
      return void toast.error(phoneCheck.error);
    }
    if (cleanPassword && cleanPassword.length < 6) {
      return void toast.error('Initial password must be at least 6 characters long');
    }

    setIsSubmitting(true);
    try {
      if (invitationMode) {
        await apiClient.post('/users/invitations', {
          firstName: cleanFirstName,
          lastName: cleanLastName,
          email: cleanEmail,
          phone: phoneCheck.normalized || undefined,
          role: newRole,
          collectContacts: newRole === 'AGENT' && newCollectContacts,
          branchId: newBranchId || undefined,
        });
        toast.success(`Invitation sent to ${cleanEmail}. The link expires in 72 hours.`);
      } else {
        const res = await adminRepository.createUser({
          firstName: cleanFirstName,
          lastName: cleanLastName,
          email: cleanEmail,
          phone: phoneCheck.normalized || undefined,
          password: cleanPassword || undefined,
          role: newRole,
          collectContacts: newRole === 'AGENT' && newCollectContacts,
          branchId: newBranchId || undefined,
        });
        toast.success('User created successfully');
        setCreatedCredentials({
          email: cleanEmail,
          password: (res as any)?.initialPassword || cleanPassword,
        });
      }

      queryClient.invalidateQueries({ queryKey: ['admin-users'] });
      setShowCreateForm(false);
      setNewFirstName('');
      setNewLastName('');
      setNewEmail('');
      setNewPhone('');
      setNewPassword('');
      setNewRole('AGENT');
      setNewBranchId('');
      setNewCollectContacts(false);
    } catch (error: any) {
      const errData = error?.response?.data?.error || error?.response?.data;
      const rawMessage = errData?.message || error?.message;
      const displayMsg = Array.isArray(rawMessage)
        ? rawMessage.join(', ')
        : (rawMessage || 'Failed to create user');
      toast.error(displayMsg);
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleCopyCredentials = () => {
    if (!createdCredentials) return;
    const text = `JEST Policy CRM Login:\nEmail: ${createdCredentials.email}\nPassword: ${createdCredentials.password}`;
    navigator.clipboard.writeText(text);
    toast.success('Credentials copied to clipboard!');
  };

  return (
    <AppShell>
      {/* Page Header */}
      <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-3">
        <div>
          <h1 className="text-xl font-bold tracking-tight flex items-center gap-2">
            <Users className="h-5 w-5 text-primary" /> User Account Management & RBAC Provisioning
          </h1>
          <p className="text-xs text-muted-foreground">Manage system users, employee codes, role assignments, branch scoping, and account security passwords</p>
        </div>

        <div className="flex items-center space-x-2">
          <button
            onClick={() => {
              setInvitationMode(false);
              setShowCreateForm((open) => !open);
            }}
            className="flex items-center space-x-1 px-4 py-2 text-xs font-bold rounded-lg border bg-background hover:bg-muted transition-colors"
          >
            <Plus className="h-4 w-4" />
            <span>Provision User</span>
          </button>
          <button
            onClick={() => {
              setInvitationMode(true);
              if (newRole === 'ADMIN') setNewRole('AGENT');
              setShowCreateForm(true);
            }}
            className="flex items-center space-x-1 px-4 py-2 text-xs font-bold rounded-lg bg-primary text-primary-foreground shadow hover:bg-primary/90 transition-colors"
          >
            <span>Invite User</span>
          </button>
        </div>
      </div>

      {/* Success Credentials Banner */}
      {createdCredentials && (
        <div className="p-4 border border-emerald-500/30 bg-emerald-500/10 rounded-xl mb-4 text-xs space-y-2">
          <div className="flex justify-between items-center">
            <div className="flex items-center space-x-2 font-bold text-emerald-600">
              <CheckCircle2 className="h-4 w-4" />
              <span>User Account Created Successfully!</span>
            </div>
            <button
              onClick={() => setCreatedCredentials(null)}
              className="text-muted-foreground hover:text-foreground font-bold"
            >
              ✕
            </button>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 bg-background p-3 rounded-lg border font-mono">
            <div>
              <span className="text-muted-foreground block text-[10px] uppercase font-sans">Login Email:</span>
              <strong className="text-primary">{createdCredentials.email}</strong>
            </div>
            <div>
              <span className="text-muted-foreground block text-[10px] uppercase font-sans">Initial Password:</span>
              <strong className="text-emerald-500">{createdCredentials.password}</strong>
            </div>
          </div>
          <div className="flex justify-end">
            <button
              onClick={handleCopyCredentials}
              className="flex items-center space-x-1 px-3 py-1.5 text-[11px] font-bold rounded bg-emerald-600 text-white hover:bg-emerald-700 shadow transition-colors"
            >
              <Copy className="h-3.5 w-3.5" />
              <span>Copy Login Credentials</span>
            </button>
          </div>
        </div>
      )}

      {/* Inline User Creation Form */}
      {showCreateForm && (
        <div className="p-5 border rounded-xl bg-card shadow-sm text-xs mb-4">
          <h2 className="font-bold mb-3 flex items-center gap-2"><Users className="h-4 w-4" /> {invitationMode ? 'Invite User — 72-hour activation link' : 'Provision New User Account'}</h2>
          <form onSubmit={handleCreateUser} className="space-y-3">
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="font-bold text-muted-foreground block mb-1">First Name *</label>
                <input
                  type="text"
                  required
                  value={newFirstName}
                  onChange={(e) => setNewFirstName(e.target.value)}
                  className="w-full p-2.5 rounded-lg border bg-background text-foreground text-xs focus:ring-1 focus:ring-primary"
                />
              </div>
              <div>
                <label className="font-bold text-muted-foreground block mb-1">Last Name *</label>
                <input
                  type="text"
                  required
                  value={newLastName}
                  onChange={(e) => setNewLastName(e.target.value)}
                  className="w-full p-2.5 rounded-lg border bg-background text-foreground text-xs focus:ring-1 focus:ring-primary"
                />
              </div>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="font-bold text-muted-foreground block mb-1">Work Email Address *</label>
                <input
                  type="email"
                  required
                  value={newEmail}
                  onChange={(e) => setNewEmail(e.target.value)}
                  className="w-full p-2.5 rounded-lg border bg-background text-foreground text-xs focus:ring-1 focus:ring-primary"
                />
                {!invitationMode && (
                  <>
                    <label className="font-bold text-muted-foreground block mb-1 mt-3">
                      Mobile Phone <span className="font-normal text-[10px] text-muted-foreground/80">(click-to-call rings this number)</span>
                    </label>
                    <input
                      type="tel"
                      inputMode="tel"
                      maxLength={20}
                      placeholder="e.g. 9876543210"
                      value={newPhone}
                      onChange={(e) => setNewPhone(e.target.value)}
                      className="w-full p-2.5 rounded-lg border bg-background text-foreground text-xs focus:ring-1 focus:ring-primary"
                    />
                  </>
                )}
              </div>
              <div>
                <label className="font-bold text-muted-foreground block mb-1">
                  Mobile Number <span className="font-normal text-[10px] text-muted-foreground/80">(Optional, 10 digits)</span>
                </label>
                <input
                  type="tel"
                  inputMode="numeric"
                  maxLength={10}
                  value={newPhone}
                  onChange={(e) => setNewPhone(sanitizeTenDigitPhone(e.target.value))}
                  placeholder="10-digit mobile number"
                  className="w-full p-2.5 rounded-lg border bg-background text-foreground text-xs font-mono focus:ring-1 focus:ring-primary"
                />
              </div>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="font-bold text-muted-foreground block mb-1">Assigned Role *</label>
                <select
                  value={newRole}
                  onChange={(e) => setNewRole(e.target.value)}
                  className="w-full p-2.5 rounded-lg border bg-background text-foreground text-xs focus:ring-1 focus:ring-primary"
                >
                  {roles.length > 0 ? (
                    roles.filter((r: any) => !invitationMode || ['AGENT', 'BACK_OFFICE'].includes(String(r.code || r.type || r.roleName).toUpperCase())).map((r: any) => (
                      <option key={r.code || r.roleId || r.id} value={r.code || r.type || r.roleName}>
                        {r.name || r.roleName || r.displayName || r.code}
                      </option>
                    ))
                  ) : (
                    <>
                      <option value="AGENT">Insurance Agent</option>
                      <option value="BACK_OFFICE">Back Office Operations</option>
                      <option value="ADMIN">Administrator</option>
                    </>
                  )}
                </select>
              </div>
              <div>
                <label className="font-bold text-muted-foreground block mb-1">Branch Location</label>
                <select
                  value={newBranchId}
                  onChange={(e) => setNewBranchId(e.target.value)}
                  className="w-full p-2.5 rounded-lg border bg-background text-foreground text-xs focus:ring-1 focus:ring-primary"
                >
                  <option value="">-- Select Regional Branch --</option>
                  {branches.map((b: any) => (
                    <option key={b.id} value={b.id}>
                      {b.name} ({b.code})
                    </option>
                  ))}
                </select>
              </div>
            </div>
            {!invitationMode && (
              <div>
                <label className="font-bold text-muted-foreground block mb-1">
                  Initial Password <span className="font-normal text-[10px] text-muted-foreground/80">(Min. 6 chars, or leave blank to auto-generate)</span>
                </label>
                <input
                  type="text"
                  minLength={6}
                  value={newPassword}
                  onChange={(e) => setNewPassword(e.target.value)}
                  placeholder="Leave blank to auto-generate"
                  className="w-full p-2.5 rounded-lg border bg-background text-foreground text-xs font-mono focus:ring-1 focus:ring-primary"
                />
              </div>
            )}
            {newRole === 'AGENT' && (
              <div className="rounded-lg border bg-muted/20 p-3 flex items-start gap-3">
                <input
                  id="new-agent-collect-contacts"
                  type="checkbox"
                  checked={newCollectContacts}
                  onChange={(e) => setNewCollectContacts(e.target.checked)}
                  className="mt-0.5 h-4 w-4 rounded border-input text-primary focus:ring-primary"
                />
                <div>
                  <label htmlFor="new-agent-collect-contacts" className="font-bold text-foreground cursor-pointer">
                    Collect customer contact details for this agent
                  </label>
                  <p className="text-[11px] text-muted-foreground mt-1">
                    When enabled, customer name and mobile number become required fields in this agent's quotation and contact workflows. The API enforces this rule server-side — it cannot be bypassed by manipulating the request.
                  </p>
                </div>
              </div>
            )}
            <div className="pt-3 flex justify-end">
              <button
                type="submit"
                disabled={isSubmitting}
                className="px-4 py-2 rounded-lg bg-primary text-primary-foreground font-bold hover:bg-primary/90 shadow flex items-center space-x-1"
              >
                {isSubmitting && <Loader2 className="h-3.5 w-3.5 animate-spin mr-1" />}
                <span>{isSubmitting ? (invitationMode ? 'Sending invitation...' : 'Provisioning...') : (invitationMode ? 'Send 72-hour invitation' : 'Provision User')}</span>
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Filter Views & Search */}
      <div className="flex flex-col sm:flex-row justify-between items-stretch sm:items-center gap-3 bg-card p-3 rounded-xl border mb-4">
        <div className="flex border-b sm:border-b-0 text-xs overflow-x-auto p-1 space-x-1">
          {[
            { id: 'ALL', label: 'All Users' },
            { id: 'ACTIVE', label: 'Active' },
            { id: 'LOCKED', label: 'Locked' },
            { id: 'DISABLED', label: 'Disabled' },
          ].map((view) => (
            <button
              key={view.id}
              onClick={() => {
                setStatusFilter(view.id);
                setPage(1);
              }}
              className={`px-3 py-1.5 rounded-md font-semibold transition-colors ${
                statusFilter === view.id
                  ? 'bg-primary text-primary-foreground shadow'
                  : 'text-muted-foreground hover:bg-accent hover:text-foreground'
              }`}
            >
              {view.label}
            </button>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => {
              setViewAll((prev) => !prev);
              setPage(1);
            }}
            className={`px-3 py-1.5 rounded-lg border text-xs font-semibold transition-colors ${
              viewAll
                ? 'bg-primary text-primary-foreground border-primary shadow-xs'
                : 'bg-background text-foreground hover:bg-accent'
            }`}
          >
            {viewAll ? `Showing All (${totalUsersCount})` : `View All Users (${totalUsersCount})`}
          </button>

          <div className="relative w-full sm:w-64">
            <Search className="absolute left-3 top-2.5 h-3.5 w-3.5 text-muted-foreground" />
            <input
              type="text"
              placeholder="Search by name, email, mobile, code..."
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              className="w-full pl-8 pr-3 py-1.5 rounded-lg border bg-background text-xs focus:outline-none focus:ring-1 focus:ring-primary"
            />
          </div>
        </div>
      </div>

      {/* User Table Grid */}
      <div className={`border rounded-xl overflow-hidden bg-card text-xs ${isFetching ? 'opacity-60 pointer-events-none transition-opacity' : 'transition-opacity'}`}>
        <table className="w-full text-left border-collapse">
          <thead>
            <tr className="bg-muted/40 text-[10px] text-muted-foreground font-bold border-b uppercase">
              <th className="p-3">Emp Code</th>
              <th className="p-3">Full Name</th>
              <th className="p-3">Email Address</th>
              <th className="p-3">Mobile</th>
              <th className="p-3">Assigned Role</th>
              <th className="p-3">Branch & Team</th>
              <th className="p-3">Status</th>
              <th className="p-3">Last Active</th>
              <th className="p-3 text-right">Actions</th>
            </tr>
          </thead>
          <tbody className="divide-y">
            {userRows.map((u: any) => (
              <tr key={u.id} className="hover:bg-accent/40">
                <td className="p-3 font-mono font-bold text-primary">
                  <Link href={`/admin/users/${u.id}`} className="hover:underline text-primary flex items-center gap-1">
                    {u.employeeCode || 'N/A'}
                  </Link>
                </td>
                <td className="p-3 font-semibold">
                  <Link href={`/admin/users/${u.id}`} className="hover:underline hover:text-primary">
                    {u.firstName} {u.lastName}
                  </Link>
                </td>
                <td className="p-3 text-muted-foreground font-mono">{u.email}</td>
                <td className="p-3 text-muted-foreground font-mono">{u.phone || '—'}</td>
                <td className="p-3 font-bold">
                  <span className="px-2 py-0.5 rounded bg-primary/10 text-primary border border-primary/20 text-[10px]">
                    {typeof u.role === 'object' ? (u.role?.name || u.role?.code || u.role?.id || 'USER') : String(u.role || 'USER')}
                  </span>
                  {(String(typeof u.role === 'object' ? u.role?.name : u.role) === 'AGENT' || u.agentProfile) && (
                    <button
                      type="button"
                      onClick={() => handleToggleCollectContacts(u)}
                      disabled={isUpdating}
                      title="Click to toggle required customer contact collection for this agent"
                      className={`block mt-1 text-[9px] font-mono px-1.5 py-0.5 rounded border transition-colors cursor-pointer ${
                        u.collectContacts
                          ? 'bg-emerald-500/10 text-emerald-700 border-emerald-300 hover:bg-emerald-500/20'
                          : 'bg-muted text-muted-foreground border-border hover:bg-muted/80'
                      }`}
                    >
                      Contacts: {u.collectContacts ? 'REQUIRED' : 'OPTIONAL'}
                    </button>
                  )}
                </td>
                <td className="p-3">
                  <div className="font-semibold">
                    {typeof u.branchName === 'object' ? (u.branchName?.name || u.branchName?.code || '-') : (u.branchName || (typeof u.branch === 'object' ? (u.branch?.name || u.branch?.code) : u.branch) || 'Unassigned')}
                  </div>
                  <div className="text-[10px] text-muted-foreground">
                    {typeof u.teamName === 'object' ? (u.teamName?.name || u.teamName?.code || '-') : (u.teamName || (typeof u.team === 'object' ? (u.team?.name || u.team?.code) : u.team) || '-')}
                  </div>
                </td>
                <td className="p-3"><StatusBadge status={u.status} /></td>
                <td className="p-3 text-muted-foreground font-mono text-[11px]">{u.lastLoginAt || 'Never'}</td>
                <td className="p-3 text-right">
                  <div className="flex items-center justify-end space-x-1">
                    {/* Call this team member: your phone rings first (needs both phone numbers) */}
                    {(u as { phone?: string | null }).phone ? (
                      <ClickToCallButton target="user" id={u.id} compact />
                    ) : (
                      <span
                        className="px-2 py-1 text-[10px] text-muted-foreground"
                        title="Add a mobile number on this user's page (eye icon) to call them"
                      >
                        No phone
                      </span>
                    )}
                    <Link
                      href={`/admin/users/${u.id}`}
                      className="p-1.5 rounded border bg-background hover:bg-accent text-foreground"
                      title="View User 360 Workspace"
                    >
                      <Eye className="h-3.5 w-3.5 text-primary" />
                    </Link>
                    <button
                      onClick={() => handleToggleLock(u)}
                      disabled={isUpdating}
                      className={`p-1.5 rounded border ${
                        u.status === 'LOCKED'
                          ? 'bg-emerald-500/10 text-emerald-600 hover:bg-emerald-500/20'
                          : 'bg-amber-500/10 text-amber-600 hover:bg-amber-500/20'
                      } ${isUpdating ? 'opacity-50 cursor-not-allowed' : ''}`}
                      title={u.status === 'LOCKED' ? 'Unlock Account' : 'Lock Account'}
                    >
                      {u.status === 'LOCKED' ? <Unlock className="h-3.5 w-3.5" /> : <Lock className="h-3.5 w-3.5" />}
                    </button>
                    <button
                      type="button"
                      onClick={() => handleOpenEditPhoneModal(u)}
                      className="p-1.5 rounded border bg-background hover:bg-accent text-foreground"
                      title="Edit Mobile Number"
                    >
                      <Phone className="h-3.5 w-3.5 text-primary" />
                    </button>
                    <button
                      onClick={() => handleOpenResetModal(u)}
                      className="p-1.5 rounded border bg-background hover:bg-accent text-foreground"
                      title="Set / Reset Password"
                    >
                      <Key className="h-3.5 w-3.5 text-amber-500" />
                    </button>
                  </div>
                </td>
              </tr>
            ))}
            {userRows.length === 0 && (
              <tr>
                <td colSpan={9} className="p-4 text-center text-muted-foreground">No users found.</td>
              </tr>
            )}
          </tbody>
        </table>

        {/* Pagination & View All Footer */}
        {totalUsersCount > 0 && (
          <div className="flex flex-col sm:flex-row items-center justify-between gap-3 px-4 py-3 border-t bg-muted/20 text-xs">
            <div className="text-muted-foreground">
              Showing{' '}
              <span className="font-semibold text-foreground">
                {viewAll ? 1 : (page - 1) * pageSize + 1}–{viewAll ? userRows.length : Math.min(page * pageSize, totalUsersCount)}
              </span>{' '}
              of <span className="font-semibold text-foreground">{totalUsersCount}</span> users
            </div>

            <div className="flex items-center gap-2">
              {!viewAll && (
                <>
                  <label className="text-muted-foreground flex items-center gap-1.5">
                    <span>Per page:</span>
                    <select
                      value={pageSize}
                      onChange={(e) => {
                        setPageSize(Number(e.target.value));
                        setPage(1);
                      }}
                      className="px-2 py-1 rounded border bg-background text-xs font-medium"
                    >
                      <option value={25}>25</option>
                      <option value={50}>50</option>
                      <option value={100}>100</option>
                    </select>
                  </label>
                  <button
                    type="button"
                    onClick={() => setPage((p) => Math.max(1, p - 1))}
                    disabled={page <= 1 || isFetching}
                    className="px-2.5 py-1 rounded border bg-background hover:bg-accent disabled:opacity-40 inline-flex items-center gap-1 font-medium"
                  >
                    <ChevronLeft className="h-3.5 w-3.5" />
                    <span>Prev</span>
                  </button>
                  <span className="px-2 font-medium text-muted-foreground">
                    Page {page} of {computedTotalPages}
                  </span>
                  <button
                    type="button"
                    onClick={() => setPage((p) => Math.min(computedTotalPages, p + 1))}
                    disabled={page >= computedTotalPages || isFetching}
                    className="px-2.5 py-1 rounded border bg-background hover:bg-accent disabled:opacity-40 inline-flex items-center gap-1 font-medium"
                  >
                    <span>Next</span>
                    <ChevronRight className="h-3.5 w-3.5" />
                  </button>
                </>
              )}
            </div>
          </div>
        )}
      </div>

      {/* Admin Reset Password Modal */}
      {resetModalUser && (
        <div className="fixed inset-0 bg-background/80 backdrop-blur-sm z-50 flex items-center justify-center p-4">
          <div className="bg-card border rounded-xl shadow-xl max-w-md w-full p-6 space-y-4 text-xs">
            <h3 className="text-sm font-bold flex items-center gap-2">
              <Key className="h-4 w-4 text-amber-500" /> Reset User Password
            </h3>
            <p className="text-muted-foreground">
              Set a new password for user <strong>{resetModalUser.firstName} {resetModalUser.lastName}</strong> ({resetModalUser.email}).
            </p>
            <form onSubmit={handleConfirmResetPassword} className="space-y-3">
              <div>
                <label className="font-bold text-muted-foreground block mb-1">New Password *</label>
                <input
                  type="text"
                  required
                  value={customResetPassword}
                  onChange={(e) => setCustomResetPassword(e.target.value)}
                  className="w-full p-2.5 rounded-lg border bg-background text-foreground text-xs font-mono focus:ring-1 focus:ring-primary"
                />
              </div>
              <div className="flex justify-end space-x-2 pt-2">
                <button
                  type="button"
                  onClick={() => setResetModalUser(null)}
                  className="px-3 py-1.5 rounded-lg border hover:bg-accent text-muted-foreground"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={isResetting}
                  className="px-4 py-1.5 rounded-lg bg-primary text-primary-foreground font-bold hover:bg-primary/90 shadow flex items-center space-x-1"
                >
                  {isResetting && <Loader2 className="h-3.5 w-3.5 animate-spin mr-1" />}
                  <span>{isResetting ? 'Saving...' : 'Set New Password'}</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Admin Edit Mobile Number Modal */}
      {editPhoneModalUser && (
        <div className="fixed inset-0 bg-background/80 backdrop-blur-sm z-50 flex items-center justify-center p-4">
          <div className="bg-card border rounded-xl shadow-xl max-w-md w-full p-6 space-y-4 text-xs">
            <h3 className="text-sm font-bold flex items-center gap-2">
              <Phone className="h-4 w-4 text-primary" /> Edit Mobile Number
            </h3>
            <p className="text-muted-foreground">
              Update the 10-digit mobile number for <strong>{editPhoneModalUser.firstName} {editPhoneModalUser.lastName}</strong> ({editPhoneModalUser.email}). Leave blank to clear.
            </p>
            <form onSubmit={handleSaveEditPhone} className="space-y-3">
              <div>
                <label className="font-bold text-muted-foreground block mb-1">
                  Mobile Number <span className="font-normal text-[10px] text-muted-foreground/80">(Optional, 10 digits)</span>
                </label>
                <input
                  type="tel"
                  inputMode="numeric"
                  maxLength={10}
                  value={editPhoneValue}
                  onChange={(e) => setEditPhoneValue(sanitizeTenDigitPhone(e.target.value))}
                  placeholder="Enter 10-digit mobile number"
                  className="w-full p-2.5 rounded-lg border bg-background text-foreground text-xs font-mono focus:ring-1 focus:ring-primary"
                />
              </div>
              <div className="flex justify-end space-x-2 pt-2">
                <button
                  type="button"
                  onClick={() => {
                    setEditPhoneModalUser(null);
                    setEditPhoneValue('');
                  }}
                  className="px-3 py-1.5 rounded-lg border hover:bg-accent text-muted-foreground"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={isSavingPhone}
                  className="px-4 py-1.5 rounded-lg bg-primary text-primary-foreground font-bold hover:bg-primary/90 shadow flex items-center space-x-1"
                >
                  {isSavingPhone && <Loader2 className="h-3.5 w-3.5 animate-spin mr-1" />}
                  <span>{isSavingPhone ? 'Saving...' : 'Save Mobile'}</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </AppShell>
  );
}
