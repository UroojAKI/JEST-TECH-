import { BadRequestException, NotFoundException } from '@nestjs/common';
import {
  PolicyAddressResolverService,
  evaluateAddressEligibility,
} from './policy-address-resolver.service';
import { RenewalsController } from '../controllers/renewals.controller';
import { RenewalEngineService } from './renewal-engine.service';

describe('PolicyAddressResolverService (R-27 & R-28)', () => {
  const mockPrisma = {
    policy: {
      findUnique: jest.fn(),
      findMany: jest.fn(),
      findFirst: jest.fn(),
    },
    quotation: {
      findUnique: jest.fn(),
    },
  };

  let service: PolicyAddressResolverService;

  beforeEach(() => {
    jest.clearAllMocks();
    service = new PolicyAddressResolverService(mockPrisma as any);
  });

  describe('evaluateAddressEligibility (R-28)', () => {
    it('never fabricates missing city or state and marks incomplete addresses ineligible', () => {
      const result = evaluateAddressEligibility(
        {
          addressLine1: '12 MG Road, Bengaluru',
          pincode: '560001',
        },
        {
          isVerified: true,
          isCurrentCorrespondence: true,
        },
      );

      expect(result.isComplete).toBe(false);
      expect(result.isStructurallyValid).toBe(false);
      expect(result.postalEligible).toBe(false);
      expect(result.missingFields).toContain('city');
      expect(result.missingFields).toContain('state');
    });

    it('rejects invalid Indian PIN codes', () => {
      const result = evaluateAddressEligibility(
        {
          addressLine1: '12 MG Road',
          city: 'Bengaluru',
          state: 'Karnataka',
          pincode: '012345',
        },
        {
          isVerified: true,
          isCurrentCorrespondence: true,
        },
      );

      expect(result.isComplete).toBe(true);
      expect(result.isStructurallyValid).toBe(false);
      expect(result.postalEligible).toBe(false);
      expect(result.missingFields).toContain('pincode (valid 6-digit Indian PIN)');
    });

    it('distinguishes structurally valid unverified addresses from postal-eligible addresses', () => {
      const result = evaluateAddressEligibility(
        {
          addressLine1: '12 MG Road',
          city: 'Bengaluru',
          state: 'Karnataka',
          pincode: '560001',
        },
        {
          isVerified: false,
          isCurrentCorrespondence: false,
        },
      );

      expect(result.isComplete).toBe(true);
      expect(result.isStructurallyValid).toBe(true);
      expect(result.isVerified).toBe(false);
      expect(result.isCurrentCorrespondence).toBe(false);
      expect(result.postalEligible).toBe(false);
      expect(result.postalIneligibleReasons.length).toBeGreaterThanOrEqual(2);
    });

    it('marks complete, structurally valid, verified, current correspondence address with no derived fields as postalEligible', () => {
      const result = evaluateAddressEligibility(
        {
          addressLine1: '12 MG Road',
          city: 'Bengaluru',
          state: 'Karnataka',
          pincode: '560001',
        },
        {
          isVerified: true,
          isCurrentCorrespondence: true,
          derivedFields: [],
        },
      );

      expect(result.isComplete).toBe(true);
      expect(result.isStructurallyValid).toBe(true);
      expect(result.isVerified).toBe(true);
      expect(result.isCurrentCorrespondence).toBe(true);
      expect(result.postalEligible).toBe(true);
      expect(result.postalIneligibleReasons).toHaveLength(0);
    });

    it('blocks postal eligibility when fields were derived from unstructured parsing', () => {
      const result = evaluateAddressEligibility(
        {
          addressLine1: '12 MG Road',
          city: 'Bengaluru',
          state: 'Karnataka',
          pincode: '560001',
        },
        {
          isVerified: true,
          isCurrentCorrespondence: true,
          derivedFields: ['city', 'state'],
        },
      );

      expect(result.isStructurallyValid).toBe(true);
      expect(result.postalEligible).toBe(false);
      expect(result.postalIneligibleReasons.some((r) => r.includes('derived/parsed'))).toBe(true);
    });
  });

  describe('resolvePolicyAddress / resolvePolicyAddressFromRecord (R-27)', () => {
    const issuedCapturedAt = new Date('2025-12-01T10:00:00.000Z');
    const basePolicy = {
      id: 'pol-1',
      policyNumber: 'POL-001',
      addressLine1: '101 Policy Snapshot St',
      addressLine2: 'Indiranagar',
      city: 'Bengaluru',
      state: 'Karnataka',
      pincode: '560038',
      country: 'India',
      addressSource: 'EXPLICIT_POLICY_INPUT',
      addressCapturedAt: issuedCapturedAt,
      addressSnapshot: {
        addressLine1: '101 Policy Snapshot St',
        city: 'Bengaluru',
        state: 'Karnataka',
        pincode: '560038',
      },
      customer: {
        addressLine1: '999 Edited Profile St',
        city: 'Mysuru',
        state: 'Karnataka',
        pincode: '570001',
      },
      contact: {
        address: '888 Old Contact St',
        city: 'Hubli',
        state: 'Karnataka',
        pincode: '580020',
      },
    };

    it('prefers issued Policy address snapshot and does not allow profile edits to silently overwrite it', async () => {
      mockPrisma.policy.findUnique.mockResolvedValue(basePolicy);

      const result = await service.resolvePolicyAddress('pol-1');

      expect(result.addressSource).toBe('POLICY_SNAPSHOT');
      expect(result.correspondenceType).toBe('POLICY_ISSUANCE_SNAPSHOT');
      expect(result.address.addressLine1).toBe('101 Policy Snapshot St');
      expect(result.address.city).toBe('Bengaluru');
      expect(result.address.pincode).toBe('560038');
      expect(result.isComplete).toBe(true);
      expect(result.isStructurallyValid).toBe(true);
      expect(result.isVerified).toBe(true);
      expect(result.postalEligible).toBe(true);
      expect(result.issuedPolicySnapshotPreserved).toBe(true);
      expect(result.issuedPolicySnapshot?.address.addressLine1).toBe('101 Policy Snapshot St');
      // Original policy object must remain unmutated
      expect(basePolicy.addressLine1).toBe('101 Policy Snapshot St');
    });

    it('surfaces an explicitly verified newer correspondence update while preserving the issued Policy snapshot', () => {
      const updateVerifiedAt = new Date('2026-06-15T12:00:00.000Z');
      const result = service.resolvePolicyAddressFromRecord(basePolicy, {
        verified: true,
        source: 'CUSTOMER_KYC_UPDATE',
        verifiedAt: updateVerifiedAt,
        address: {
          addressLine1: '202 New Verified Ave',
          city: 'Pune',
          state: 'Maharashtra',
          pincode: '411001',
        },
      });

      expect(result.addressSource).toBe('VERIFIED_CORRESPONDENCE_UPDATE');
      expect(result.correspondenceType).toBe('VERIFIED_UPDATE');
      expect(result.address.addressLine1).toBe('202 New Verified Ave');
      expect(result.address.city).toBe('Pune');
      expect(result.postalEligible).toBe(true);
      expect(result.verificationMetadata).toEqual({
        verified: true,
        source: 'CUSTOMER_KYC_UPDATE',
        verifiedAt: updateVerifiedAt,
      });
      expect(result.issuedPolicySnapshotPreserved).toBe(true);
      expect(result.issuedPolicySnapshot?.address.addressLine1).toBe('101 Policy Snapshot St');
      expect(result.issuedPolicySnapshot?.capturedAt).toEqual(issuedCapturedAt);
    });

    it('ignores unverified or stale correspondence updates and preserves the issued Policy snapshot', () => {
      const unverifiedRes = service.resolvePolicyAddressFromRecord(basePolicy, {
        verified: false,
        source: 'WEB_FORM',
        verifiedAt: new Date('2026-06-15T12:00:00.000Z'),
        address: {
          addressLine1: '303 Unverified Rd',
          city: 'Delhi',
          state: 'Delhi',
          pincode: '110001',
        },
      });
      expect(unverifiedRes.addressSource).toBe('POLICY_SNAPSHOT');
      expect(unverifiedRes.address.addressLine1).toBe('101 Policy Snapshot St');
      expect(unverifiedRes.postalIneligibleReasons.some((r) => r.includes('unverified'))).toBe(true);

      const staleRes = service.resolvePolicyAddressFromRecord(basePolicy, {
        verified: true,
        source: 'OLD_KYC',
        verifiedAt: new Date('2025-01-01T00:00:00.000Z'),
        address: {
          addressLine1: '404 Stale Rd',
          city: 'Chennai',
          state: 'Tamil Nadu',
          pincode: '600001',
        },
      });
      expect(staleRes.addressSource).toBe('POLICY_SNAPSHOT');
      expect(staleRes.address.addressLine1).toBe('101 Policy Snapshot St');
      expect(staleRes.postalIneligibleReasons.some((r) => r.includes('predates'))).toBe(true);
    });

    it('falls back to linked profile when no Policy snapshot exists, marked unverified and NOT postalEligible', () => {
      const policyWithoutSnapshot = {
        id: 'pol-2',
        policyNumber: 'POL-002',
        addressLine1: null,
        city: null,
        state: null,
        pincode: null,
        addressSnapshot: null,
        customer: {
          addressLine1: '500 Profile Lane',
          city: 'Bengaluru',
          state: 'Karnataka',
          pincode: '560001',
        },
        contact: null,
      };

      const result = service.resolvePolicyAddressFromRecord(policyWithoutSnapshot);

      expect(result.addressSource).toBe('CUSTOMER_PROFILE');
      expect(result.correspondenceType).toBe('PROFILE_FALLBACK');
      expect(result.isComplete).toBe(true);
      expect(result.isStructurallyValid).toBe(true);
      expect(result.isVerified).toBe(false);
      expect(result.isCurrentCorrespondence).toBe(false);
      expect(result.postalEligible).toBe(false);
      expect(result.issuedPolicySnapshotPreserved).toBe(false);
    });

    it('keeps an incomplete Policy snapshot preserved instead of silently mixing in profile or fabricating state=city', () => {
      const incompleteSnapshotPolicy = {
        id: 'pol-3',
        policyNumber: 'POL-003',
        addressLine1: '77 Incomplete Snapshot Rd',
        city: 'Bengaluru',
        state: null,
        pincode: '560001',
        addressSource: 'EXPLICIT_POLICY_INPUT',
        addressCapturedAt: new Date('2025-12-01T00:00:00.000Z'),
        customer: {
          addressLine1: '999 Profile Rd',
          city: 'Pune',
          state: 'Maharashtra',
          pincode: '411001',
        },
      };

      const result = service.resolvePolicyAddressFromRecord(incompleteSnapshotPolicy);

      expect(result.addressSource).toBe('POLICY_SNAPSHOT');
      expect(result.address.state).toBe(''); // NOT copied from city or silently filled from profile
      expect(result.isComplete).toBe(false);
      expect(result.isStructurallyValid).toBe(false);
      expect(result.postalEligible).toBe(false);
      expect(result.missingFields).toContain('state');
      expect(result.issuedPolicySnapshotPreserved).toBe(true);
    });

    it('marks legacy snapshot without capture source or timestamp as unverified and ineligible', () => {
      const legacyPolicy = {
        id: 'pol-4',
        addressLine1: '55 Legacy St',
        city: 'Jaipur',
        state: 'Rajasthan',
        pincode: '302001',
        addressSource: null,
        addressCapturedAt: null,
      };

      const result = service.resolvePolicyAddressFromRecord(legacyPolicy);

      expect(result.addressSource).toBe('POLICY_SNAPSHOT');
      expect(result.isComplete).toBe(true);
      expect(result.isStructurallyValid).toBe(true);
      expect(result.isVerified).toBe(false);
      expect(result.postalEligible).toBe(false);
      expect(
        result.postalIneligibleReasons.some((r) => r.includes('lacks capture source/timestamp')),
      ).toBe(true);
    });

    it('throws BadRequestException when policyId does not exist', async () => {
      mockPrisma.policy.findUnique.mockResolvedValue(null);
      await expect(service.resolvePolicyAddress('missing')).rejects.toThrow(BadRequestException);
    });
  });

  describe('resolveAddress (quotation-stage, no fabricated city/state)', () => {
    it('does not fabricate city from addressLine1 or copy city into state', async () => {
      mockPrisma.quotation.findUnique.mockResolvedValue({
        id: 'quote-1',
        motorMetadata: {},
        contact: null,
      });

      const result = await service.resolveAddress('quote-1', {
        addressLine1: '12 MG Road, Bengaluru',
        pincode: '560001',
      });

      expect(result.address.city).toBe('');
      expect(result.address.state).toBe('');
      expect(result.isValid).toBe(false);
      expect(result.postalEligible).toBe(false);
      expect(result.missingFields).toContain('city');
      expect(result.missingFields).toContain('state');
    });

    it('flags unstructured string address parsing in derivedFields and disables postalEligible', async () => {
      mockPrisma.quotation.findUnique.mockResolvedValue({
        id: 'quote-2',
        motorMetadata: {},
        contact: null,
      });

      const result = await service.resolveAddress(
        'quote-2',
        '12 MG Road, Indiranagar, Bengaluru, Karnataka, 560038',
      );

      expect(result.derivedFields.length).toBeGreaterThan(0);
      expect(result.postalEligible).toBe(false);
    });
  });

  describe('Renewal workflow integration (R-27)', () => {
    it('surfaces addressResolution and postalNoticeReady accurately in RenewalEngineService.getRenewalQueue()', async () => {
      const mockQueue = { add: jest.fn() };
      const engine = new RenewalEngineService(mockPrisma as any, mockQueue as any, service);

      const expiry = new Date(Date.now() + 10 * 86400000);
      mockPrisma.policy.findMany.mockResolvedValue([
        {
          id: 'pol-verified',
          policyNumber: 'POL-V1',
          actualPolicyNumber: 'ACT-V1',
          status: 'ACTIVE',
          expiryDate: expiry,
          premiumAmount: 10000,
          insurerNameSnapshot: 'ICICI Lombard',
          productType: 'MOTOR',
          policyType: 'PACKAGE_COMPREHENSIVE',
          addressLine1: '101 Snapshot St',
          city: 'Bengaluru',
          state: 'Karnataka',
          pincode: '560038',
          addressSource: 'EXPLICIT_POLICY_INPUT',
          addressCapturedAt: new Date('2025-12-01T00:00:00.000Z'),
          contact: { firstName: 'Ravi', lastName: 'Kumar', phone: '9876543210' },
          claims: [],
          renewalTasks: [],
          renewals: [],
          renewalQuotes: [],
          vehicle: { registrationNumber: 'KA01AB1234', category: 'PRIVATE_CAR' },
        },
        {
          id: 'pol-fallback',
          policyNumber: 'POL-F1',
          actualPolicyNumber: 'ACT-F1',
          status: 'ACTIVE',
          expiryDate: expiry,
          premiumAmount: 10000,
          insurerNameSnapshot: 'ICICI Lombard',
          productType: 'MOTOR',
          policyType: 'PACKAGE_COMPREHENSIVE',
          contact: {
            firstName: 'Anita',
            lastName: 'Rao',
            phone: '9876543211',
            address: '99 Profile St',
            city: 'Mysuru',
            state: 'Karnataka',
            pincode: '570001',
          },
          claims: [],
          renewalTasks: [],
          renewals: [],
          renewalQuotes: [],
          vehicle: { registrationNumber: 'KA09XY9999', category: 'PRIVATE_CAR' },
        },
      ]);

      const result = await engine.getRenewalQueue(
        {
          userId: 'admin-1',
          roleType: 'ADMIN',
          companyId: 'co-1',
        } as any,
        { maxDays: 30 },
      );

      const verifiedItem = result.data.find((d: any) => d.id === 'pol-verified');
      const fallbackItem = result.data.find((d: any) => d.id === 'pol-fallback');

      expect(verifiedItem.addressResolution.addressSource).toBe('POLICY_SNAPSHOT');
      expect(verifiedItem.addressResolution.postalEligible).toBe(true);
      expect(verifiedItem.postalNoticeReady).toBe(true);

      expect(fallbackItem.addressResolution.addressSource).toBe('CONTACT_PROFILE');
      expect(fallbackItem.addressResolution.postalEligible).toBe(false);
      expect(fallbackItem.postalNoticeReady).toBe(false);
      expect(fallbackItem.missingPostalFields).toContain('customerAddressVerification');
    });

    it('enforces tenant scoping in RenewalsController.getRenewalPolicyAddress()', async () => {
      const mockScopeResolver = {
        resolveScopeFilter: jest.fn().mockReturnValue({ companyId: 'co-1' }),
      };
      const controller = new RenewalsController(
        mockPrisma as any,
        mockScopeResolver as any,
        {} as any,
        {} as any,
        {} as any,
        service,
      );

      mockPrisma.policy.findFirst.mockResolvedValueOnce(null);

      await expect(
        controller.getRenewalPolicyAddress('pol-other-tenant', {
          userId: 'agent-1',
          companyId: 'co-1',
        } as any),
      ).rejects.toThrow(NotFoundException);

      expect(mockPrisma.policy.findFirst).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            AND: expect.arrayContaining([
              expect.objectContaining({ companyId: 'co-1' }),
            ]),
          }),
        }),
      );
    });
  });
});
