import { describe, expect, it } from 'vitest';
import {
  getMotorQuoteCustomerGroupKey,
  groupMotorQuotesByCustomer,
} from './MotorQuotationsWorkspace';
import type { SavedMotorQuote } from '../leads/motor-quote/motorFormTypes';

const makeQuote = (overrides: Partial<SavedMotorQuote>): SavedMotorQuote => ({
  id: 'q-1',
  quotationCode: 'QT-2026-12-000010',
  vehicleCategory: 'BIKE',
  policyType: 'PACKAGE',
  insurerName: 'Bajaj Allianz General Insurance',
  registrationNumber: 'KA22TR5677',
  totalPremium: 2269.38,
  status: 'DRAFT',
  createdAt: '2026-12-24T06:52:28.335Z',
  ...overrides,
});

describe('groupMotorQuotesByCustomer', () => {
  it('groups quotes for the same customer even when their caseIds differ', () => {
    const earlierQuote = makeQuote({
      id: 'q-10',
      quotationCode: 'QT-2026-12-000010',
      contactId: 'contact-kuber',
      caseId: 'case-1',
      proposerDetails: {
        customerName: 'Kuber Dashhh',
        mobileNumber: '8979858225',
        proposalDate: '2026-12-24',
        leadSource: '',
        emailId: '',
        address: '',
        pincode: '',
        panNumber: '',
        relationshipManager: '',
      },
    });
    const renewalQuote = makeQuote({
      id: 'q-11',
      quotationCode: 'QT-2026-12-000011',
      contactId: 'contact-kuber',
      caseId: 'case-2',
      renewalOfPolicyId: 'policy-6467',
      insurerName: 'HDFC Life Insurance Co.',
      totalPremium: 2672.46,
      createdAt: '2026-12-27T06:07:39.920Z',
      proposerDetails: {
        customerName: 'Kuber Dashhh',
        mobileNumber: '8979858225',
        proposalDate: '2026-12-27',
        leadSource: '',
        emailId: '',
        address: '',
        pincode: '',
        panNumber: '',
        relationshipManager: '',
      },
    });
    const otherCustomerQuote = makeQuote({
      id: 'q-12',
      quotationCode: 'QT-2026-12-000012',
      contactId: 'contact-other',
      caseId: 'case-3',
      registrationNumber: 'KA22AB1234',
      proposerDetails: {
        customerName: 'Another Customer',
        mobileNumber: '9988776655',
        proposalDate: '2026-12-27',
        leadSource: '',
        emailId: '',
        address: '',
        pincode: '',
        panNumber: '',
        relationshipManager: '',
      },
    });

    const grouped = groupMotorQuotesByCustomer([
      renewalQuote,
      earlierQuote,
      otherCustomerQuote,
    ]);

    expect(Object.keys(grouped)).toHaveLength(2);
    expect(grouped['CUSTOMER:contact-kuber']).toHaveLength(2);
    expect(grouped['CUSTOMER:contact-other']).toHaveLength(1);
  });

  it('falls back to normalized 10-digit mobile number when contactId is absent', () => {
    const q1 = makeQuote({
      id: 'q-a',
      caseId: 'case-a',
      contactId: null,
      proposerDetails: {
        customerName: 'Kuber',
        mobileNumber: '+91 89798-58225',
        proposalDate: '2026-12-24',
        leadSource: '',
        emailId: '',
        address: '',
        pincode: '',
        panNumber: '',
        relationshipManager: '',
      },
    });
    const q2 = makeQuote({
      id: 'q-b',
      caseId: 'case-b',
      contactId: undefined,
      proposerDetails: {
        customerName: 'Kuber',
        mobileNumber: '8979858225',
        proposalDate: '2026-12-27',
        leadSource: '',
        emailId: '',
        address: '',
        pincode: '',
        panNumber: '',
        relationshipManager: '',
      },
    });

    expect(getMotorQuoteCustomerGroupKey(q1)).toBe('MOBILE:8979858225');
    expect(getMotorQuoteCustomerGroupKey(q2)).toBe('MOBILE:8979858225');
    const grouped = groupMotorQuotesByCustomer([q1, q2]);
    expect(Object.keys(grouped)).toEqual(['MOBILE:8979858225']);
    expect(grouped['MOBILE:8979858225']).toHaveLength(2);
  });
});
