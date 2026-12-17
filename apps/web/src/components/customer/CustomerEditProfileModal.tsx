'use client';

import React, { useEffect, useMemo, useState } from 'react';
import {
  Car,
  CheckCircle2,
  Loader2,
  Lock,
  Send,
  ShieldCheck,
  UserCheck,
  X,
} from 'lucide-react';
import { useMutation } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Customer } from '../../repositories/customer.repository';
import { customerEditRequestsRepository } from '../../repositories/customer-edit-requests.repository';
import { usePincodeLookup } from '../../hooks/usePincodeLookup';
import { useInsurers } from '../../hooks/useInsurers';
import { useAuthStore } from '../../store/auth-store';

type EditTab = 'CUSTOMER' | 'VEHICLE' | 'POLICY';

interface Props {
  isOpen: boolean;
  customer: Customer;
  initialTab?: EditTab;
  initialVehicleId?: string;
  onClose: () => void;
  onSuccess: (mode: 'DIRECT' | 'REQUEST_SUBMITTED') => void;
}

interface CustomerFormState {
  firstName: string;
  lastName: string;
  mobile: string;
  alternatePhone: string;
  email: string;
  panNumber: string;
  aadhaarNumber: string;
  addressLine1: string;
  addressLine2: string;
  pincode: string;
  city: string;
  state: string;
  isVip: boolean;
}

interface VehicleFormState {
  vehicleId: string;
  vehicleCode?: string;
  registrationNumber: string;
  category: string;
  makeModel: string;
  fuelType: string;
  manufactureYearMonth: string;
  engineNumber: string;
  chassisNumber: string;
  rtoLocation: string;
}

interface PolicyFormState {
  policyId: string;
  status?: string;
  policyType?: string;
  policyNumber: string;
  insurerName: string;
  startDate: string;
  endDate: string;
  // Read-only financial display values (never submitted)
  idv: number;
  totalPremium: number;
  odPremium: number;
  tpPremium: number;
  gstAmount: number;
}

const VEHICLE_CATEGORIES = [
  { value: 'PRIVATE_CAR', label: 'Private Car' },
  { value: 'BIKE', label: 'Two Wheeler (Bike)' },
  { value: 'GCV', label: 'Goods Carrying Vehicle (GCV)' },
  { value: 'TRACTOR', label: 'Tractor' },
  { value: 'AUTO', label: 'Three Wheeler / Auto' },
  { value: 'TAXI', label: 'Taxi / Cab' },
  { value: 'BUS_COACH', label: 'Bus / Coach' },
  { value: 'MISC_CLASS_D', label: 'Special Vehicle (Class D)' },
];

const FUEL_TYPES = ['Petrol', 'Diesel', 'CNG', 'Electric', 'Hybrid'];

const toYmd = (val?: string | Date | null): string => {
  if (!val) return '';
  const d = new Date(val);
  if (Number.isNaN(d.getTime())) return '';
  return d.toISOString().split('T')[0];
};

const normStr = (val?: string | null): string => (val || '').trim();

const normPlate = (val?: string | null): string => {
  const cleaned = (val || '').toUpperCase().replace(/[\s\-\.]/g, '');
  if (!cleaned || cleaned === 'NEW' || cleaned === 'UNREGISTERED/NEW') return '';
  return cleaned;
};

const formatCurrency = (val?: number | null): string => {
  if (val === null || val === undefined || Number.isNaN(Number(val))) return '—';
  return `₹${Number(val).toLocaleString('en-IN')}`;
};

const buildInitialCustomerState = (customer: Customer): CustomerFormState => ({
  firstName: customer.firstName || '',
  lastName: customer.lastName || '',
  mobile: (customer.mobile || '').replace(/\D/g, '').slice(-10),
  alternatePhone: (customer.alternatePhone || '').replace(/\D/g, '').slice(-10),
  email: customer.email || '',
  panNumber: customer.panNumber || '',
  aadhaarNumber: customer.aadhaarNumber || '',
  addressLine1: customer.addressLine1 || '',
  addressLine2: customer.addressLine2 || '',
  pincode: customer.pincode || '',
  city: customer.city || '',
  state: customer.state || '',
  isVip: Boolean(customer.isVip),
});

const buildInitialVehiclesState = (vehicles: any[] = []): VehicleFormState[] =>
  vehicles
    .filter(
      (v) =>
        v?.id &&
        !String(v.id).startsWith('pol-veh-') &&
        !String(v.id).startsWith('quote-veh-'),
    )
    .map((v) => ({
      vehicleId: v.id,
      vehicleCode: v.vehicleCode,
      registrationNumber: normPlate(v.registrationNumber),
      category: v.category || 'PRIVATE_CAR',
      makeModel: v.makeModel && v.makeModel !== '—' ? v.makeModel : '',
      fuelType: v.fuelType && v.fuelType !== '—' ? v.fuelType : 'Petrol',
      manufactureYearMonth:
        v.manufactureYearMonth && v.manufactureYearMonth !== '—'
          ? v.manufactureYearMonth
          : '',
      engineNumber: v.engineNumber || '',
      chassisNumber: v.chassisNumber || '',
      rtoLocation: v.rtoLocation || v.rto || '',
    }));

