'use client';

import React, { useEffect, useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import { useQuery } from '@tanstack/react-query';
import { toast } from 'sonner';
import { ArrowLeft, ArrowRight, HeartPulse, Loader2 } from 'lucide-react';
import { healthApiError, healthQuotationRepository } from '../../repositories/health-quotation.repository';
import { apiClient } from '../../lib/api-client';
import { leadsRepository } from '../../repositories/leads.repository';
import {
  GENDERS,
  NOMINEE_RELATIONS,
  OCCUPATIONS,
  PLAN_CATEGORIES,
  POLICY_FORMS,
  RELATIONS,
  RENEWAL_FIELDS,
  SECTION_A_FIELDS,
  initialValues,
  isIdentityNameCompatible,
  isMaskedPii,
  labelOf,
  missingRequired,
  toPayload,
} from './healthFormConfig';
import { FieldLabel, HealthFields, YesNo, inputCls } from './HealthFields';
import { AgentSelector } from '../agents/AgentSelector';
import { usePincodeLookup } from '../../hooks/usePincodeLookup';

const STEPS = ['Proposer & KYC', 'Plan & Details', 'Insured Members', 'Review'];

type Member = {
  firstName: string;
  lastName: string;
  relation: string;
  dateOfBirth: string;
  gender: string;
  heightCm: string;
  weightKg: string;
  preExistingDiseases: string;
  isSmoker?: boolean;
};

const emptyMember = (
  relation = 'SELF',
  proposerData?: { firstName?: string; lastName?: string; gender?: string; dateOfBirth?: string },
): Member => ({
  firstName: relation === 'SELF' ? (proposerData?.firstName || '') : '',
  lastName: relation === 'SELF' ? (proposerData?.lastName || '') : '',
  relation,
  dateOfBirth: relation === 'SELF' ? (proposerData?.dateOfBirth || '') : '',
  gender: relation === 'SELF' ? (proposerData?.gender || 'MALE') : 'MALE',
  heightCm: '',
  weightKg: '',
  preExistingDiseases: 'None',
  isSmoker: false,
});

const bmi = (m: Member) => {
  const h = Number(m.heightCm) / 100;
  const w = Number(m.weightKg);
  return h > 0 && w > 0 ? Math.round((w / (h * h)) * 10) / 10 : null;
};

const syncMembersWithCount = (
  targetCount: number,
  currentMembers: Member[],
  proposerData?: { firstName?: string; lastName?: string; gender?: string; dateOfBirth?: string },
): Member[] => {
  const count = Math.max(1, Math.min(targetCount, 50));
  let baseMembers = [...currentMembers];
  if (baseMembers.length === 0) {
    baseMembers = [emptyMember('SELF', proposerData)];
  } else {
    // Member 1 is always SELF for all plan types and auto-filled from proposer
    baseMembers[0] = {
      ...baseMembers[0],
      relation: 'SELF',
      firstName: baseMembers[0].firstName || proposerData?.firstName || '',
      lastName: baseMembers[0].lastName || proposerData?.lastName || '',
      gender: baseMembers[0].gender || proposerData?.gender || 'MALE',
      dateOfBirth: baseMembers[0].dateOfBirth || proposerData?.dateOfBirth || '',
    };
  }
  if (baseMembers.length === count) return baseMembers;
  if (baseMembers.length < count) {
    const additions: Member[] = [];
    let hasSpouse = baseMembers.some((m) => m.relation === 'SPOUSE');
    for (let i = baseMembers.length; i < count; i++) {
      let rel = 'CHILD';
      if (!hasSpouse && i === 1) {
        rel = 'SPOUSE';
        hasSpouse = true;
      } else if (i <= 3) {
        rel = 'CHILD';
      } else {
        rel = 'OTHER';
      }
      additions.push(emptyMember(rel));
    }
    return [...baseMembers, ...additions];
  } else {
    return baseMembers.slice(0, count);
  }
};

const isMultiMemberPlan = (cat?: string) => cat === 'FAMILY_FLOATER' || cat === 'GROUP_CORPORATE';

export function HealthQuoteWizard({
  customerId: initialCustomerId,
  contactId: initialContactId,
  leadId,
  renewPolicyId,
}: {
  customerId?: string;
  contactId?: string;
  leadId?: string;
  renewPolicyId?: string;
}) {
  const router = useRouter();
  const { data: currentUserPreference } = useQuery({
    queryKey: ['current-user-contact-preference'],
    queryFn: async () => (await healthQuotationRepository.getCurrentUser()).data,
    staleTime: 60_000,
  });
  const [step, setStep] = useState(0);
  const [submitting, setSubmitting] = useState(false);
  const [resolvedContactId, setResolvedContactId] = useState<string | undefined>(initialContactId);
  const { data: selectedAgentPreference } = useQuery({
    queryKey: ['current-user-agent-profile-contact-preference'],
    queryFn: async () => (await healthQuotationRepository.getAgentProfile()).data,
    staleTime: 60_000,
  });
  const agentCollectsContacts = Boolean(
    selectedAgentPreference?.user?.collectContacts ?? currentUserPreference?.collectContacts,
  );

  // Proposer state (Step 0)
  const [selectedAgentId, setSelectedAgentId] = useState<string>('');
  const [selectedAgentCode, setSelectedAgentCode] = useState<string>('');
  const [selectedAgentCodeSystem, setSelectedAgentCodeSystem] = useState<string>('');
  const [isManualAgent, setIsManualAgent] = useState(false);
  const [manualAgentDetails, setManualAgentDetails] = useState<{ name: string; code?: string; phone?: string } | null>(null);

  const [proposer, setProposer] = useState({
    firstName: '',
    lastName: '',
    phone: '',
    alternatePhone: '',
    email: '',
    panNumber: '',
    aadhaarNumber: '',
    gender: 'MALE',
    dateOfBirth: '',
  });
  const [occupation, setOccupation] = useState('');
  const [annualIncome, setAnnualIncome] = useState('');
  const [address, setAddress] = useState({ line1: '', line2: '', city: '', state: '', pincode: '' });

  const {
    isLoading: isPincodeLoading,
    infoMessage: pincodeInfoMessage,
    isKarnataka: isPincodeKarnataka,
    lookupPincode,
  } = usePincodeLookup({
    onAutoPopulate: ({ city, state }) => {
      setAddress((prev) => ({ ...prev, city, state }));
    },
  });

  // Plan state (Step 1)
  const [planCategory, setPlanCategory] = useState('');
  const [policyForm, setPolicyForm] = useState('NEW_POLICY');
  const sectionAFields = useMemo(() => SECTION_A_FIELDS[planCategory] ?? [], [planCategory]);
  const [planValues, setPlanValues] = useState<Record<string, any>>({});

  // Members state (Step 2)
  const [members, setMembers] = useState<Member[]>([emptyMember('SELF')]);

  // Nominee & Previous Policy (Step 3)
  const [nominee, setNominee] = useState({ name: '', relation: '' });
  const [renewalValues, setRenewalValues] = useState<Record<string, any>>(initialValues(RENEWAL_FIELDS));

  const { data: renewalPolicy, isLoading: isLoadingRenewalPolicy, isError: isRenewalPolicyError } = useQuery({
    queryKey: ['health-renewal-policy', renewPolicyId],
    queryFn: async () => (await apiClient.get(`/policies/${renewPolicyId}`)).data,
    enabled: Boolean(renewPolicyId),
  });

  useEffect(() => {
    if (!renewalPolicy || !renewPolicyId) return;
    const quotation = renewalPolicy.quotation || {};
    const healthMeta = quotation.healthMetadata || {};
    const category = renewalPolicy.healthPlanCategory || quotation.healthPlanCategory || renewalPolicy.planCategory;
    if (category) setPlanCategory(String(category));
    setPolicyForm('RENEWAL_PORTABILITY');
    setResolvedContactId(renewalPolicy.contactId || renewalPolicy.contact?.id || initialContactId);
    setRenewalValues((current) => ({
      ...current,
      renewalType: 'RENEWAL',
      previousInsurerName: renewalPolicy.insurerName || quotation.insurerName || '',
      previousPolicyNumber: renewalPolicy.actualPolicyNumber || renewalPolicy.policyNumber || '',
      sumInsuredContinuation: 'CONTINUED',
      cumulativeBonusPercent: Number(healthMeta.cumulativeBonusPercent || 0),
      claimInExpiringPolicy: Boolean(healthMeta.claimInExpiringPolicy),
      waitingPeriodCredit: false,
      previousPolicyExpiryDate: renewalPolicy.expiryDate ? String(renewalPolicy.expiryDate).slice(0, 10) : '',
      sourcePolicyId: renewPolicyId,
    }));
    if (renewalPolicy.members?.length) {
      setMembers(renewalPolicy.members.map((member: any) => ({
        firstName: member.firstName || '',
        lastName: member.lastName || '',
        relation: member.relation || 'SELF',
        dateOfBirth: member.dateOfBirth ? String(member.dateOfBirth).slice(0, 10) : '',
        gender: member.gender || 'MALE',
        heightCm: member.heightCm ? String(member.heightCm) : '',
        weightKg: member.weightKg ? String(member.weightKg) : '',
        preExistingDiseases: member.preExistingDiseases || 'None',
        isSmoker: Boolean(member.isSmoker),
      })));
    }
    if (renewalPolicy.nominees?.[0]) {
      setNominee({
        name: renewalPolicy.nominees[0].name || '',
        relation: renewalPolicy.nominees[0].relation || '',
      });
    }
  }, [renewalPolicy, renewPolicyId, initialContactId]);

  const { data: customerRecord, isLoading: isLoadingCustomer } = useQuery({
    queryKey: ['health-customer', initialCustomerId],
    queryFn: () => (initialCustomerId ? healthQuotationRepository.getCustomer(initialCustomerId) : null),
    enabled: Boolean(initialCustomerId),
  });

  const contactIdForPrefill = resolvedContactId || initialContactId;
  const { data: contact, isLoading: isLoadingContact } = useQuery({
    queryKey: ['health-contact', contactIdForPrefill],
    queryFn: () => (contactIdForPrefill ? healthQuotationRepository.getContact(contactIdForPrefill) : null),
    enabled: Boolean(contactIdForPrefill),
  });

  const { data: leadContext } = useQuery({
    queryKey: ['health-lead-context', leadId],
    queryFn: () => (leadId ? leadsRepository.getLeadContext(leadId) : null),
    enabled: Boolean(leadId),
  });

  // Authoritative Customer-first prefill: when launched from Customer 360 (customerId present),
  // Customer identity is authoritative and never overwritten by a stale/mismatched Contact record.
  useEffect(() => {
    const contactMatchesCustomer =
      !customerRecord ||
      !contact ||
      isIdentityNameCompatible(
        customerRecord.firstName,
        customerRecord.lastName,
        contact.firstName,
        contact.lastName,
      );

    const safeContact = contactMatchesCustomer ? contact : null;
    if (customerRecord && contact && !contactMatchesCustomer) {
      setResolvedContactId(undefined);
    } else if (safeContact?.id) {
      setResolvedContactId(safeContact.id);
    }

    const primarySource = customerRecord || safeContact;
    if (primarySource) {
      const srcPan = customerRecord?.panNumber || safeContact?.panNumber;
      const srcAadhaar = customerRecord?.aadhaarNumber || safeContact?.aadhaarNumber;
      setProposer((prev) => ({
        firstName: (customerRecord?.firstName ?? safeContact?.firstName) || prev.firstName,
        lastName: (customerRecord ? (customerRecord.lastName || '') : safeContact?.lastName) ?? prev.lastName,
        phone: (customerRecord?.mobile || safeContact?.phone || safeContact?.mobile) || prev.phone,
        alternatePhone: (safeContact?.alternatePhone || customerRecord?.alternatePhone) || prev.alternatePhone,
        email: (customerRecord?.email || safeContact?.email) || prev.email,
        panNumber: isMaskedPii(srcPan) ? prev.panNumber : srcPan || prev.panNumber,
        aadhaarNumber: isMaskedPii(srcAadhaar) ? prev.aadhaarNumber : srcAadhaar || prev.aadhaarNumber,
        gender: safeContact?.gender || prev.gender,
        dateOfBirth: safeContact?.dateOfBirth ? String(safeContact.dateOfBirth).slice(0, 10) : prev.dateOfBirth,
      }));
      setAddress((prev) => ({
        line1: (customerRecord?.addressLine1 || safeContact?.addressLine1 || safeContact?.address) || prev.line1,
        line2: (customerRecord?.addressLine2 || safeContact?.addressLine2) || prev.line2,
        city: (customerRecord?.city || safeContact?.city) || prev.city,
        state: (customerRecord?.state || safeContact?.state) || prev.state,
        pincode: (customerRecord?.pincode || safeContact?.pincode) || prev.pincode,
      }));
      if (safeContact?.occupation && OCCUPATIONS.some((o) => o.value === safeContact.occupation)) {
        setOccupation(safeContact.occupation);
      }
    }
  }, [customerRecord, contact]);

  // Prefill from Lead Context
  useEffect(() => {
    if (leadContext && !contact) {
      if (leadContext.contactId) {
        setResolvedContactId(leadContext.contactId);
      }
      const [fName, ...lNames] = (leadContext.contact?.fullName || leadContext.title || '').split(' ');
      setProposer((prev) => ({
        ...prev,
        firstName: prev.firstName || leadContext.contact?.firstName || fName || '',
        lastName: prev.lastName || leadContext.contact?.lastName || lNames.join(' ') || '',
        phone: prev.phone || leadContext.contact?.phone || '',
        alternatePhone: prev.alternatePhone || (leadContext.contact as any)?.alternatePhone || '',
        email: prev.email || leadContext.contact?.email || '',
        panNumber: prev.panNumber || (isMaskedPii(leadContext.contact?.panNumber) ? '' : leadContext.contact?.panNumber) || '',
      }));
    }
  }, [leadContext, contact]);

  // Auto-sync Primary Member (SELF) with Proposer for ALL plan types
  useEffect(() => {
    setMembers((current) => {
      if (current.length === 0) {
        return [emptyMember('SELF', proposer)];
      }
      const first = current[0];
      const isMulti = planCategory === 'FAMILY_FLOATER' || planCategory === 'GROUP_CORPORATE';

      const updatedFirst: Member = {
        ...first,
        relation: 'SELF',
        firstName: proposer.firstName || first.firstName,
        lastName: proposer.lastName || first.lastName,
        gender: proposer.gender || first.gender || 'MALE',
        dateOfBirth: proposer.dateOfBirth || first.dateOfBirth || '',
      };

      const changed =
        first.relation !== 'SELF' ||
        first.firstName !== updatedFirst.firstName ||
        first.lastName !== updatedFirst.lastName ||
        first.gender !== updatedFirst.gender ||
        first.dateOfBirth !== updatedFirst.dateOfBirth;

      if (!changed && (!planCategory || isMulti || current.length === 1)) {
        return current;
      }

      if (!isMulti && planCategory) {
        return [updatedFirst];
      }

      return [updatedFirst, ...current.slice(1)];
    });
  }, [planCategory, proposer.firstName, proposer.lastName, proposer.gender, proposer.dateOfBirth]);

  // Keep existingHealthPolicy true whenever Renewal/Portability is active
  useEffect(() => {
    if (policyForm === 'RENEWAL_PORTABILITY') {
      setPlanValues((prev) => (prev.existingHealthPolicy === true ? prev : { ...prev, existingHealthPolicy: true }));
    }
  }, [policyForm]);

  // Auto-sync members count for Family Floater & Group Corporate based on customer input
  useEffect(() => {
    const isMulti = planCategory === 'FAMILY_FLOATER' || planCategory === 'GROUP_CORPORATE';
    if (isMulti) {
      const count = Number(planValues.membersCount);
      if (count && count >= 1) {
        setMembers((prev) => syncMembersWithCount(count, prev, proposer));
      }
    } else if (planCategory) {
      // Rest of the plans should allow only one entry for insured member form
      setMembers((prev) => {
        const first = prev[0] || emptyMember('SELF', proposer);
        const updated: Member = {
          ...first,
          relation: 'SELF',
          firstName: proposer.firstName || first.firstName,
          lastName: proposer.lastName || first.lastName,
          gender: proposer.gender || first.gender,
          dateOfBirth: proposer.dateOfBirth || first.dateOfBirth,
        };
        if (prev.length !== 1 || prev[0]?.relation !== 'SELF' || prev[0]?.firstName !== updated.firstName) {
          return [updated];
        }
        return prev;
      });
    }
  }, [planCategory, planValues.membersCount, proposer.firstName, proposer.lastName, proposer.gender, proposer.dateOfBirth]);

  const chooseCategory = (value: string) => {
    setPlanCategory(value);
    const initial = initialValues(SECTION_A_FIELDS[value]);
    if (policyForm === 'RENEWAL_PORTABILITY') {
      initial.existingHealthPolicy = true;
    }
    const isMulti = value === 'FAMILY_FLOATER' || value === 'GROUP_CORPORATE';
    if (isMulti) {
      const defaultCount = Number(initial.membersCount) || (value === 'FAMILY_FLOATER' ? 2 : 1);
      initial.membersCount = defaultCount;
      setPlanValues(initial);
      setMembers((m) => syncMembersWithCount(defaultCount, m, proposer));
    } else {
      setPlanValues(initial);
      setMembers((m) => {
        const first = m[0] || emptyMember('SELF', proposer);
        return [
          {
            ...first,
            relation: 'SELF',
            firstName: proposer.firstName || first.firstName,
            lastName: proposer.lastName || first.lastName,
            gender: proposer.gender || first.gender,
            dateOfBirth: proposer.dateOfBirth || first.dateOfBirth,
          },
        ];
      });
    }
  };

  const stepErrors = (index: number): string[] => {
    const errors: string[] = [];
    if (index === 0) {
      // Contact details are optional, regardless of the agent's collection preference.
      if (proposer.email.trim() && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(proposer.email.trim())) {
        errors.push('Valid Email Format');
      }

      if (proposer.panNumber?.trim() && !/^[A-Z]{5}[0-9]{4}[A-Z]$/.test(proposer.panNumber.toUpperCase().trim())) {
        errors.push('PAN (format ABCDE1234F)');
      }
      if (proposer.aadhaarNumber?.trim() && !/^\d{12}$/.test(proposer.aadhaarNumber.replace(/\D/g, ''))) {
        errors.push('Aadhaar (12 digits)');
      }
      if (!occupation) errors.push('Occupation');
      if (address.pincode?.trim() && !/^\d{6}$/.test(address.pincode.trim())) {
        errors.push('Valid 6-digit Pincode');
      }
    }
    if (index === 1) {
      if (!planCategory) errors.push('Plan category');
      if (planCategory === 'FAMILY_FLOATER') {
        const count = Number(planValues.membersCount);
        if (!count || count < 2) errors.push('Members to Cover in Policy (minimum 2 for Family Floater)');
      }
      if (planCategory === 'GROUP_CORPORATE') {
        const count = Number(planValues.membersCount);
        if (!count || count < 1) errors.push('Members to Cover in Policy (minimum 1 for Group/Corporate)');
      }
      errors.push(...missingRequired(sectionAFields, planValues));
      if (policyForm === 'RENEWAL_PORTABILITY' && !renewalValues.previousInsurerName?.trim()) {
        errors.push('Previous Policy Issuer');
      }
    }
    if (index === 2) {
      const isMulti = planCategory === 'FAMILY_FLOATER' || planCategory === 'GROUP_CORPORATE';
      if (!isMulti) {
        if (members.length !== 1) errors.push(`${labelOf(PLAN_CATEGORIES, planCategory)} allows exactly one insured member`);
        if (members[0]?.relation !== 'SELF') {
          errors.push('Primary member must be Self');
        }
      } else {
        if (planCategory === 'FAMILY_FLOATER' && members.length < 2) {
          errors.push('Family Floater requires at least two members');
        }
      }
      if (members.filter((m) => m.relation === 'SELF').length > 1) errors.push('Only one member can be SELF');
      if (members.filter((m) => m.relation === 'SPOUSE').length > 1) {
        errors.push('Only one member can have Relationship: Spouse');
      }
      members.forEach((m, i) => {
        const missing = (['firstName', 'relation', 'dateOfBirth', 'gender'] as const).filter(
          (k) => !m[k],
        );
        if (missing.length) errors.push(`Member ${i + 1}: ${missing.join(', ')}`);
        const height = Number(m.heightCm);
        const weight = Number(m.weightKg);
        if (m.heightCm && (height < 30 || height > 250)) {
          errors.push(`Member ${i + 1}: height must be in centimetres (30–250), e.g. 162 for 5 ft 4 in`);
        }
        if (m.weightKg && (weight < 1 || weight > 300)) {
          errors.push(`Member ${i + 1}: weight must be in kilograms (1–300)`);
        }
        if (m.dateOfBirth && new Date(m.dateOfBirth) > new Date()) {
          errors.push(`Member ${i + 1}: date of birth cannot be in the future`);
        }
        if (m.dateOfBirth && m.relation === 'SELF') {
          const adultOn = new Date(m.dateOfBirth);
          adultOn.setFullYear(adultOn.getFullYear() + 18);
          if (adultOn > new Date()) errors.push(`Member ${i + 1} (Self) must be at least 18 years old`);
        }
      });
    }
    return errors;
  };

  const next = () => {
    const errors = stepErrors(step);
    if (errors.length) {
      toast.error(`Please complete: ${errors.join(', ')}`);
      return;
    }
    if (step === 0 || step === 1) {
      setMembers((current) => {
        if (current.length === 0) return [emptyMember('SELF', proposer)];
        const first = current[0];
        return [
          {
            ...first,
            relation: 'SELF',
            firstName: proposer.firstName || first.firstName,
            lastName: proposer.lastName || first.lastName,
            gender: proposer.gender || first.gender,
            dateOfBirth: proposer.dateOfBirth || first.dateOfBirth,
          },
          ...current.slice(1),
        ];
      });
    }
    setStep((s) => s + 1);
  };

  const submit = async () => {
    setSubmitting(true);
    try {
      const cleanPhone = proposer.phone.replace(/\D/g, '');
      const effectiveEmail =
        proposer.email.trim() ||
        contact?.email ||
        (cleanPhone ? `${cleanPhone}@health.internal` : undefined);

      let finalContactId = resolvedContactId;
      if (
        finalContactId &&
        contact &&
        proposer.firstName.trim() &&
        !isIdentityNameCompatible(contact.firstName, contact.lastName, proposer.firstName, proposer.lastName)
      ) {
        finalContactId = undefined;
      }
      if (!finalContactId && leadContext?.contactId) {
        finalContactId = leadContext.contactId;
        setResolvedContactId(finalContactId);
      }
      if (!finalContactId) {
        finalContactId = await healthQuotationRepository.resolveOrCreateContact({
          firstName: proposer.firstName,
          lastName: proposer.lastName,
          phone: proposer.phone,
          alternatePhone: proposer.alternatePhone?.replace(/\D/g, '') || undefined,
          email: effectiveEmail,
          panNumber: proposer.panNumber?.trim() && !isMaskedPii(proposer.panNumber) ? proposer.panNumber.trim() : undefined,
          aadhaarNumber: proposer.aadhaarNumber?.trim() && !isMaskedPii(proposer.aadhaarNumber) ? proposer.aadhaarNumber.trim() : undefined,
        });
        setResolvedContactId(finalContactId);
      } else if (proposer.alternatePhone?.replace(/\D/g, '')) {
        const cleanAlt = proposer.alternatePhone.replace(/\D/g, '');
        if (cleanAlt !== contact?.alternatePhone) {
          await apiClient.patch(`/contacts/${finalContactId}`, { alternatePhone: cleanAlt }).catch(() => undefined);
        }
      }

      const proposerKyc: Record<string, string> = {
        ...(effectiveEmail ? { email: effectiveEmail } : {}),
        ...(proposer.panNumber?.trim() && !isMaskedPii(proposer.panNumber)
          ? { panNumber: proposer.panNumber.trim().toUpperCase() }
          : contact?.panNumber && !isMaskedPii(contact.panNumber)
            ? { panNumber: contact.panNumber }
            : {}),
        ...(proposer.aadhaarNumber?.trim() && !isMaskedPii(proposer.aadhaarNumber)
          ? { aadhaarNumber: proposer.aadhaarNumber.trim() }
          : contact?.aadhaarNumber && !isMaskedPii(contact.aadhaarNumber)
            ? { aadhaarNumber: contact.aadhaarNumber }
            : {}),
      };

      const effectiveAddress = {
        line1: address.line1.trim() || contact?.addressLine1 || contact?.address || 'Not Provided',
        line2: address.line2.trim() || contact?.addressLine2 || undefined,
        city: address.city.trim() || contact?.city || 'Not Specified',
        state: address.state.trim() || contact?.state || 'Not Specified',
        pincode: address.pincode.trim() || contact?.pincode || '000000',
      };

      const finalMembers = (!isMultiMemberPlan(planCategory) ? members.slice(0, 1) : members).map((m, idx) => ({
        firstName: m.firstName,
        ...(m.lastName ? { lastName: m.lastName } : {}),
        relation: idx === 0 ? 'SELF' : m.relation,
        dateOfBirth: m.dateOfBirth,
        gender: m.gender,
        ...(m.heightCm ? { heightCm: Number(m.heightCm) } : {}),
        ...(m.weightKg ? { weightKg: Number(m.weightKg) } : {}),
        preExistingDiseases: m.preExistingDiseases || 'None',
        isSmoker: Boolean(m.isSmoker),
      }));

      const shouldAttachCustomerId =
        Boolean(initialCustomerId) &&
        (!customerRecord ||
          isIdentityNameCompatible(
            customerRecord.firstName,
            customerRecord.lastName,
            proposer.firstName,
            proposer.lastName,
          ));

      const created = await healthQuotationRepository.createCase({
        planCategory,
        policyForm,
        contactId: finalContactId,
        ...(shouldAttachCustomerId ? { customerId: initialCustomerId } : {}),
        ...(leadId ? { leadId } : {}),
        ...(selectedAgentId ? { agentId: selectedAgentId } : {}),
        occupation,
        ...(annualIncome ? { annualIncome: Number(annualIncome) } : {}),
        address: effectiveAddress,
        planDetails: (() => {
          const raw = toPayload(sectionAFields, planValues);
          const { membersCount: _unused, ...clean } = raw;
          return clean;
        })(),
        ...(policyForm === 'RENEWAL_PORTABILITY' ? { previousPolicySnapshot: { ...toPayload(RENEWAL_FIELDS, renewalValues), ...(renewPolicyId ? { sourcePolicyId: renewPolicyId } : {}) } } : {}),
        ...(Object.keys(proposerKyc).length ? { proposerKyc } : {}),
        members: finalMembers,
      });
      toast.success(`Health proposal ${created.caseCode} created`);
      (created.planDetails?.warnings ?? []).forEach((w: string) => toast.warning(w));
      router.push(`/sales/health-quotations/${created.id}`);
    } catch (err) {
      toast.error(healthApiError(err, 'Failed to create Health proposal'));
    } finally {
      setSubmitting(false);
    }
  };

  const setMember = (i: number, patch: Partial<Member>) =>
    setMembers((list) =>
      list.map((m, idx) => {
        if (idx !== i) return m;
        const safePatch = i === 0 && patch.relation ? { ...patch, relation: 'SELF' } : patch;
        return { ...m, ...safePatch };
      }),
    );

  if (renewPolicyId && isRenewalPolicyError) {
    return <div role="alert" className="mx-auto max-w-3xl rounded-xl border border-destructive/30 bg-destructive/5 p-5 text-sm text-destructive">Unable to load the predecessor health policy. Renewal quotation cannot proceed without verified policy context.</div>;
  }

  return (
    <div className="max-w-4xl mx-auto space-y-5">
      <div>
        <Link
          href="/sales/health-quotations"
          className="inline-flex items-center gap-1.5 text-xs font-bold text-muted-foreground hover:text-foreground transition-colors mb-3"
        >
          <ArrowLeft className="h-3.5 w-3.5" /> Back to Health Proposals
        </Link>
        <div className="flex items-center gap-3">
          <div className="p-3 rounded-xl bg-primary/10 text-primary">
            <HeartPulse className="h-6 w-6" />
          </div>
          <div>
            <h1 className="text-lg font-black text-foreground">Generate Health Quotation</h1>
            <p className="text-xs text-muted-foreground">
              {(isLoadingCustomer || isLoadingContact || isLoadingRenewalPolicy) ? (
                'Loading customer details...'
              ) : proposer.firstName || proposer.phone ? (
                `${proposer.firstName} ${proposer.lastName || ''} • ${proposer.phone}`
              ) : (
                'Direct Quoting — Enter customer details to create proposal case'
              )}
            </p>
          </div>
        </div>
      </div>

      <ol className="flex flex-wrap gap-2">
        {STEPS.map((label, i) => (
          <li
            key={label}
            className={`flex items-center gap-2 px-3 py-1.5 rounded-full text-[11px] font-bold border ${
              i === step ? 'bg-primary text-primary-foreground border-primary' : i < step ? 'bg-primary/10 text-primary border-primary/30' : 'text-muted-foreground'
            }`}
          >
            <span>{i + 1}</span>
            {label}
          </li>
        ))}
      </ol>

      <div className="p-5 rounded-2xl border bg-card space-y-4">
        {step === 0 && (
          <>
            <div className="flex items-center justify-between">
              <div>
                <h2 className="font-black text-sm">Proposer Details &amp; KYC</h2>
                <p className="text-[11px] text-muted-foreground">Common customer CRM identity across Health and Motor</p>
                <p className="text-[11px] text-muted-foreground">
                  Contact collection for the active user is {agentCollectsContacts ? 'enabled' : 'disabled'}. Contact details may be left blank.
                </p>
              </div>
              <span className="text-[10px] font-bold text-emerald-600 bg-emerald-500/10 px-2.5 py-1 rounded-full border border-emerald-500/20">
                Single Customer CRM Profile
              </span>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <FieldLabel label="First Name" required>
                <input
                  className={inputCls}
                  placeholder="e.g. Vikram"
                  value={proposer.firstName}
                  onChange={(e) => setProposer({ ...proposer, firstName: e.target.value })}
                />
              </FieldLabel>
              <FieldLabel label="Last Name">
                <input
                  className={inputCls}
                  placeholder="e.g. Patil"
                  value={proposer.lastName}
                  onChange={(e) => setProposer({ ...proposer, lastName: e.target.value })}
                />
              </FieldLabel>
              <FieldLabel label="Mobile Number" required hint="Used to link customer across Motor & Health">
                <input
                  className={`${inputCls} font-mono`}
                  type="tel"
                  maxLength={10}
                  placeholder="e.g. 9876543210"
                  value={proposer.phone}
                  onChange={(e) => setProposer({ ...proposer, phone: e.target.value.replace(/\D/g, '') })}
                />
              </FieldLabel>
              <FieldLabel label="Alternative Mobile Number" hint="Optional second mobile number">
                <input
                  className={`${inputCls} font-mono`}
                  type="tel"
                  maxLength={10}
                  placeholder="e.g. 9876543211 (Optional)"
                  value={proposer.alternatePhone}
                  onChange={(e) => setProposer({ ...proposer, alternatePhone: e.target.value.replace(/\D/g, '') })}
                />
              </FieldLabel>
              <FieldLabel label="Email ID" hint="For policy communications (Optional)">
                <input
                  className={inputCls}
                  type="email"
                  placeholder="e.g. vikram.patil@example.com (Optional)"
                  value={proposer.email}
                  onChange={(e) => setProposer({ ...proposer, email: e.target.value })}
                />
              </FieldLabel>
              <FieldLabel label="Gender" required>
                <select
                  className={inputCls}
                  value={proposer.gender}
                  onChange={(e) => setProposer({ ...proposer, gender: e.target.value })}
                >
                  {GENDERS.map((o) => (
                    <option key={o.value} value={o.value}>
                      {o.label}
                    </option>
                  ))}
                </select>
              </FieldLabel>
              <FieldLabel label="Date of Birth" hint="Proposer must be 18+">
                <input
                  className={inputCls}
                  type="date"
                  value={proposer.dateOfBirth}
                  onChange={(e) => setProposer({ ...proposer, dateOfBirth: e.target.value })}
                />
              </FieldLabel>
              <FieldLabel label="PAN Number (Optional)" hint="Format ABCDE1234F">
                <input
                  className={`${inputCls} uppercase font-mono`}
                  maxLength={10}
                  placeholder={contact?.panNumber ? 'On file (masked); leave blank to keep' : 'ABCDE1234F'}
                  value={proposer.panNumber}
                  onChange={(e) => setProposer({ ...proposer, panNumber: e.target.value.toUpperCase() })}
                />
              </FieldLabel>
              <FieldLabel label="Aadhaar Number (Optional)" hint="12 digits">
                <input
                  className={`${inputCls} font-mono`}
                  maxLength={12}
                  placeholder={contact?.aadhaarNumber ? 'On file (masked); leave blank to keep' : '12 digit Aadhaar'}
                  value={proposer.aadhaarNumber}
                  onChange={(e) => setProposer({ ...proposer, aadhaarNumber: e.target.value.replace(/\D/g, '') })}
                />
              </FieldLabel>
              <FieldLabel label="Occupation" required>
                <select className={inputCls} value={occupation} onChange={(e) => setOccupation(e.target.value)}>
                  <option value="">-- Select Occupation --</option>
                  {OCCUPATIONS.map((o) => (
                    <option key={o.value} value={o.value}>
                      {o.label}
                    </option>
                  ))}
                </select>
              </FieldLabel>
              <FieldLabel label="Annual Income" hint="Required for high Sum Insured underwriting">
                <input
                  className={inputCls}
                  type="number"
                  min={0}
                  placeholder="e.g. 1200000"
                  value={annualIncome}
                  onChange={(e) => setAnnualIncome(e.target.value)}
                />
              </FieldLabel>
            </div>

            <h3 className="font-bold text-xs pt-2">Communication Address (Optional)</h3>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              {(['line1', 'line2', 'pincode', 'city', 'state'] as const).map((k) =>
                k === 'pincode' ? (
                  <div key={k} className="space-y-1">
                    <div className="relative">
                      <input
                        className={`${inputCls} font-mono`}
                        maxLength={6}
                        placeholder="Pincode (Optional - 6 digits)"
                        value={address.pincode}
                        onChange={(e) => {
                          const val = e.target.value.replace(/\D/g, '').slice(0, 6);
                          setAddress((prev) => ({ ...prev, pincode: val }));
                          lookupPincode(val);
                        }}
                      />
                      {isPincodeLoading && (
                        <div className="absolute right-2.5 top-2.5">
                          <Loader2 className="w-3.5 h-3.5 animate-spin text-primary" />
                        </div>
                      )}
                    </div>
                    {pincodeInfoMessage && (
                      <p className="text-[10px] text-amber-600 dark:text-amber-400 leading-tight">
                        {pincodeInfoMessage}
                      </p>
                    )}
                    {isPincodeKarnataka && (
                      <p className="text-[10px] text-emerald-600 dark:text-emerald-400 leading-tight font-medium">
                        ✓ Karnataka PIN code detected. City & State auto-populated.
                      </p>
                    )}
                  </div>
                ) : (
                  <input
                    key={k}
                    className={inputCls}
                    placeholder={
                      {
                        line1: 'Address line 1 (Optional)',
                        line2: 'Address line 2 (Optional)',
                        city: 'City (Optional)',
                        state: 'State (Optional)',
                      }[k]
                    }
                    value={address[k]}
                    onChange={(e) => setAddress({ ...address, [k]: e.target.value })}
                  />
                ),
              )}
            </div>

            <div className="space-y-1.5 pt-3 border-t border-border">
              <AgentSelector
                value={selectedAgentId}
                onChange={(agentId, agentCode, codeSystem) => {
                  setSelectedAgentId(agentId);
                  setSelectedAgentCode(agentCode);
                  setSelectedAgentCodeSystem(codeSystem || '');
                }}
                isManualAgent={isManualAgent}
                manualAgentName={manualAgentDetails?.name}
                onManualAgentChange={(manual, details) => {
                  setIsManualAgent(manual);
                  if (details) setManualAgentDetails(details);
                }}
                label="Authoritative Assigned Agent (Ownership & Commission)"
              />
            </div>
          </>
        )}

        {step === 1 && (
          <>
            <h2 className="font-black text-sm">Plan Category</h2>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
              {PLAN_CATEGORIES.map((c) => (
                <button
                  key={c.value}
                  type="button"
                  onClick={() => chooseCategory(c.value)}
                  className={`p-3 rounded-xl border text-left ${planCategory === c.value ? 'border-primary bg-primary/10' : 'bg-card hover:bg-accent'}`}
                >
                  <div className="font-bold text-xs text-foreground">{c.label}</div>
                  <div className="text-[10px] text-muted-foreground mt-0.5">{c.hint}</div>
                </button>
              ))}
            </div>
            <FieldLabel label="Policy Type" required>
              <select
                className={inputCls}
                value={policyForm}
                onChange={(e) => {
                  const newVal = e.target.value;
                  setPolicyForm(newVal);
                  if (newVal === 'RENEWAL_PORTABILITY') {
                    setPlanValues((prev) => ({ ...prev, existingHealthPolicy: true }));
                  }
                }}
              >
                {POLICY_FORMS.map((o) => (
                  <option key={o.value} value={o.value}>
                    {o.label}
                  </option>
                ))}
              </select>
            </FieldLabel>

            {policyForm === 'RENEWAL_PORTABILITY' && (
              <div className="p-4 rounded-xl border bg-muted/20 space-y-3">
                <div className="flex items-center justify-between">
                  <div>
                    <h3 className="font-bold text-xs text-foreground">Renewal / Portability Details</h3>
                    <p className="text-[11px] text-muted-foreground">Previous policy information for continuation benefits</p>
                  </div>
                  <span className="text-[10px] font-bold text-emerald-600 bg-emerald-500/10 px-2.5 py-0.5 rounded-full border border-emerald-500/20">
                    Existing Health Policy: Yes
                  </span>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <FieldLabel label="Previous Policy Issuer" required hint="Name of previous insurer / issuer">
                    <input
                      className={inputCls}
                      placeholder="e.g. Star Health / HDFC ERGO / Care / Niva Bupa"
                      value={renewalValues.previousInsurerName || ''}
                      onChange={(e) => setRenewalValues((prev) => ({ ...prev, previousInsurerName: e.target.value }))}
                    />
                  </FieldLabel>
                  <FieldLabel label="Previous Policy Expiry Date" hint="Expiring policy end date (Optional)">
                    <input
                      className={inputCls}
                      type="date"
                      value={renewalValues.previousPolicyExpiryDate || ''}
                      onChange={(e) => setRenewalValues((prev) => ({ ...prev, previousPolicyExpiryDate: e.target.value }))}
                    />
                  </FieldLabel>
                </div>
              </div>
            )}
            {planCategory && (
              <>
                <h3 className="font-bold text-xs pt-2">Plan-Specific Details — {labelOf(PLAN_CATEGORIES, planCategory)}</h3>
                <HealthFields fields={sectionAFields} values={planValues} onChange={setPlanValues} />
              </>
            )}
          </>
        )}

        {step === 2 && (
          <>
            <div className="flex items-center justify-between">
              <div>
                <h2 className="font-black text-sm">Insured Members</h2>
                <p className="text-[11px] text-muted-foreground">
                  {isMultiMemberPlan(planCategory)
                    ? `Showing ${members.length} insured member form${members.length > 1 ? 's' : ''} populated from the coverage count in Plan Details.`
                    : 'Individual coverage policy: Single member insured entry.'}
                </p>
              </div>
              {isMultiMemberPlan(planCategory) && (
                <span className="text-[11px] font-bold text-muted-foreground bg-muted/60 px-2.5 py-1 rounded-md border">
                  Total: {members.length} Members
                </span>
              )}
            </div>

            {planCategory === 'INDIVIDUAL' && (
              <div className="p-3.5 rounded-xl border border-blue-500/30 bg-blue-500/10 text-blue-950 dark:text-blue-200 text-xs flex items-center justify-between gap-3">
                <span>
                  <strong>Individual Health Policy:</strong> Insured member is automatically set to <strong>Self</strong> (primary insured). Additional members are disabled.
                </span>
                <span className="shrink-0 text-[10px] uppercase font-black tracking-wider bg-blue-500/20 px-2 py-0.5 rounded">
                  Single Insured (Self)
                </span>
              </div>
            )}

            {isMultiMemberPlan(planCategory) && (
              <div className="p-3.5 rounded-xl border border-indigo-500/30 bg-indigo-500/10 text-indigo-950 dark:text-indigo-200 text-xs flex items-center justify-between gap-3">
                <span>
                  <strong>{labelOf(PLAN_CATEGORIES, planCategory)}:</strong> Showing {members.length} insured member form{members.length > 1 ? 's' : ''} automatically configured from your Plan Details input. To change member count, edit &quot;Members to Cover in Policy&quot; in Step 1.
                </span>
                <span className="shrink-0 text-[10px] uppercase font-black tracking-wider bg-indigo-500/20 px-2.5 py-0.5 rounded-full border border-indigo-500/30">
                  {members.length} Members Covered
                </span>
              </div>
            )}

            {!isMultiMemberPlan(planCategory) && planCategory !== 'INDIVIDUAL' && (
              <div className="p-3.5 rounded-xl border border-amber-500/30 bg-amber-500/10 text-amber-950 dark:text-amber-200 text-xs flex items-center justify-between gap-3">
                <span>
                  <strong>{labelOf(PLAN_CATEGORIES, planCategory)}:</strong> This plan category allows a <strong>single insured member</strong> only.
                </span>
                <span className="shrink-0 text-[10px] uppercase font-black tracking-wider bg-amber-500/20 px-2.5 py-0.5 rounded-full border border-amber-500/30">
                  Single Insured
                </span>
              </div>
            )}

            {members.map((m, i) => (
              <div key={i} className="p-4 rounded-xl border space-y-3 bg-card">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-black">
                    Member {i + 1} {i === 0 && <span className="text-muted-foreground font-normal">(Primary Insured)</span>}
                  </span>
                  <div className="flex items-center gap-3">
                    {bmi(m) !== null && <span className="text-[10px] font-bold text-muted-foreground">BMI {bmi(m)}</span>}
                  </div>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <FieldLabel label="First Name" required>
                    <input
                      className={inputCls}
                      value={m.firstName}
                      onChange={(e) => {
                        setMember(i, { firstName: e.target.value });
                        if (i === 0) setProposer((p) => ({ ...p, firstName: e.target.value }));
                      }}
                    />
                  </FieldLabel>
                  <FieldLabel label="Last Name">
                    <input
                      className={inputCls}
                      value={m.lastName}
                      onChange={(e) => {
                        setMember(i, { lastName: e.target.value });
                        if (i === 0) setProposer((p) => ({ ...p, lastName: e.target.value }));
                      }}
                    />
                  </FieldLabel>
                  <FieldLabel label="Relationship to Proposer" required>
                    {i === 0 ? (
                      <input
                        className={`${inputCls} bg-muted cursor-not-allowed text-muted-foreground font-semibold`}
                        value="Self (Primary Insured)"
                        disabled
                        readOnly
                      />
                    ) : (
                      <select
                        className={inputCls}
                        value={m.relation}
                        onChange={(e) => setMember(i, { relation: e.target.value })}
                      >
                        {RELATIONS.map((o) => {
                          const isSpouseTaken =
                            o.value === 'SPOUSE' &&
                            members.some((other, idx) => idx !== i && other.relation === 'SPOUSE');
                          const isSelfTaken = o.value === 'SELF';
                          const isDisabled = isSpouseTaken || isSelfTaken;

                          return (
                            <option key={o.value} value={o.value} disabled={isDisabled}>
                              {o.label}
                              {isSpouseTaken
                                ? ' (Only 1 Spouse allowed)'
                                : isSelfTaken
                                ? ' (Member 1 is Self)'
                                : ''}
                            </option>
                          );
                        })}
                      </select>
                    )}
                  </FieldLabel>
                  <FieldLabel label="Date of Birth" required>
                    <input className={inputCls} type="date" value={m.dateOfBirth} onChange={(e) => setMember(i, { dateOfBirth: e.target.value })} />
                  </FieldLabel>
                  <FieldLabel label="Gender" required>
                    <select className={inputCls} value={m.gender} onChange={(e) => setMember(i, { gender: e.target.value })}>
                      <option value="">-- Select --</option>
                      {GENDERS.map((o) => (
                        <option key={o.value} value={o.value}>
                          {o.label}
                        </option>
                      ))}
                    </select>
                  </FieldLabel>
                  <FieldLabel label="Smoker / Tobacco / Alcohol (Optional)">
                    <YesNo value={Boolean(m.isSmoker)} onChange={(v) => setMember(i, { isSmoker: v })} />
                  </FieldLabel>
                  <FieldLabel label="Height (cm)" hint="In centimetres (optional), e.g. 162 = 5 ft 4 in">
                    <input
                      className={inputCls}
                      type="number"
                      min={30}
                      max={250}
                      placeholder="e.g. 162"
                      value={m.heightCm}
                      onChange={(e) => setMember(i, { heightCm: e.target.value })}
                    />
                  </FieldLabel>
                  <FieldLabel label="Weight (kg)" hint="In kilograms (optional)">
                    <input
                      className={inputCls}
                      type="number"
                      min={1}
                      max={300}
                      placeholder="e.g. 58"
                      value={m.weightKg}
                      onChange={(e) => setMember(i, { weightKg: e.target.value })}
                    />
                  </FieldLabel>
                  <div className="sm:col-span-3">
                    <FieldLabel label="Pre-Existing Disease Declaration" hint='Full disclosure (optional). Write "None" if nothing to declare.'>
                      <textarea
                        className={inputCls}
                        rows={2}
                        value={m.preExistingDiseases}
                        onChange={(e) => setMember(i, { preExistingDiseases: e.target.value })}
                      />
                    </FieldLabel>
                  </div>
                </div>
              </div>
            ))}
          </>
        )}

        {step === 3 && (
          <div className="space-y-3 text-xs">
            <h2 className="font-black text-sm">Review</h2>
            <dl className="grid grid-cols-2 gap-x-6 gap-y-2">
              <dt className="text-muted-foreground">Proposer</dt>
              <dd className="font-bold">{proposer.firstName} {proposer.lastName} ({proposer.phone})</dd>
              <dt className="text-muted-foreground">Email</dt>
              <dd className="font-bold">{proposer.email || '— (Optional)'}</dd>
              <dt className="text-muted-foreground">Plan category</dt>
              <dd className="font-bold">{labelOf(PLAN_CATEGORIES, planCategory)}</dd>
              <dt className="text-muted-foreground">Policy type</dt>
              <dd className="font-bold">{labelOf(POLICY_FORMS, policyForm)}</dd>
              {policyForm === 'RENEWAL_PORTABILITY' && (
                <>
                  <dt className="text-muted-foreground">Previous Issuer</dt>
                  <dd className="font-bold">{renewalValues.previousInsurerName || '—'}</dd>
                  <dt className="text-muted-foreground">Previous Expiry</dt>
                  <dd className="font-bold">{renewalValues.previousPolicyExpiryDate || '—'}</dd>
                </>
              )}
              <dt className="text-muted-foreground">Insured members</dt>
              <dd className="font-bold">{members.map((m, idx) => `${m.firstName} (${idx === 0 ? 'Self' : labelOf(RELATIONS, m.relation)})`).join(', ')}</dd>
              <dt className="text-muted-foreground">Occupation</dt>
              <dd className="font-bold">{labelOf(OCCUPATIONS, occupation)}</dd>
              <dt className="text-muted-foreground">Lead</dt>
              <dd className="font-bold">{leadId ? 'Linked' : 'Not linked'}</dd>
            </dl>
            <p className="text-muted-foreground">
              After creating the proposal you can add quotes from several insurers, upload each quote, and complete the document checklist.
            </p>
          </div>
        )}
      </div>

      <div className="flex justify-between items-center pt-2">
        <button
          type="button"
          onClick={() => {
            if (step === 0) {
              router.push('/sales/health-quotations');
            } else {
              setStep((s) => s - 1);
            }
          }}
          className="flex items-center gap-1.5 px-4 py-2 rounded-xl border bg-card hover:bg-muted text-xs font-bold transition-colors"
        >
          <ArrowLeft className="h-4 w-4" />
          <span>{step === 0 ? 'Back to Health Proposals' : 'Back'}</span>
        </button>
        {step < STEPS.length - 1 ? (
          <button type="button" onClick={next} className="flex items-center gap-1 px-5 py-2 rounded-xl bg-primary text-primary-foreground text-xs font-bold">
            Continue <ArrowRight className="h-4 w-4" />
          </button>
        ) : (
          <button
            type="button"
            disabled={submitting}
            onClick={submit}
            className="flex items-center gap-1 px-5 py-2 rounded-xl bg-primary text-primary-foreground text-xs font-bold disabled:opacity-60"
          >
            {submitting && <Loader2 className="h-4 w-4 animate-spin" />} Create Health Proposal
          </button>
        )}
      </div>
    </div>
  );
}
