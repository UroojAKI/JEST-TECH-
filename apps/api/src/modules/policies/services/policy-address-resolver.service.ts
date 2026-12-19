import { Injectable, BadRequestException } from '@nestjs/common';
import { PrismaService } from '../../../database/prisma.service';
import { PolicyAddressDto } from '../dto/policy-address.dto';

export type PolicyAddressSource =
  | 'POLICY_SNAPSHOT'
  | 'VERIFIED_CORRESPONDENCE_UPDATE'
  | 'EXPLICIT_POLICY_INPUT'
  | 'QUOTATION_SNAPSHOT'
  | 'CUSTOMER_PROFILE'
  | 'CONTACT_PROFILE'
  | 'CASE_SNAPSHOT'
  | 'FALLBACK';

export type CorrespondenceAddressType =
  | 'POLICY_ISSUANCE_SNAPSHOT'
  | 'VERIFIED_UPDATE'
  | 'PROFILE_FALLBACK'
  | 'UNRESOLVED';

export interface VerifiedCorrespondenceAddressUpdate {
  address: Partial<PolicyAddressDto>;
  source: string;
  verifiedAt: Date | string;
  verified: boolean;
}

export interface PolicyAddressEvaluation {
  isComplete: boolean;
  isStructurallyValid: boolean;
  isVerified: boolean;
  isCurrentCorrespondence: boolean;
  postalEligible: boolean;
  missingFields: string[];
  derivedFields: string[];
  postalIneligibleReasons: string[];
}

export interface AddressResolutionResult extends PolicyAddressEvaluation {
  address: PolicyAddressDto;
  addressSource: PolicyAddressSource;
  addressCapturedAt: Date | null;
  isValid: boolean;
  correspondenceType: CorrespondenceAddressType;
  issuedPolicySnapshotPreserved: boolean;
  issuedPolicySnapshot: {
    address: Partial<PolicyAddressDto>;
    source: string | null;
    capturedAt: Date | null;
  } | null;
  verificationMetadata: {
    verified: boolean;
    source: string | null;
    verifiedAt: Date | null;
  } | null;
}

const INDIAN_PINCODE_REGEX = /^[1-9][0-9]{5}$/;

const VERIFIED_ISSUANCE_SOURCES = new Set<string>([
  'POLICY_SNAPSHOT',
  'VERIFIED_CORRESPONDENCE_UPDATE',
  'EXPLICIT_POLICY_INPUT',
  'QUOTATION_SNAPSHOT',
  'CASE_SNAPSHOT',
]);