const buildInitialPoliciesState = (policies: any[] = []): PolicyFormState[] =>
  policies
    .filter((p) => p?.id)
    .map((p) => {
      const snap = (p.quotation?.calculationSnapshot as Record<string, any>) || {};
      const snapOutputs = snap.outputs || {};
      const snapSummary = snapOutputs.summary || snap.summary || {};
      const meta = (p.motorMetadata as Record<string, any>) || {};

      return {
        policyId: p.id,
        status: p.status,
        policyType: p.policyType,
        policyNumber: p.actualPolicyNumber || p.policyNumber || '',
        insurerName:
          p.insurerName ||
          p.insurerDetail?.insurerName ||
          p.insurerNameSnapshot ||
          p.quotation?.insurerName ||
          meta.insurerName ||
          '',
        startDate: toYmd(p.startDate || p.effectiveDate),
        endDate: toYmd(p.endDate || p.expiryDate),
        idv: Number(
          p.idv ?? p.quotation?.sumInsured ?? snapOutputs.idv ?? snap.idv ?? 0,
        ),
        totalPremium: Number(
          p.totalPremium ??
            p.actualPremium ??
            p.premiumAmount ??
            p.quotation?.totalPremium ??
            0,
        ),
        odPremium: Number(
          p.odPremium ??
            snapOutputs.od?.net ??
            snapOutputs.odGrossPremium ??
            meta.odPremium ??
            0,
        ),
        tpPremium: Number(
          p.tpPremium ??
            snapOutputs.tp?.net ??
            snapOutputs.tpGrossPremium ??
            meta.tpPremium ??
            0,
        ),
        gstAmount: Number(
          p.gstAmount ??
            p.quotation?.gstAmount ??
            snapSummary.totalGst ??
            snapSummary.gst ??
            0,
        ),
      };
    });

