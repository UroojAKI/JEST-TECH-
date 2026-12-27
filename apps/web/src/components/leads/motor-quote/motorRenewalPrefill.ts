import { policiesRepository } from '../../../repositories/policies.repository';
import type { VehicleCategory } from './motorFormTypes';

export interface MotorRenewalWizardData {
  initialCategory: VehicleCategory;
  cloneQuoteData: {
    category: VehicleCategory;
    policyType: 'TP_ONLY' | 'SAOD' | 'PACKAGE';
    policyDetails: {
      policyType: 'TP_ONLY' | 'SAOD' | 'PACKAGE';
      ncbPercentage: string;
    };
    proposerDetails: {
      customerName: string;
      mobileNumber: string;
      alternateMobileNumber: string;
      emailId: string;
      address: string;
      pincode: string;
      state: string;
      city: string;
      contactId?: string;
    };
    vehicleDetails: Record<string, any>;
    renewalOfPolicyId: string;
    previousPolicyDetails: {
      previousPolicyType: 'THIRD_PARTY' | 'SAOD' | 'COMPREHENSIVE';
      policyExpiryDate: string;
      expiredMoreThan90Days: boolean;
      ownershipTransfer: boolean;
      claimInPreviousYear: boolean;
      previousNcbPercentage: number;
      eligibleNcbPercentage: number;
      previousInsurerName: string;
      previousPolicyNumber: string;
    };
  };
  policyNumber?: string;
  warnings: string[];
}

export async function loadMotorRenewalWizardData(
  policyId: string,
): Promise<MotorRenewalWizardData | null> {
  const res = await policiesRepository.getRenewalQuotePrefill(policyId);
  const prefill = res?.prefill || res?.data?.prefill || res?.data || res;

  if (!prefill || !(prefill.vehicle || prefill.vehicleCategory || prefill.policyId)) {
    return null;
  }

  const cat = (prefill.vehicle?.vehicleCategory ||
    prefill.vehicleCategory ||
    'PRIVATE_CAR') as VehicleCategory;
  const historicalNcb = Number(prefill.pricing?.previousNcb ?? 0);
  const hasClaims = Boolean(prefill.pricing?.hasClaims);
  const renewalNcb =
    prefill.pricing?.renewalNcb !== undefined && prefill.pricing?.renewalNcb !== null
      ? Number(prefill.pricing.renewalNcb)
      : hasClaims
        ? 0
        : historicalNcb;
  const pType = (
    prefill.policyType === 'THIRD_PARTY_ONLY'
      ? 'TP_ONLY'
      : prefill.policyType === 'STANDALONE_OD'
        ? 'SAOD'
        : 'PACKAGE'
  ) as 'TP_ONLY' | 'SAOD' | 'PACKAGE';

  let policyExpiryDate = '';
  if (prefill.expiryDate) {
    const d = new Date(prefill.expiryDate);
    if (!Number.isNaN(d.getTime())) {
      policyExpiryDate = d.toISOString().slice(0, 10);
    }
  }

  return {
    initialCategory: cat,
    policyNumber: prefill.policyNumber,
    warnings: Array.isArray(prefill.warnings) ? prefill.warnings : [],
    cloneQuoteData: {
      category: cat,
      policyType: pType,
      policyDetails: {
        policyType: pType,
        ncbPercentage: String(renewalNcb),
      },
      proposerDetails: {
        customerName: `${prefill.customer?.firstName || ''} ${prefill.customer?.lastName || ''}`.trim(),
        mobileNumber: prefill.customer?.phone || '',
        alternateMobileNumber: prefill.customer?.alternatePhone || '',
        emailId: prefill.customer?.email || '',
        address: prefill.customer?.address || '',
        pincode: prefill.customer?.pincode || '',
        state: prefill.customer?.state || '',
        city: prefill.customer?.city || '',
        contactId: prefill.customer?.contactId,
      },
      vehicleDetails: {
        ...(prefill.vehicle || {}),
        vehicleStatus: 'EXISTING',
        idv: prefill.pricing?.suggestedIdv ?? prefill.pricing?.expiringIdv ?? undefined,
      },
      renewalOfPolicyId: prefill.policyId,
      previousPolicyDetails: {
        previousPolicyType:
          prefill.policyType === 'THIRD_PARTY_ONLY'
            ? 'THIRD_PARTY'
            : prefill.policyType === 'STANDALONE_OD'
              ? 'SAOD'
              : 'COMPREHENSIVE',
        policyExpiryDate,
        expiredMoreThan90Days: Boolean(
          prefill.expiryDate &&
            !Number.isNaN(new Date(prefill.expiryDate).getTime()) &&
            Date.now() - new Date(prefill.expiryDate).getTime() > 90 * 24 * 60 * 60 * 1000,
        ),
        ownershipTransfer: false,
        claimInPreviousYear: hasClaims,
        previousNcbPercentage: historicalNcb,
        eligibleNcbPercentage: renewalNcb,
        previousInsurerName: prefill.insurer?.insurerName || '',
        previousPolicyNumber: prefill.policyNumber || '',
      },
    },
  };
}