function cleanString(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function cleanPincode(value: unknown): string | undefined {
  if (value === undefined || value === null) return undefined;
  const digits = String(value).replace(/\D/g, '').trim();
  return digits.length > 0 ? digits : undefined;
}

function parseValidDate(value: unknown): Date | null {
  if (!value) return null;
  const d = value instanceof Date ? value : new Date(value as string | number);
  return Number.isNaN(d.getTime()) ? null : d;
}

function extractSnapshotAddress(raw: Record<string, any> | null | undefined): Partial<PolicyAddressDto> {
  if (!raw || typeof raw !== 'object') return {};
  return {
    addressLine1: cleanString(raw.addressLine1 ?? raw.address ?? raw.communicationAddress),
    addressLine2: cleanString(raw.addressLine2),
    landmark: cleanString(raw.landmark),
    locality: cleanString(raw.locality),
    city: cleanString(raw.city),
    district: cleanString(raw.district),
    state: cleanString(raw.state),
    stateCode: cleanString(raw.stateCode),
    pincode: cleanPincode(raw.pincode ?? raw.pinCode),
    country: cleanString(raw.country),
  };
}

function mergePreferDefined(
  primary: Partial<PolicyAddressDto>,
  secondary: Partial<PolicyAddressDto>,
): Partial<PolicyAddressDto> {
  return {
    addressLine1: primary.addressLine1 ?? secondary.addressLine1,
    addressLine2: primary.addressLine2 ?? secondary.addressLine2,
    landmark: primary.landmark ?? secondary.landmark,
    locality: primary.locality ?? secondary.locality,
    city: primary.city ?? secondary.city,
    district: primary.district ?? secondary.district,
    state: primary.state ?? secondary.state,
    stateCode: primary.stateCode ?? secondary.stateCode,
    pincode: primary.pincode ?? secondary.pincode,
    country: primary.country ?? secondary.country,
  };
}

function hasAnyCoreAddressField(addr: Partial<PolicyAddressDto>): boolean {
  return Boolean(addr.addressLine1 || addr.city || addr.state || addr.pincode);
}

function buildNormalizedAddress(addr: Partial<PolicyAddressDto>): PolicyAddressDto {
  return {
    addressLine1: addr.addressLine1 || '',
    addressLine2: addr.addressLine2,
    landmark: addr.landmark,
    locality: addr.locality,
    city: addr.city || '',
    district: addr.district,
    state: addr.state || '',
    stateCode: addr.stateCode,
    pincode: addr.pincode || '',
    country: addr.country || 'India',
  };
}

/**
 * Pure R-28 validator separating completeness, structural validity,
 * verification status, current correspondence status, and postal dispatch eligibility.
 * Never fabricates or derives missing city/state fields.
 */
export function evaluateAddressEligibility(
  addr: Partial<PolicyAddressDto>,
  options: {
    isVerified: boolean;
    isCurrentCorrespondence: boolean;
    derivedFields?: string[];
    additionalIneligibleReasons?: string[];
  },
): PolicyAddressEvaluation {
  const derivedFields = Array.from(new Set(options.derivedFields || []));
  const missingFields: string[] = [];
  const postalIneligibleReasons: string[] = [...(options.additionalIneligibleReasons || [])];

  const line1 = cleanString(addr.addressLine1);
  const city = cleanString(addr.city);
  const state = cleanString(addr.state);
  const pincode = cleanPincode(addr.pincode);

  // Completeness check (all mandatory postal fields present)
  const isComplete = Boolean(line1 && city && state && pincode);

  if (!line1 || line1.length < 3) {
    missingFields.push('addressLine1 (minimum 3 characters)');
  }
  if (!city || city.length < 2) {
    missingFields.push('city');
  }
  if (!state || state.length < 2) {
    missingFields.push('state');
  }
  if (!pincode || !INDIAN_PINCODE_REGEX.test(pincode)) {
    missingFields.push('pincode (valid 6-digit Indian PIN)');
  }

  const isStructurallyValid = missingFields.length === 0;

  if (!isComplete) {
    postalIneligibleReasons.push('Address is incomplete; all mandatory fields (addressLine1, city, state, pincode) are required');
  } else if (!isStructurallyValid) {
    postalIneligibleReasons.push(`Address failed structural validation: ${missingFields.join(', ')}`);
  }

  if (derivedFields.length > 0) {
    postalIneligibleReasons.push(
      `Address contains derived/parsed fields that must be explicitly confirmed: ${derivedFields.join(', ')}`,
    );
  }

  if (!options.isVerified) {
    postalIneligibleReasons.push('Address is not explicitly verified for postal dispatch');
  }

  if (!options.isCurrentCorrespondence) {
    postalIneligibleReasons.push('Address is not established as the current correspondence address');
  }

  const postalEligible =
    isComplete &&
    isStructurallyValid &&
    options.isVerified &&
    options.isCurrentCorrespondence &&
    derivedFields.length === 0;

  return {
    isComplete,
    isStructurallyValid,
    isVerified: options.isVerified,
    isCurrentCorrespondence: options.isCurrentCorrespondence,
    postalEligible,
    missingFields,
    derivedFields,
    postalIneligibleReasons: Array.from(new Set(postalIneligibleReasons)),
  };
}

@Injectable()
export class PolicyAddressResolverService {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Authoritative pure resolver for policy/renewal address resolution (R-27 & R-28).
   * Strict precedence without mutating the historical Policy issuance snapshot:
   *   1. Issued Policy address snapshot (columns + addressSnapshot JSON).
   *      Profile edits NEVER silently overwrite an issuance snapshot.
   *   2. Explicitly verified correspondence update (with verified=true, source, and verifiedAt
   *      at or after the issuance snapshot timestamp when a snapshot exists), surfaced as
   *      current correspondence while preserving issuedPolicySnapshot metadata.
   *   3. Unverified fallback from linked profile (Customer -> Contact.customer -> Contact ->
   *      Quotation metadata -> LifeCase snapshot), explicitly flagged as isVerified=false,
   *      postalEligible=false.
   */
  static resolvePolicyAddressFromRecord(
    policy: any,
    verifiedUpdate?: VerifiedCorrespondenceAddressUpdate,
  ): AddressResolutionResult {
    const columnAddr = extractSnapshotAddress(policy);
    const jsonSnapshotAddr = extractSnapshotAddress(policy?.addressSnapshot);
    const snapshotAddr = mergePreferDefined(columnAddr, jsonSnapshotAddr);
    const hasPolicySnapshot = hasAnyCoreAddressField(snapshotAddr);
    const snapshotSource = cleanString(policy?.addressSource) || null;
    const snapshotCapturedAt = parseValidDate(policy?.addressCapturedAt);

    const issuedPolicySnapshot = hasPolicySnapshot
      ? {
          address: snapshotAddr,
          source: snapshotSource,
          capturedAt: snapshotCapturedAt,
        }
      : null;

    const additionalIneligibleReasons: string[] = [];

    // Evaluate explicit verified correspondence update (must carry verified=true, source, verifiedAt)
    let validVerifiedUpdate: {
      address: Partial<PolicyAddressDto>;
      source: string;
      verifiedAt: Date;
    } | null = null;

    if (verifiedUpdate) {
      const updateAddr = extractSnapshotAddress(verifiedUpdate.address);
      const updateSource = cleanString(verifiedUpdate.source);
      const updateVerifiedAt = parseValidDate(verifiedUpdate.verifiedAt);

      if (!verifiedUpdate.verified) {
        additionalIneligibleReasons.push('Provided address update is unverified and was ignored');
      } else if (!updateSource || !updateVerifiedAt || !hasAnyCoreAddressField(updateAddr)) {
        additionalIneligibleReasons.push(
          'Verified correspondence update requires source, verifiedAt timestamp, and address fields',
        );
      } else if (
        snapshotCapturedAt &&
        updateVerifiedAt.getTime() < snapshotCapturedAt.getTime()
      ) {
        additionalIneligibleReasons.push(
          'Correspondence update predates issued policy address snapshot; issued snapshot preserved',
        );
      } else {
        validVerifiedUpdate = {
          address: updateAddr,
          source: updateSource,
          verifiedAt: updateVerifiedAt,
        };
      }
    }

    // Precedence 2 (when explicitly verified and not older than the issuance snapshot):
    // Surface as current correspondence address while preserving issuedPolicySnapshot unchanged.
    if (validVerifiedUpdate) {
      const evalRes = evaluateAddressEligibility(validVerifiedUpdate.address, {
        isVerified: true,
        isCurrentCorrespondence: true,
        additionalIneligibleReasons,
      });

      return {
        address: buildNormalizedAddress(validVerifiedUpdate.address),
        addressSource: 'VERIFIED_CORRESPONDENCE_UPDATE',
        addressCapturedAt: validVerifiedUpdate.verifiedAt,
        isValid: evalRes.isStructurallyValid,
        ...evalRes,
        correspondenceType: 'VERIFIED_UPDATE',
        issuedPolicySnapshotPreserved: hasPolicySnapshot,
        issuedPolicySnapshot,
        verificationMetadata: {
          verified: true,
          source: validVerifiedUpdate.source,
          verifiedAt: validVerifiedUpdate.verifiedAt,
        },
      };
    }

    // Precedence 1: Issued Policy address snapshot (never silently overwritten by profile edits)
    if (hasPolicySnapshot) {
      const snapshotIsVerified =
        Boolean(snapshotCapturedAt) ||
        Boolean(snapshotSource && VERIFIED_ISSUANCE_SOURCES.has(snapshotSource.toUpperCase()));

      if (!snapshotIsVerified) {
        additionalIneligibleReasons.push(
          'Policy address snapshot lacks capture source/timestamp verification',
        );
      }

      const evalRes = evaluateAddressEligibility(snapshotAddr, {
        isVerified: snapshotIsVerified,
        isCurrentCorrespondence: snapshotIsVerified,
        additionalIneligibleReasons,
      });

      return {
        address: buildNormalizedAddress(snapshotAddr),
        addressSource: 'POLICY_SNAPSHOT',
        addressCapturedAt: snapshotCapturedAt,
        isValid: evalRes.isStructurallyValid,
        ...evalRes,
        correspondenceType: 'POLICY_ISSUANCE_SNAPSHOT',
        issuedPolicySnapshotPreserved: true,
        issuedPolicySnapshot,
        verificationMetadata: {
          verified: snapshotIsVerified,
          source: snapshotSource,
          verifiedAt: snapshotCapturedAt,
        },
      };
    }

    // Precedence 3: Read-only fallback from linked profile records (unverified; never postal-eligible without verification)
    const directCustomer = policy?.customer;
    const contact = policy?.contact;
    const migratedCustomer = contact?.customer;
    const quotation = policy?.quotation;
    const quoteMeta = (quotation?.motorMetadata as Record<string, any>) || {};
    const proposer = quoteMeta.proposerDetails || quotation?.proposerDetails || {};
    const healthMeta = (quotation?.healthMetadata as Record<string, any>) || {};
    const lifeCaseAddr = quotation?.lifeCase?.addressSnapshot as Record<string, any> | undefined;

    let fallbackAddr: Partial<PolicyAddressDto> = {};
    let fallbackSource: PolicyAddressSource = 'FALLBACK';

    const candidates: Array<{ source: PolicyAddressSource; addr: Partial<PolicyAddressDto> }> = [
      { source: 'CUSTOMER_PROFILE', addr: extractSnapshotAddress(directCustomer) },
      { source: 'CUSTOMER_PROFILE', addr: extractSnapshotAddress(migratedCustomer) },
      { source: 'CONTACT_PROFILE', addr: extractSnapshotAddress(contact) },
      {
        source: 'QUOTATION_SNAPSHOT',
        addr: mergePreferDefined(
          extractSnapshotAddress(proposer),
          extractSnapshotAddress(healthMeta),
        ),
      },
      { source: 'CASE_SNAPSHOT', addr: extractSnapshotAddress(lifeCaseAddr) },
    ];

    for (const candidate of candidates) {
      if (hasAnyCoreAddressField(candidate.addr)) {
        fallbackAddr = candidate.addr;
        fallbackSource = candidate.source;
        break;
      }
    }

    if (fallbackSource !== 'FALLBACK') {
      additionalIneligibleReasons.push(
        'No issued policy address snapshot found; address resolved from unverified linked profile fallback',
      );
      const evalRes = evaluateAddressEligibility(fallbackAddr, {
        isVerified: false,
        isCurrentCorrespondence: false,
        additionalIneligibleReasons,
      });

      return {
        address: buildNormalizedAddress(fallbackAddr),
        addressSource: fallbackSource,
        addressCapturedAt: null,
        isValid: evalRes.isStructurallyValid,
        ...evalRes,
        correspondenceType: 'PROFILE_FALLBACK',
        issuedPolicySnapshotPreserved: false,
        issuedPolicySnapshot: null,
        verificationMetadata: {
          verified: false,
          source: fallbackSource,
          verifiedAt: null,
        },
      };
    }

    const evalRes = evaluateAddressEligibility(
      {},
      {
        isVerified: false,
        isCurrentCorrespondence: false,
        additionalIneligibleReasons: [
          ...additionalIneligibleReasons,
          'No policy address snapshot, verified update, or profile address available',
        ],
      },
    );

    return {
      address: buildNormalizedAddress({}),
      addressSource: 'FALLBACK',
      addressCapturedAt: null,
      isValid: false,
      ...evalRes,
      correspondenceType: 'UNRESOLVED',
      issuedPolicySnapshotPreserved: false,
      issuedPolicySnapshot: null,
      verificationMetadata: null,
    };
  }

  /**
   * Instance delegate for DI consumers (e.g. RenewalEngineService, RenewalsController)
   * so there is one authoritative resolver implementation with zero duplication.
   */
  resolvePolicyAddressFromRecord(
    policy: any,
    verifiedUpdate?: VerifiedCorrespondenceAddressUpdate,
  ): AddressResolutionResult {
    return PolicyAddressResolverService.resolvePolicyAddressFromRecord(policy, verifiedUpdate);
  }

  /**
   * Resolves address by Policy ID directly from the database (R-27).
   */
  async resolvePolicyAddress(
    policyId: string,
    verifiedUpdate?: VerifiedCorrespondenceAddressUpdate,
  ): Promise<AddressResolutionResult> {
    const policy = await this.prisma.policy.findUnique({
      where: { id: policyId },
      include: {
        contact: {
          include: {
            customer: true,
          },
        },
        customer: true,
        quotation: {
          include: {
            lifeCase: true,
          },
        },
      },
    });

    if (!policy) {
      throw new BadRequestException(`Policy ${policyId} not found`);
    }

    return PolicyAddressResolverService.resolvePolicyAddressFromRecord(policy, verifiedUpdate);
  }

  /**
   * Resolves structured customer address for quotation-to-policy issuance.
   * Preserves existing issuance precedence without fabricating missing city/state values.
   */
  async resolveAddress(
    quotationId: string,
    explicitAddressDto?: Partial<PolicyAddressDto> | string,
  ): Promise<AddressResolutionResult> {
    const quotation = await this.prisma.quotation.findUnique({
      where: { id: quotationId },
      include: {
        contact: {
          include: {
            customer: true,
          },
        },
        lifeCase: true,
      },
    });

    if (!quotation) {
      throw new BadRequestException(`Quotation ${quotationId} not found`);
    }

    const capturedAt = new Date();
    let resolved: Partial<PolicyAddressDto> = {};
    let source: PolicyAddressSource = 'FALLBACK';
    const derivedFields: string[] = [];

    // 1. Explicit policy-stage input
    if (explicitAddressDto) {
      if (typeof explicitAddressDto === 'string' && explicitAddressDto.trim()) {
        const parsed = this.parseUnstructuredAddress(explicitAddressDto.trim());
        resolved = parsed.address;
        derivedFields.push(...parsed.derivedFields);
        source = 'EXPLICIT_POLICY_INPUT';
      } else if (
        typeof explicitAddressDto === 'object' &&
        Object.keys(explicitAddressDto).length > 0
      ) {
        resolved = { ...explicitAddressDto };
        if (resolved.pincode !== undefined) {
          resolved.pincode = cleanPincode(resolved.pincode);
        }
        source = 'EXPLICIT_POLICY_INPUT';
      }
    }

    // 2. Accepted quotation address snapshot or metadata
    const quoteMeta = (quotation.motorMetadata as any) || {};
    const proposer = quoteMeta.proposerDetails || (quotation as any).proposerDetails || {};
    const healthMeta = (quotation as any).healthMetadata || {};

    if (!this.isComplete(resolved)) {
      const quoteAddr =
        proposer.addressLine1 ||
        proposer.communicationAddress ||
        proposer.address ||
        healthMeta.communicationAddress ||
        healthMeta.address;

      const quotePincode =
        proposer.pincode ||
        proposer.pinCode ||
        healthMeta.pincode ||
        healthMeta.pinCode;

      const quoteCity = proposer.city || healthMeta.city;
      const quoteState = proposer.state || healthMeta.state;

      if (quoteAddr || quotePincode) {
        if (!resolved.addressLine1 && quoteAddr) {
          resolved.addressLine1 = String(quoteAddr).trim();
        }
        if (!resolved.pincode && quotePincode) {
          resolved.pincode = cleanPincode(quotePincode);
        }
        if (!resolved.city && quoteCity) {
          resolved.city = String(quoteCity).trim();
        }
        if (!resolved.state && quoteState) {
          resolved.state = String(quoteState).trim();
        }
        if (source === 'FALLBACK') source = 'QUOTATION_SNAPSHOT';
      }
    }

    // 2b. Life Proposal Case Address Snapshot
    const lifeCaseAddr = (quotation as any).lifeCase?.addressSnapshot as any;
    if (lifeCaseAddr && !this.isComplete(resolved)) {
      if (!resolved.addressLine1 && (lifeCaseAddr.addressLine1 || lifeCaseAddr.address)) {
        resolved.addressLine1 = String(lifeCaseAddr.addressLine1 || lifeCaseAddr.address).trim();
      }
      if (!resolved.addressLine2 && lifeCaseAddr.addressLine2) {
        resolved.addressLine2 = String(lifeCaseAddr.addressLine2).trim();
      }
      if (!resolved.city && lifeCaseAddr.city) {
        resolved.city = String(lifeCaseAddr.city).trim();
      }
      if (!resolved.state && lifeCaseAddr.state) {
        resolved.state = String(lifeCaseAddr.state).trim();
      }
      if (!resolved.pincode && lifeCaseAddr.pincode) {
        resolved.pincode = cleanPincode(lifeCaseAddr.pincode);
      }
      if (source === 'FALLBACK') source = 'QUOTATION_SNAPSHOT';
    }

    // 3. Linked Customer Profile
    const contact = quotation.contact as any;
    const customer = contact?.customer;
    if (customer && !this.isComplete(resolved)) {
      if (!resolved.addressLine1 && customer.addressLine1) {
        resolved.addressLine1 = customer.addressLine1.trim();
      }
      if (!resolved.addressLine2 && customer.addressLine2) {
        resolved.addressLine2 = customer.addressLine2.trim();
      }
      if (!resolved.city && customer.city) {
        resolved.city = customer.city.trim();
      }
      if (!resolved.state && customer.state) {
        resolved.state = customer.state.trim();
      }
      if (!resolved.pincode && customer.pincode) {
        resolved.pincode = cleanPincode(customer.pincode);
      }
      if (source === 'FALLBACK') source = 'CUSTOMER_PROFILE';
    }

    // 4. Linked Contact Profile
    if (contact && !this.isComplete(resolved)) {
      if (!resolved.addressLine1 && contact.address) {
        resolved.addressLine1 = contact.address.trim();
      }
      if (!resolved.city && contact.city) {
        resolved.city = contact.city.trim();
      }
      if (!resolved.state && contact.state) {
        resolved.state = contact.state.trim();
      }
      if (!resolved.pincode && contact.pincode) {
        resolved.pincode = cleanPincode(contact.pincode);
      }
      if (source === 'FALLBACK') source = 'CONTACT_PROFILE';
    }

    if (!resolved.country) resolved.country = 'India';

    // R-28 FIX: Do NOT fabricate missing city from addressLine1 or copy city into state.
    const isVerified =
      source === 'EXPLICIT_POLICY_INPUT' && derivedFields.length === 0;
    const evalRes = evaluateAddressEligibility(resolved, {
      isVerified,
      isCurrentCorrespondence: isVerified,
      derivedFields,
      additionalIneligibleReasons:
        !isVerified && derivedFields.length === 0 && source !== 'FALLBACK'
          ? [`Address sourced from ${source}; explicit verification required before postal dispatch`]
          : [],
    });

    return {
      address: buildNormalizedAddress(resolved),
      addressSource: source,
      addressCapturedAt: capturedAt,
      isValid: evalRes.isStructurallyValid,
      ...evalRes,
      correspondenceType:
        source === 'EXPLICIT_POLICY_INPUT'
          ? 'POLICY_ISSUANCE_SNAPSHOT'
          : source === 'FALLBACK'
            ? 'UNRESOLVED'
            : 'PROFILE_FALLBACK',
      issuedPolicySnapshotPreserved: false,
      issuedPolicySnapshot: null,
      verificationMetadata: {
        verified: isVerified,
        source,
        verifiedAt: isVerified ? capturedAt : null,
      },
    };
  }

  private isComplete(addr: Partial<PolicyAddressDto>): boolean {
    const pincode = cleanPincode(addr.pincode);
    return Boolean(
      cleanString(addr.addressLine1) &&
        cleanString(addr.city) &&
        cleanString(addr.state) &&
        pincode &&
        INDIAN_PINCODE_REGEX.test(pincode),
    );
  }

  private parseUnstructuredAddress(raw: string): {
    address: Partial<PolicyAddressDto>;
    derivedFields: string[];
  } {
    const derivedFields: string[] = [];
    const pinMatch = raw.match(/\b([1-9][0-9]{5})\b/);
    const pincode = pinMatch ? pinMatch[1] : undefined;
    if (pincode) derivedFields.push('pincode');

    const parts = raw
      .split(',')
      .map((p) => p.trim())
      .filter(Boolean);
    const addressLine1 = parts[0] || raw;
    if (parts.length > 1) derivedFields.push('addressLine1');
    const city =
      parts.length > 2 ? parts[parts.length - 2] : parts.length > 1 ? parts[1] : undefined;
    if (city) derivedFields.push('city');
    const state = parts.length > 3 ? parts[parts.length - 1] : undefined;
    if (state) derivedFields.push('state');

    return {
      address: {
        addressLine1,
        city,
        state,
        pincode,
        country: 'India',
      },
      derivedFields,
    };
  }
}