export function CustomerEditProfileModal({
  isOpen,
  customer,
  initialTab = 'CUSTOMER',
  initialVehicleId,
  onClose,
  onSuccess,
}: Props) {
  const authUser = useAuthStore((s) => s.user);
  const roleUpper = String(authUser?.role || '').toUpperCase();
  const isAdmin = ['ADMIN', 'SUPER_ADMIN', 'SYSTEM_ADMINISTRATOR'].includes(
    roleUpper,
  );

  const { insurerOptions } = useInsurers();

  const [activeTab, setActiveTab] = useState<EditTab>(initialTab);
  const [customerBaseline, setCustomerBaseline] = useState<CustomerFormState>(() =>
    buildInitialCustomerState(customer),
  );
  const [customerForm, setCustomerForm] = useState<CustomerFormState>(() =>
    buildInitialCustomerState(customer),
  );

  const [vehiclesBaseline, setVehiclesBaseline] = useState<VehicleFormState[]>(() =>
    buildInitialVehiclesState(customer.vehicles),
  );
  const [vehiclesForm, setVehiclesForm] = useState<VehicleFormState[]>(() =>
    buildInitialVehiclesState(customer.vehicles),
  );
  const [selectedVehicleId, setSelectedVehicleId] = useState<string>('');

  const [policiesBaseline, setPoliciesBaseline] = useState<PolicyFormState[]>(() =>
    buildInitialPoliciesState(customer.policies),
  );
  const [policiesForm, setPoliciesForm] = useState<PolicyFormState[]>(() =>
    buildInitialPoliciesState(customer.policies),
  );
  const [selectedPolicyId, setSelectedPolicyId] = useState<string>('');
  const [reason, setReason] = useState('');

  useEffect(() => {
    if (!isOpen || !customer) return;
    const initCust = buildInitialCustomerState(customer);
    const initVehs = buildInitialVehiclesState(customer.vehicles);
    const initPols = buildInitialPoliciesState(customer.policies);

    setCustomerBaseline(initCust);
    setCustomerForm(initCust);
    setVehiclesBaseline(initVehs);
    setVehiclesForm(initVehs);
    setSelectedVehicleId(
      initialVehicleId && initVehs.some((v) => v.vehicleId === initialVehicleId)
        ? initialVehicleId
        : initVehs[0]?.vehicleId || '',
    );
    setPoliciesBaseline(initPols);
    setPoliciesForm(initPols);
    setSelectedPolicyId(initPols[0]?.policyId || '');
    setActiveTab(initialTab);
    setReason('');
  }, [isOpen, customer, initialTab, initialVehicleId]);

  const {
    isLoading: isPincodeLoading,
    infoMessage: pincodeInfoMessage,
    isKarnataka: isPincodeKarnataka,
    lookupPincode,
  } = usePincodeLookup({
    onAutoPopulate: ({ city, state }) => {
      setCustomerForm((prev) => ({ ...prev, city, state }));
    },
  });

  const computedDiff = useMemo(() => {
    const customerPatch: Record<string, any> = {};
    let customerChangedCount = 0;

    (
      [
        'firstName',
        'lastName',
        'mobile',
        'alternatePhone',
        'email',
        'panNumber',
        'aadhaarNumber',
        'addressLine1',
        'addressLine2',
        'pincode',
        'city',
        'state',
      ] as const
    ).forEach((key) => {
      const nextVal = normStr(customerForm[key]);
      const prevVal = normStr(customerBaseline[key]);
      if (nextVal !== prevVal) {
        if (key === 'alternatePhone') {
          customerPatch[key] = nextVal;
        } else if (nextVal !== '') {
          customerPatch[key] = nextVal;
        } else {
          // Preserve clearing optional text only if previously non-empty on supported fields
          customerPatch[key] = nextVal;
        }
        customerChangedCount += 1;
      }
    });

    if (customerForm.isVip !== customerBaseline.isVip) {
      customerPatch.isVip = customerForm.isVip;
      customerChangedCount += 1;
    }

    const vehiclePatches: Array<Record<string, any>> = [];
    let vehicleChangedCount = 0;
    for (const v of vehiclesForm) {
      const base = vehiclesBaseline.find((b) => b.vehicleId === v.vehicleId);
      if (!base) continue;
      const patch: Record<string, any> = { vehicleId: v.vehicleId };
      let hasVehChange = false;

      if (normPlate(v.registrationNumber) !== normPlate(base.registrationNumber)) {
        patch.registrationNumber = normPlate(v.registrationNumber) || null;
        hasVehChange = true;
        vehicleChangedCount += 1;
      }
      (
        [
          'category',
          'makeModel',
          'fuelType',
          'manufactureYearMonth',
          'engineNumber',
          'chassisNumber',
          'rtoLocation',
        ] as const
      ).forEach((key) => {
        if (normStr(v[key]) !== normStr(base[key])) {
          patch[key] = normStr(v[key]) || null;
          hasVehChange = true;
          vehicleChangedCount += 1;
        }
      });

      if (hasVehChange) {
        vehiclePatches.push(patch);
      }
    }

    const policyPatches: Array<Record<string, any>> = [];
    let policyChangedCount = 0;
    for (const p of policiesForm) {
      const base = policiesBaseline.find((b) => b.policyId === p.policyId);
      if (!base) continue;
      const patch: Record<string, any> = { policyId: p.policyId };
      let hasPolChange = false;

      if (normStr(p.policyNumber) !== normStr(base.policyNumber)) {
        patch.policyNumber = normStr(p.policyNumber);
        hasPolChange = true;
        policyChangedCount += 1;
      }
      if (normStr(p.insurerName) !== normStr(base.insurerName)) {
        patch.insurerName = normStr(p.insurerName);
        hasPolChange = true;
        policyChangedCount += 1;
      }
      (['startDate', 'endDate'] as const).forEach((key) => {
        if (normStr(p[key]) !== normStr(base[key]) && normStr(p[key])) {
          patch[key] = normStr(p[key]);
          hasPolChange = true;
          policyChangedCount += 1;
        }
      });

      if (hasPolChange) {
        policyPatches.push(patch);
      }
    }

    return {
      customerPatch: Object.keys(customerPatch).length > 0 ? customerPatch : undefined,
      vehiclePatches,
      policyPatches,
      customerChangedCount,
      vehicleChangedCount,
      policyChangedCount,
      totalChanges: customerChangedCount + vehicleChangedCount + policyChangedCount,
    };
  }, [
    customerBaseline,
    customerForm,
    vehiclesBaseline,
    vehiclesForm,
    policiesBaseline,
    policiesForm,
  ]);

  const submitMutation = useMutation({
    mutationFn: async () => {
      // Normalize customer fields safely before sending
      const cleanCustomer = computedDiff.customerPatch
        ? { ...computedDiff.customerPatch }
        : undefined;
      if (cleanCustomer) {
        if (typeof cleanCustomer.email === 'string' && !cleanCustomer.email.trim()) {
          delete cleanCustomer.email;
        }
        if (typeof cleanCustomer.panNumber === 'string' && !cleanCustomer.panNumber.trim()) {
          delete cleanCustomer.panNumber;
        }
        if (
          typeof cleanCustomer.aadhaarNumber === 'string' &&
          !cleanCustomer.aadhaarNumber.trim()
        ) {
          delete cleanCustomer.aadhaarNumber;
        }
        if (typeof cleanCustomer.mobile === 'string') {
          cleanCustomer.mobile = cleanCustomer.mobile.replace(/\D/g, '').slice(-10);
        }
        if (typeof cleanCustomer.alternatePhone === 'string') {
          const cleanedAlt = cleanCustomer.alternatePhone.replace(/\D/g, '');
          cleanCustomer.alternatePhone = cleanedAlt ? cleanedAlt.slice(-10) : '';
        }
      }

      const payload = {
        ...(cleanCustomer ? { customer: cleanCustomer } : {}),
        ...(computedDiff.vehiclePatches.length > 0
          ? { vehicles: computedDiff.vehiclePatches }
          : {}),
        ...(computedDiff.policyPatches.length > 0
          ? { policies: computedDiff.policyPatches }
          : {}),
        ...(!isAdmin && reason.trim() ? { reason: reason.trim() } : {}),
      };

      if (isAdmin) {
        await customerEditRequestsRepository.applyDirectAdminEdit(
          customer.id,
          payload,
        );
        return 'DIRECT' as const;
      }

      await customerEditRequestsRepository.submitEditRequest(customer.id, payload);
      return 'REQUEST_SUBMITTED' as const;
    },
    onSuccess: (mode) => {
      if (mode === 'DIRECT') {
        toast.success('Customer, vehicle, and policy details updated successfully!');
      } else {
        toast.success(
          'Edit request submitted to Admin for approval. Original records remain unchanged until approved.',
        );
      }
      onSuccess(mode);
      onClose();
    },
    onError: (err: any) => {
      const msg = err?.response?.data?.message || err?.message || 'Failed to save changes';
      toast.error(Array.isArray(msg) ? msg.join(', ') : msg);
    },
  });

  if (!isOpen) return null;

  const selectedVehicle = vehiclesForm.find((v) => v.vehicleId === selectedVehicleId);
  const selectedPolicy = policiesForm.find((p) => p.policyId === selectedPolicyId);

  const policyDateError = (() => {
    for (const p of policiesForm) {
      if (p.startDate && p.endDate && p.endDate < p.startDate) {
        return `Policy ${p.policyNumber || ''}: End date cannot be earlier than start date.`;
      }
    }
    return null;
  })();

  const altPhoneInvalid = Boolean(
    customerForm.alternatePhone &&
      customerForm.alternatePhone.replace(/\D/g, '').length !== 10,
  );
  const mobileInvalid = customerForm.mobile.replace(/\D/g, '').length !== 10;

  const canSubmit =
    !submitMutation.isPending &&
    computedDiff.totalChanges > 0 &&
    Boolean(customerForm.firstName.trim()) &&
    !mobileInvalid &&
    !altPhoneInvalid &&
    !policyDateError;

  const updateSelectedVehicle = (patch: Partial<VehicleFormState>) => {
    setVehiclesForm((prev) =>
      prev.map((v) => (v.vehicleId === selectedVehicleId ? { ...v, ...patch } : v)),
    );
  };

  const updateSelectedPolicy = (patch: Partial<PolicyFormState>) => {
    setPoliciesForm((prev) =>
      prev.map((p) => (p.policyId === selectedPolicyId ? { ...p, ...patch } : p)),
    );
  };

  const mergedInsurerOptions = selectedPolicy?.insurerName
    ? Array.from(new Set([selectedPolicy.insurerName, ...insurerOptions])).filter(Boolean)
    : insurerOptions;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-xs p-4">
      <div className="w-full max-w-2xl rounded-2xl border bg-card shadow-xl flex flex-col max-h-[90vh] overflow-hidden animate-in fade-in zoom-in-95">
        {/* Header */}
        <div className="flex items-center justify-between px-6 py-4 border-b border-border bg-muted/20">
          <div>
            <h3 className="text-lg font-bold">Edit Customer Profile</h3>
            <p className="text-xs text-muted-foreground">
              {isAdmin
                ? `Update records for ${customer.customerCode}`
                : `Propose changes for ${customer.customerCode} — requires Admin approval`}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg hover:bg-muted text-muted-foreground"
            aria-label="Close modal"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* 3-Section Tabs */}
        <div className="flex items-center gap-1 px-6 pt-3 border-b border-border bg-muted/10">
          <button
            type="button"
            onClick={() => setActiveTab('CUSTOMER')}
            className={`flex items-center gap-1.5 px-3.5 py-2 text-xs font-bold border-b-2 transition ${
              activeTab === 'CUSTOMER'
                ? 'border-primary text-primary'
                : 'border-transparent text-muted-foreground hover:text-foreground'
            }`}
          >
            <UserCheck className="h-3.5 w-3.5" />
            <span>Customer Details</span>
            {computedDiff.customerChangedCount > 0 && (
              <span className="px-1.5 py-0.2 rounded-full text-[10px] bg-primary/15 text-primary">
                {computedDiff.customerChangedCount}
              </span>
            )}
          </button>

          <button
            type="button"
            onClick={() => setActiveTab('VEHICLE')}
            className={`flex items-center gap-1.5 px-3.5 py-2 text-xs font-bold border-b-2 transition ${
              activeTab === 'VEHICLE'
                ? 'border-primary text-primary'
                : 'border-transparent text-muted-foreground hover:text-foreground'
            }`}
          >
            <Car className="h-3.5 w-3.5" />
            <span>Vehicle Details ({vehiclesForm.length})</span>
            {computedDiff.vehicleChangedCount > 0 && (
              <span className="px-1.5 py-0.2 rounded-full text-[10px] bg-amber-500/15 text-amber-700">
                {computedDiff.vehicleChangedCount}
              </span>
            )}
          </button>

          <button
            type="button"
            onClick={() => setActiveTab('POLICY')}
            className={`flex items-center gap-1.5 px-3.5 py-2 text-xs font-bold border-b-2 transition ${
              activeTab === 'POLICY'
                ? 'border-primary text-primary'
                : 'border-transparent text-muted-foreground hover:text-foreground'
            }`}
          >
            <ShieldCheck className="h-3.5 w-3.5" />
            <span>Policy Details ({policiesForm.length})</span>
            {computedDiff.policyChangedCount > 0 && (
              <span className="px-1.5 py-0.2 rounded-full text-[10px] bg-emerald-500/15 text-emerald-700">
                {computedDiff.policyChangedCount}
              </span>
            )}
          </button>
        </div>

        {/* Scrollable Section Body */}
        <div className="flex-1 overflow-y-auto p-6 space-y-4">
          {/* SECTION 1: CUSTOMER DETAILS */}
          {activeTab === 'CUSTOMER' && (
            <div className="grid grid-cols-2 gap-3 text-xs">
              <div>
                <label className="font-semibold block mb-1">First Name *</label>
                <input
                  type="text"
                  value={customerForm.firstName}
                  onChange={(e) =>
                    setCustomerForm({ ...customerForm, firstName: e.target.value })
                  }
                  className="w-full px-3 py-2 rounded-lg border bg-background"
                />
              </div>
              <div>
                <label className="font-semibold block mb-1">Last Name</label>
                <input
                  type="text"
                  value={customerForm.lastName}
                  onChange={(e) =>
                    setCustomerForm({ ...customerForm, lastName: e.target.value })
                  }
                  className="w-full px-3 py-2 rounded-lg border bg-background"
                />
              </div>

              <div>
                <label className="font-semibold block mb-1">Mobile (10 digits) *</label>
                <input
                  type="text"
                  value={customerForm.mobile}
                  onChange={(e) =>
                    setCustomerForm({
                      ...customerForm,
                      mobile: e.target.value.replace(/\D/g, '').slice(0, 10),
                    })
                  }
                  className="w-full px-3 py-2 rounded-lg border bg-background font-mono"
                />
              </div>
              <div>
                <label className="font-semibold block mb-1">
                  Alternative Mobile (Optional)
                </label>
                <input
                  type="text"
                  maxLength={10}
                  placeholder="10-digit alternative number"
                  value={customerForm.alternatePhone}
                  onChange={(e) =>
                    setCustomerForm({
                      ...customerForm,
                      alternatePhone: e.target.value.replace(/\D/g, '').slice(0, 10),
                    })
                  }
                  className={`w-full px-3 py-2 rounded-lg border bg-background font-mono ${
                    altPhoneInvalid ? 'border-red-400' : ''
                  }`}
                />
                {altPhoneInvalid && (
                  <p className="text-[10px] text-red-500 mt-0.5">
                    Alternative mobile must be 10 digits
                  </p>
                )}
              </div>

              <div className="col-span-2">
                <label className="font-semibold block mb-1">Email</label>
                <input
                  type="email"
                  value={customerForm.email}
                  onChange={(e) =>
                    setCustomerForm({ ...customerForm, email: e.target.value })
                  }
                  className="w-full px-3 py-2 rounded-lg border bg-background"
                />
              </div>

              <div>
                <label className="font-semibold block mb-1">PAN Number</label>
                <input
                  type="text"
                  value={customerForm.panNumber}
                  onChange={(e) =>
                    setCustomerForm({
                      ...customerForm,
                      panNumber: e.target.value.toUpperCase(),
                    })
                  }
                  className="w-full px-3 py-2 rounded-lg border bg-background font-mono uppercase"
                />
              </div>
              <div>
                <label className="font-semibold block mb-1">Aadhaar Number</label>
                <input
                  type="text"
                  value={customerForm.aadhaarNumber}
                  onChange={(e) =>
                    setCustomerForm({
                      ...customerForm,
                      aadhaarNumber: e.target.value.replace(/\D/g, '').slice(0, 12),
                    })
                  }
                  className="w-full px-3 py-2 rounded-lg border bg-background font-mono"
                />
              </div>

              <div className="col-span-2">
                <label className="font-semibold block mb-1">Address Line</label>
                <input
                  type="text"
                  value={customerForm.addressLine1}
                  onChange={(e) =>
                    setCustomerForm({ ...customerForm, addressLine1: e.target.value })
                  }
                  className="w-full px-3 py-2 rounded-lg border bg-background"
                />
              </div>

              <div className="col-span-2">
                <label className="font-semibold block mb-1">
                  Address Line 2 (Optional)
                </label>
                <input
                  type="text"
                  value={customerForm.addressLine2}
                  onChange={(e) =>
                    setCustomerForm({ ...customerForm, addressLine2: e.target.value })
                  }
                  className="w-full px-3 py-2 rounded-lg border bg-background"
                />
              </div>

              <div>
                <label className="font-semibold block mb-1">PIN Code (6 digits)</label>
                <div className="relative">
                  <input
                    type="text"
                    maxLength={6}
                    value={customerForm.pincode}
                    onChange={(e) => {
                      const val = e.target.value.replace(/\D/g, '').slice(0, 6);
                      setCustomerForm({ ...customerForm, pincode: val });
                      lookupPincode(val);
                    }}
                    placeholder="560001"
                    className="w-full px-3 py-2 rounded-lg border bg-background font-mono"
                  />
                  {isPincodeLoading && (
                    <div className="absolute right-2.5 top-2.5">
                      <Loader2 className="w-3.5 h-3.5 animate-spin text-primary" />
                    </div>
                  )}
                </div>
              </div>

              <div>
                <label className="font-semibold block mb-1">City</label>
                <input
                  type="text"
                  value={customerForm.city}
                  onChange={(e) =>
                    setCustomerForm({ ...customerForm, city: e.target.value })
                  }
                  className="w-full px-3 py-2 rounded-lg border bg-background"
                />
              </div>

              <div className="col-span-2">
                <label className="font-semibold block mb-1">State</label>
                <input
                  type="text"
                  value={customerForm.state}
                  onChange={(e) =>
                    setCustomerForm({ ...customerForm, state: e.target.value })
                  }
                  className="w-full px-3 py-2 rounded-lg border bg-background"
                />
              </div>

              {pincodeInfoMessage && (
                <div className="col-span-2">
                  <p className="text-[10px] text-amber-600 dark:text-amber-400 leading-tight">
                    {pincodeInfoMessage}
                  </p>
                </div>
              )}
              {isPincodeKarnataka && (
                <div className="col-span-2">
                  <p className="text-[10px] text-emerald-600 dark:text-emerald-400 leading-tight font-medium">
                    ✓ Karnataka PIN code detected. City & State auto-populated.
                  </p>
                </div>
              )}

              <div className="col-span-2 flex items-center gap-2 pt-2">
                <input
                  type="checkbox"
                  id="vip-check"
                  checked={customerForm.isVip}
                  onChange={(e) =>
                    setCustomerForm({ ...customerForm, isVip: e.target.checked })
                  }
                  className="rounded border-border"
                />
                <label
                  htmlFor="vip-check"
                  className="font-semibold cursor-pointer select-none"
                >
                  Mark as VIP Customer (Priority Processing)
                </label>
              </div>
            </div>
          )}

          {/* SECTION 2: VEHICLE DETAILS */}
          {activeTab === 'VEHICLE' && (
            <div className="space-y-4 text-xs">
              {vehiclesForm.length === 0 ? (
                <div className="p-8 rounded-xl border bg-muted/20 text-center space-y-1">
                  <Car className="h-7 w-7 mx-auto text-muted-foreground/50" />
                  <p className="font-semibold text-foreground">
                    No Registered Vehicle Records Found
                  </p>
                  <p className="text-muted-foreground">
                    Add a vehicle asset from the Vehicles tab first before requesting vehicle updates.
                  </p>
                </div>
              ) : (
                <>
                  <div className="flex items-center justify-between gap-2">
                    <label className="font-semibold text-foreground">
                      Select Vehicle to Edit
                    </label>
                    <select
                      value={selectedVehicleId}
                      onChange={(e) => setSelectedVehicleId(e.target.value)}
                      className="px-3 py-1.5 rounded-lg border bg-background font-mono font-semibold"
                    >
                      {vehiclesForm.map((v) => (
                        <option key={v.vehicleId} value={v.vehicleId}>
                          {v.registrationNumber || 'NEW VEHICLE'} —{' '}
                          {v.makeModel || v.vehicleCode || v.category}
                        </option>
                      ))}
                    </select>
                  </div>

                  {selectedVehicle && (
                    <div className="grid grid-cols-2 gap-3 p-4 rounded-xl border bg-muted/10">
                      <div>
                        <label className="font-semibold block mb-1">
                          Vehicle Number (Registration)
                        </label>
                        <input
                          type="text"
                          placeholder="e.g. KA22AB1234 (blank if new)"
                          value={selectedVehicle.registrationNumber}
                          onChange={(e) =>
                            updateSelectedVehicle({
                              registrationNumber: e.target.value.toUpperCase(),
                            })
                          }
                          className="w-full px-3 py-2 rounded-lg border bg-background font-mono uppercase font-bold"
                        />
                      </div>
                      <div>
                        <label className="font-semibold block mb-1">
                          Vehicle Category
                        </label>
                        <select
                          value={selectedVehicle.category}
                          onChange={(e) =>
                            updateSelectedVehicle({ category: e.target.value })
                          }
                          className="w-full px-3 py-2 rounded-lg border bg-background font-semibold"
                        >
                          {VEHICLE_CATEGORIES.map((c) => (
                            <option key={c.value} value={c.value}>
                              {c.label}
                            </option>
                          ))}
                        </select>
                      </div>

                      <div className="col-span-2">
                        <label className="font-semibold block mb-1">Make & Model</label>
                        <input
                          type="text"
                          placeholder="e.g. Maruti Suzuki Swift VXI"
                          value={selectedVehicle.makeModel}
                          onChange={(e) =>
                            updateSelectedVehicle({ makeModel: e.target.value })
                          }
                          className="w-full px-3 py-2 rounded-lg border bg-background"
                        />
                      </div>

                      <div>
                        <label className="font-semibold block mb-1">Fuel Type</label>
                        <select
                          value={selectedVehicle.fuelType}
                          onChange={(e) =>
                            updateSelectedVehicle({ fuelType: e.target.value })
                          }
                          className="w-full px-3 py-2 rounded-lg border bg-background"
                        >
                          {FUEL_TYPES.map((ft) => (
                            <option key={ft} value={ft}>
                              {ft}
                            </option>
                          ))}
                        </select>
                      </div>
                      <div>
                        <label className="font-semibold block mb-1">
                          Mfg Year / Month
                        </label>
                        <input
                          type="text"
                          placeholder="MM/YYYY"
                          value={selectedVehicle.manufactureYearMonth}
                          onChange={(e) =>
                            updateSelectedVehicle({
                              manufactureYearMonth: e.target.value,
                            })
                          }
                          className="w-full px-3 py-2 rounded-lg border bg-background"
                        />
                      </div>

                      <div>
                        <label className="font-semibold block mb-1">
                          Engine Number
                        </label>
                        <input
                          type="text"
                          value={selectedVehicle.engineNumber}
                          onChange={(e) =>
                            updateSelectedVehicle({
                              engineNumber: e.target.value.toUpperCase(),
                            })
                          }
                          className="w-full px-3 py-2 rounded-lg border bg-background font-mono uppercase"
                        />
                      </div>
                      <div>
                        <label className="font-semibold block mb-1">
                          Chassis Number
                        </label>
                        <input
                          type="text"
                          value={selectedVehicle.chassisNumber}
                          onChange={(e) =>
                            updateSelectedVehicle({
                              chassisNumber: e.target.value.toUpperCase(),
                            })
                          }
                          className="w-full px-3 py-2 rounded-lg border bg-background font-mono uppercase"
                        />
                      </div>

                      <div className="col-span-2">
                        <label className="font-semibold block mb-1">RTO Location</label>
                        <input
                          type="text"
                          placeholder="e.g. KA22 - Belagavi"
                          value={selectedVehicle.rtoLocation}
                          onChange={(e) =>
                            updateSelectedVehicle({ rtoLocation: e.target.value })
                          }
                          className="w-full px-3 py-2 rounded-lg border bg-background"
                        />
                      </div>
                    </div>
                  )}
                </>
              )}
            </div>
          )}

          {/* SECTION 3: POLICY DETAILS (NON-FINANCIAL FIELDS ONLY) */}
          {activeTab === 'POLICY' && (
            <div className="space-y-4 text-xs">
              {policiesForm.length === 0 ? (
                <div className="p-8 rounded-xl border bg-muted/20 text-center space-y-1">
                  <ShieldCheck className="h-7 w-7 mx-auto text-muted-foreground/50" />
                  <p className="font-semibold text-foreground">
                    No Issued Policies Found
                  </p>
                  <p className="text-muted-foreground">
                    Issued policies linked to this customer will appear here.
                  </p>
                </div>
              ) : (
                <>
                  <div className="flex items-center justify-between gap-2">
                    <label className="font-semibold text-foreground">
                      Select Policy to Correct
                    </label>
                    <select
                      value={selectedPolicyId}
                      onChange={(e) => setSelectedPolicyId(e.target.value)}
                      className="px-3 py-1.5 rounded-lg border bg-background font-mono font-semibold max-w-[340px]"
                    >
                      {policiesForm.map((p) => (
                        <option key={p.policyId} value={p.policyId}>
                          {p.policyNumber || 'POLICY'} • {p.insurerName || 'Insurer'} ({p.status || 'ACTIVE'})
                        </option>
                      ))}
                    </select>
                  </div>

                  {selectedPolicy && (
                    <>
                      <div className="grid grid-cols-2 gap-3 p-4 rounded-xl border bg-muted/10">
                        <div>
                          <label className="font-semibold block mb-1">
                            Policy Number
                          </label>
                          <input
                            type="text"
                            value={selectedPolicy.policyNumber}
                            onChange={(e) =>
                              updateSelectedPolicy({ policyNumber: e.target.value })
                            }
                            className="w-full px-3 py-2 rounded-lg border bg-background font-mono font-bold"
                          />
                        </div>

                        <div>
                          <label className="font-semibold block mb-1">Insurer</label>
                          <select
                            value={selectedPolicy.insurerName}
                            onChange={(e) =>
                              updateSelectedPolicy({ insurerName: e.target.value })
                            }
                            className="w-full px-3 py-2 rounded-lg border bg-background font-semibold"
                          >
                            <option value="">— Select Insurer —</option>
                            {mergedInsurerOptions.map((name) => (
                              <option key={name} value={name}>
                                {name}
                              </option>
                            ))}
                          </select>
                        </div>

                        <div>
                          <label className="font-semibold block mb-1">
                            Policy Start Date
                          </label>
                          <input
                            type="date"
                            aria-label="Policy Start Date"
                            value={selectedPolicy.startDate}
                            onChange={(e) => {
                              const val = e.target.value;
                              if (val) {
                                const d = new Date(val);
                                if (!Number.isNaN(d.getTime())) {
                                  d.setFullYear(d.getFullYear() + 1);
                                  d.setDate(d.getDate() - 1);
                                  updateSelectedPolicy({
                                    startDate: val,
                                    endDate: d.toISOString().split('T')[0],
                                  });
                                  return;
                                }
                              }
                              updateSelectedPolicy({ startDate: val });
                            }}
                            className="w-full px-3 py-2 rounded-lg border bg-background"
                          />
                        </div>
                        <div>
                          <label className="font-semibold block mb-1">
                            Policy End Date
                          </label>
                          <input
                            type="date"
                            aria-label="Policy End Date"
                            value={selectedPolicy.endDate}
                            onChange={(e) =>
                              updateSelectedPolicy({ endDate: e.target.value })
                            }
                            className="w-full px-3 py-2 rounded-lg border bg-background"
                          />
                        </div>
                      </div>

                      {policyDateError && (
                        <p className="text-[11px] text-rose-600 font-semibold">
                          {policyDateError}
                        </p>
                      )}

                      {/* Read-only Financial Snapshot */}
                      <div className="p-3.5 rounded-xl border bg-muted/30 space-y-2">
                        <div className="flex items-center justify-between">
                          <span className="font-bold text-[11px] flex items-center gap-1.5 text-muted-foreground">
                            <Lock className="h-3.5 w-3.5" />
                            <span>Policy Financial Breakdown (Read-Only)</span>
                          </span>
                          <span className="text-[10px] text-muted-foreground">
                            Locked — requires premium calculation
                          </span>
                        </div>
                        <div className="grid grid-cols-5 gap-2 text-[11px]">
                          <div>
                            <span className="text-muted-foreground block">IDV</span>
                            <span className="font-mono font-semibold">
                              {selectedPolicy.idv > 0
                                ? formatCurrency(selectedPolicy.idv)
                                : '—'}
                            </span>
                          </div>
                          <div>
                            <span className="text-muted-foreground block">OD</span>
                            <span className="font-mono font-semibold">
                              {selectedPolicy.odPremium > 0
                                ? formatCurrency(selectedPolicy.odPremium)
                                : '—'}
                            </span>
                          </div>
                          <div>
                            <span className="text-muted-foreground block">TP</span>
                            <span className="font-mono font-semibold">
                              {selectedPolicy.tpPremium > 0
                                ? formatCurrency(selectedPolicy.tpPremium)
                                : '—'}
                            </span>
                          </div>
                          <div>
                            <span className="text-muted-foreground block">GST</span>
                            <span className="font-mono font-semibold">
                              {selectedPolicy.gstAmount > 0
                                ? formatCurrency(selectedPolicy.gstAmount)
                                : '—'}
                            </span>
                          </div>
                          <div>
                            <span className="text-muted-foreground block">Total</span>
                            <span className="font-mono font-bold text-foreground">
                              {formatCurrency(selectedPolicy.totalPremium)}
                            </span>
                          </div>
                        </div>
                      </div>
                    </>
                  )}
                </>
              )}
            </div>
          )}

          {!isAdmin && (
            <div className="pt-2 border-t border-border text-xs">
              <label className="font-semibold block mb-1 text-muted-foreground">
                Reason / Note for Admin (Optional)
              </label>
              <input
                type="text"
                maxLength={500}
                placeholder="e.g. Correcting spelling & policy number as per schedule"
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                className="w-full px-3 py-2 rounded-lg border bg-background"
              />
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="flex items-center justify-between gap-3 px-6 py-4 border-t border-border bg-muted/10">
          <div className="text-xs text-muted-foreground">
            {computedDiff.totalChanges > 0 ? (
              <span className="font-semibold text-foreground">
                {computedDiff.totalChanges} field change
                {computedDiff.totalChanges === 1 ? '' : 's'} ready
              </span>
            ) : (
              <span>Modify any field across tabs to {isAdmin ? 'save' : 'submit'}</span>
            )}
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 rounded-lg border text-xs font-semibold hover:bg-muted"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={() => submitMutation.mutate()}
              disabled={!canSubmit}
              className="flex items-center gap-1.5 px-5 py-2 rounded-lg bg-primary text-primary-foreground text-xs font-bold hover:bg-primary/90 disabled:opacity-50"
            >
              {submitMutation.isPending ? (
                <>
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  <span>{isAdmin ? 'Saving...' : 'Submitting...'}</span>
                </>
              ) : isAdmin ? (
                <>
                  <CheckCircle2 className="h-3.5 w-3.5" />
                  <span>Save Changes</span>
                </>
              ) : (
                <>
                  <Send className="h-3.5 w-3.5" />
                  <span>Submit for Approval</span>
                </>
              )}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
