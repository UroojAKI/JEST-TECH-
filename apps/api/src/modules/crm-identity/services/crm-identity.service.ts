import {
  Injectable,
  InternalServerErrorException,
  ConflictException,
  BadRequestException,
  ForbiddenException,
  Logger,
} from '@nestjs/common';
import { PrismaService } from '../../../database/prisma.service';
import { Prisma } from '@prisma/client';
import {
  arePersonNamesCompatible,
  isPlaceholderPersonName,
} from '../../../common/utils/identity-name.util';
import {
  IdentityMatch,
  ResolveIdentityParams,
  EnsureIdentityParams,
} from '../interfaces/identity-resolution.interface';

@Injectable()
export class CrmIdentityService {
  private readonly logger = new Logger(CrmIdentityService.name);

  constructor(private readonly prisma: PrismaService) {}

  /**
   * Normalizes an email address (trims and converts to lowercase).
   */
  normalizeEmail(email?: string | null): string | null {
    if (!email) return null;
    const trimmed = email.trim().toLowerCase();
    return trimmed.length > 0 ? trimmed : null;
  }

  /**
   * Normalizes a phone number for Indian & international formats.
   * - Strict Indian mobile format: exactly 10 digits starting with 6-9 (/^[6-9]\d{9}$/).
   *   Handles +91, 91, or leading 0 prefix.
   * - E.164 international format: + followed by 7-15 digits (/^\+[1-9]\d{6,14}$/).
   * Returns normalized string (10 digits for Indian numbers, +E.164 for international) or null for invalid.
   */
  normalizePhone(phone?: string | null): string | null {
    if (!phone) return null;
    const trimmed = phone.trim();
    if (!trimmed) return null;

    // Check if international E.164 (starts with '+')
    if (trimmed.startsWith('+')) {
      const digitsOnly = trimmed.slice(1).replace(/\D/g, '');
      // If it starts with +91 (India)
      if (digitsOnly.startsWith('91') && digitsOnly.length === 12) {
        const tenDigits = digitsOnly.slice(2);
        if (/^[6-9]\d{9}$/.test(tenDigits)) {
          return tenDigits;
        }
        return null;
      }
      // General E.164 check: + followed by 7 to 15 digits
      const e164 = `+${digitsOnly}`;
      if (/^\+[1-9]\d{6,14}$/.test(e164)) {
        return e164;
      }
      return null;
    }

    // Non-+ format: strip non-digits
    let digits = trimmed.replace(/\D/g, '');
    if (digits.startsWith('91') && digits.length === 12) {
      digits = digits.slice(2);
    } else if (digits.startsWith('0') && digits.length === 11) {
      digits = digits.slice(1);
    }

    // Strict 10-digit Indian mobile check
    if (/^[6-9]\d{9}$/.test(digits)) {
      return digits;
    }

    return null;
  }

  /**
   * Returns exact query match variants for normalized phone numbers to support
   * legacy records stored with +91, 0, or space prefixes without using substring queries.
   */
  getPhoneVariants(normPhone: string): string[] {
    if (/^[6-9]\d{9}$/.test(normPhone)) {
      return [
        normPhone,
        `+91${normPhone}`,
        `+91 ${normPhone}`,
        `91${normPhone}`,
        `0${normPhone}`,
      ];
    }
    if (normPhone.startsWith('+')) {
      return [normPhone, normPhone.slice(1)];
    }
    return [normPhone];
  }

  /**
   * Retrieves summary of all vehicle assets associated with a contact or customer.
   */
  async getAssociatedVehicles(
    client: any,
    companyId: string,
    contactId?: string | null,
    customerId?: string | null,
  ): Promise<any[]> {
    if (!contactId && !customerId) return [];
    try {
      const orConditions: any[] = [];
      if (contactId) orConditions.push({ contactId });
      if (customerId) orConditions.push({ customerId });

      const vehicles = await client.vehicle.findMany({
        where: {
          companyId,
          deletedAt: null,
          OR: orConditions,
        },
        include: {
          policies: {
            where: {
              companyId,
              deletedAt: null,
            },
            select: {
              id: true,
              policyNumber: true,
              actualPolicyNumber: true,
              insurerNameSnapshot: true,
              status: true,
              expiryDate: true,
            },
            orderBy: { expiryDate: 'desc' },
            take: 1,
          },
          _count: {
            select: {
              quotations: true,
              policies: true,
            },
          },
        },
        orderBy: { createdAt: 'desc' },
      });

      return vehicles.map((v: any) => {
        const latestPolicy = v.policies?.[0];
        return {
          id: v.id,
          vehicleCode: v.vehicleCode,
          category: v.category,
          registrationNumber: v.registrationNumber,
          makeModel: v.makeModel,
          fuelType: v.fuelType,
          manufactureYearMonth: v.manufactureYearMonth,
          dateOfRegistration: v.dateOfRegistration,
          activePolicyStatus: latestPolicy?.status || undefined,
          activeInsurerName: latestPolicy?.insurerNameSnapshot || undefined,
          expiryDate: latestPolicy?.expiryDate ? latestPolicy.expiryDate.toISOString() : undefined,
          activePolicyNumber: latestPolicy?.actualPolicyNumber || latestPolicy?.policyNumber || undefined,
          quotationCount: v._count?.quotations ?? 0,
          policyCount: v._count?.policies ?? 0,
        };
      });
    } catch (err: any) {
      this.logger.error(`Associated vehicle/policy history lookup failed for company ${companyId}: ${err?.message || 'unknown error'}`);
      throw new InternalServerErrorException('Customer identity was matched, but associated vehicle and policy history could not be loaded. Please retry.');
    }
  }

  /**
   * Authoritative canonical identity resolution within the authenticated organization.
   * Enforces tenant isolation, exact matching, and never silently merges conflicting identities.
   */
  async resolveIdentity(
    params: ResolveIdentityParams,
    tx?: Prisma.TransactionClient,
  ): Promise<IdentityMatch> {
    const client = tx || this.prisma;
    const { companyId } = params;

    if (!companyId) {
      throw new BadRequestException('Company ID is required for identity resolution');
    }

    const normPhone = this.normalizePhone(params.phone);
    const normEmail = this.normalizeEmail(params.email);

    // 1. Direct Contact ID Resolution (cross-tenant verification)
    if (params.contactId) {
      const contact = await (client.contact as any).findUnique({
        where: { id: params.contactId },
        include: { customer: true },
      });
      if (contact) {
        if (contact.companyId !== companyId) {
          throw new ForbiddenException('Cross-tenant contact access is strictly forbidden');
        }
        if (!contact.deletedAt) {
          return {
            status: 'MATCH',
            contact,
            customer: contact.customer || null,
            matchedBy: 'CONTACT_ID',
            normalizedPhone: normPhone,
            normalizedEmail: normEmail,
            vehicles: await this.getAssociatedVehicles(client, companyId, contact.id, contact.customer?.id),
          };
        }
      }
    }

    // 2. Direct Customer ID Resolution (cross-tenant verification)
    if (params.customerId) {
      const customer = await (client.customer as any).findUnique({
        where: { id: params.customerId },
        include: { contact: true },
      });
      if (customer) {
        if (customer.companyId !== companyId) {
          throw new ForbiddenException('Cross-tenant customer access is strictly forbidden');
        }
        if (!customer.deletedAt) {
          return {
            status: 'MATCH',
            customer,
            contact: customer.contact || null,
            matchedBy: 'CUSTOMER_ID',
            normalizedPhone: normPhone,
            normalizedEmail: normEmail,
            vehicles: await this.getAssociatedVehicles(client, companyId, customer.contact?.id, customer.id),
          };
        }
      }
    }

    if (!normPhone && !normEmail) {
      return {
        status: 'NEW',
        normalizedPhone: null,
        normalizedEmail: null,
      };
    }

    // 3. Search Contacts with exact matching
    const contactOrConditions: Prisma.ContactWhereInput[] = [];
    if (normPhone) {
      const phoneVariants = this.getPhoneVariants(normPhone);
      contactOrConditions.push({ phone: { in: phoneVariants } });
      contactOrConditions.push({ alternatePhone: { in: phoneVariants } });
    }
    if (normEmail) {
      contactOrConditions.push({
        email: { equals: normEmail, mode: 'insensitive' as const },
      });
    }

    const matchingContacts = await client.contact.findMany({
      where: {
        companyId,
        deletedAt: null,
        OR: contactOrConditions,
      },
      include: { customer: true },
      take: 10,
    });

    // Detect Cross-Person Identity Ambiguity on Contacts
    if (matchingContacts.length > 0) {
      if (normPhone && normEmail) {
        const phoneMatches = matchingContacts.filter(
          (c) =>
            (c.phone && this.normalizePhone(c.phone) === normPhone) ||
            (c.alternatePhone && this.normalizePhone(c.alternatePhone) === normPhone),
        );
        const emailMatches = matchingContacts.filter(
          (c) => c.email && this.normalizeEmail(c.email) === normEmail,
        );

        // Different contacts matched phone vs email
        const differentPeople = phoneMatches.some((p) =>
          emailMatches.some((e) => e.id !== p.id),
        );
        if (differentPeople) {
          return {
            status: 'AMBIGUOUS',
            conflictReason: `Conflicting identity: Phone (${normPhone}) and Email (${normEmail}) belong to different existing contacts.`,
            normalizedPhone: normPhone,
            normalizedEmail: normEmail,
          };
        }

        // Contact matched phone, but has a different existing non-null email
        for (const p of phoneMatches) {
          const contactEmail = this.normalizeEmail(p.email);
          if (contactEmail && contactEmail !== normEmail) {
            return {
              status: 'AMBIGUOUS',
              conflictReason: `Conflicting identity: Contact with phone (${normPhone}) already exists with a different email (${contactEmail}).`,
              normalizedPhone: normPhone,
              normalizedEmail: normEmail,
            };
          }
        }

        // Contact matched email, but has a different existing non-null phone
        for (const e of emailMatches) {
          const contactPhone = this.normalizePhone(e.phone);
          if (contactPhone && contactPhone !== normPhone) {
            return {
              status: 'AMBIGUOUS',
              conflictReason: `Conflicting identity: Contact with email (${normEmail}) already exists with a different phone (${contactPhone}).`,
              normalizedPhone: normPhone,
              normalizedEmail: normEmail,
            };
          }
        }
      }

      let candidateContacts = matchingContacts;
      if (params.firstName && !this.isPlaceholderName(params.firstName, params.lastName)) {
        const nameMatches = matchingContacts.filter((c) =>
          this.isNameCompatible(c.firstName, c.lastName, params.firstName, params.lastName),
        );
        if (nameMatches.length === 1) {
          candidateContacts = nameMatches;
        } else if (nameMatches.length === 0) {
          return {
            status: 'NEW',
            normalizedPhone: normPhone,
            normalizedEmail: normEmail,
          };
        }
      }

      // Check if multiple distinct contacts match the same criteria
      const uniqueContactIds = new Set(candidateContacts.map((c) => c.id));
      if (uniqueContactIds.size > 1) {
        return {
          status: 'AMBIGUOUS',
          conflictReason: `Ambiguous identity: Multiple distinct contacts match the provided criteria (${normPhone || ''} ${normEmail || ''}).`.trim(),
          normalizedPhone: normPhone,
          normalizedEmail: normEmail,
        };
      }

      const primaryContact = candidateContacts[0];
      if (
        params.firstName &&
        !this.isPlaceholderName(params.firstName, params.lastName) &&
        !this.isNameCompatible(primaryContact.firstName, primaryContact.lastName, params.firstName, params.lastName)
      ) {
        return {
          status: 'NEW',
          normalizedPhone: normPhone,
          normalizedEmail: normEmail,
        };
      }
      const pMatch =
        (primaryContact.phone && this.normalizePhone(primaryContact.phone) === normPhone) ||
        (primaryContact.alternatePhone && this.normalizePhone(primaryContact.alternatePhone) === normPhone);
      const eMatch =
        primaryContact.email && this.normalizeEmail(primaryContact.email) === normEmail;

      let matchedBy: 'PHONE' | 'EMAIL' | 'BOTH' = 'PHONE';
      if (pMatch && eMatch) matchedBy = 'BOTH';
      else if (eMatch) matchedBy = 'EMAIL';

      let linkedCustomer = primaryContact.customer || null;
      if (!linkedCustomer) {
        const phoneVariants = normPhone ? this.getPhoneVariants(normPhone) : [];
        linkedCustomer = await client.customer.findFirst({
          where: {
            companyId,
            deletedAt: null,
            OR: [
              { contactId: primaryContact.id },
              ...(normPhone ? [{ mobile: { in: phoneVariants } }] : []),
              ...(normEmail
                ? [{ email: { equals: normEmail, mode: 'insensitive' as const } }]
                : []),
            ],
          },
        });
      }

      return {
        status: 'MATCH',
        contact: primaryContact,
        customer: linkedCustomer,
        matchedBy,
        normalizedPhone: normPhone,
        normalizedEmail: normEmail,
        vehicles: await this.getAssociatedVehicles(client, companyId, primaryContact.id, linkedCustomer?.id),
      };
    }

    // 4. Search Customers if contact was not found directly
    const customerOrConditions: Prisma.CustomerWhereInput[] = [];
    if (normPhone) {
      customerOrConditions.push({ mobile: { in: this.getPhoneVariants(normPhone) } });
    }
    if (normEmail) {
      customerOrConditions.push({
        email: { equals: normEmail, mode: 'insensitive' as const },
      });
    }

    const matchingCustomers = await client.customer.findMany({
      where: {
        companyId,
        deletedAt: null,
        OR: customerOrConditions,
      },
      include: { contact: true },
      take: 10,
    });

    if (matchingCustomers.length > 0) {
      if (normPhone && normEmail) {
        const phoneMatches = matchingCustomers.filter(
          (c) => c.mobile && this.normalizePhone(c.mobile) === normPhone,
        );
        const emailMatches = matchingCustomers.filter(
          (c) => c.email && this.normalizeEmail(c.email) === normEmail,
        );

        const differentCustomers = phoneMatches.some((p) =>
          emailMatches.some((e) => e.id !== p.id),
        );
        if (differentCustomers) {
          return {
            status: 'AMBIGUOUS',
            conflictReason: `Conflicting identity: Phone (${normPhone}) and Email (${normEmail}) belong to different existing customers.`,
            normalizedPhone: normPhone,
            normalizedEmail: normEmail,
          };
        }

        // Customer matched phone, but has a different existing non-null email
        for (const p of phoneMatches) {
          const custEmail = this.normalizeEmail(p.email);
          if (custEmail && custEmail !== normEmail) {
            return {
              status: 'AMBIGUOUS',
              conflictReason: `Conflicting identity: Customer with phone (${normPhone}) already exists with a different email (${custEmail}).`,
              normalizedPhone: normPhone,
              normalizedEmail: normEmail,
            };
          }
        }

        // Customer matched email, but has a different existing non-null phone
        for (const e of emailMatches) {
          const custPhone = this.normalizePhone(e.mobile);
          if (custPhone && custPhone !== normPhone) {
            return {
              status: 'AMBIGUOUS',
              conflictReason: `Conflicting identity: Customer with email (${normEmail}) already exists with a different phone (${custPhone}).`,
              normalizedPhone: normPhone,
              normalizedEmail: normEmail,
            };
          }
        }
      }

      let candidateCustomers = matchingCustomers;
      if (params.firstName && !this.isPlaceholderName(params.firstName, params.lastName)) {
        const nameMatches = matchingCustomers.filter((c) =>
          this.isNameCompatible(c.firstName, c.lastName, params.firstName, params.lastName),
        );
        if (nameMatches.length === 1) {
          candidateCustomers = nameMatches;
        } else if (nameMatches.length === 0) {
          return {
            status: 'NEW',
            normalizedPhone: normPhone,
            normalizedEmail: normEmail,
          };
        }
      }

      // Check if multiple distinct customers match the same criteria
      const uniqueCustomerIds = new Set(candidateCustomers.map((c) => c.id));
      if (uniqueCustomerIds.size > 1) {
        return {
          status: 'AMBIGUOUS',
          conflictReason: `Ambiguous identity: Multiple distinct customers match the provided criteria (${normPhone || ''} ${normEmail || ''}).`.trim(),
          normalizedPhone: normPhone,
          normalizedEmail: normEmail,
        };
      }

      const primaryCustomer = candidateCustomers[0];
      if (
        params.firstName &&
        !this.isPlaceholderName(params.firstName, params.lastName) &&
        !this.isNameCompatible(primaryCustomer.firstName, primaryCustomer.lastName, params.firstName, params.lastName)
      ) {
        return {
          status: 'NEW',
          normalizedPhone: normPhone,
          normalizedEmail: normEmail,
        };
      }
      const pMatch =
        primaryCustomer.mobile && this.normalizePhone(primaryCustomer.mobile) === normPhone;
      const eMatch =
        primaryCustomer.email && this.normalizeEmail(primaryCustomer.email) === normEmail;

      let matchedBy: 'PHONE' | 'EMAIL' | 'BOTH' = 'PHONE';
      if (pMatch && eMatch) matchedBy = 'BOTH';
      else if (eMatch) matchedBy = 'EMAIL';

      return {
        status: 'MATCH',
        customer: primaryCustomer,
        contact: primaryCustomer.contact || null,
        matchedBy,
        normalizedPhone: normPhone,
        normalizedEmail: normEmail,
        vehicles: await this.getAssociatedVehicles(client, companyId, primaryCustomer.contact?.id, primaryCustomer.id),
      };
    }

    return {
      status: 'NEW',
      normalizedPhone: normPhone,
      normalizedEmail: normEmail,
    };
  }

  /**
   * Generates a globally unique contactCode using PostgreSQL sequence with fallback.
   */
  async generateContactCode(client: any): Promise<string> {
    if (!client || typeof client.$queryRaw !== 'function') {
      throw new Error('Database client does not support query execution for contact sequence');
    }
    try {
      const result = await client.$queryRaw<[{ nextval: bigint }]>`
        SELECT nextval('contact_number_seq')`;
      if (result?.[0]?.nextval !== undefined) {
        return `CONT-${result[0].nextval.toString().padStart(6, '0')}`;
      }
    } catch (err: any) {
      if (typeof client.$executeRaw === 'function') {
        try {
          await client.$executeRaw`CREATE SEQUENCE IF NOT EXISTS contact_number_seq START 1;`;
          const retry = await client.$queryRaw<[{ nextval: bigint }]>`
            SELECT nextval('contact_number_seq')`;
          if (retry?.[0]?.nextval !== undefined) {
            return `CONT-${retry[0].nextval.toString().padStart(6, '0')}`;
          }
        } catch {
          // Fall through to error handler
        }
      }
      this.logger.error(`Failed to retrieve next sequence value from contact_number_seq: ${err?.message}`);
      throw new Error(`Contact code sequence unavailable: ${err?.message || 'contact_number_seq failure'}`);
    }
    throw new Error('Contact code sequence unavailable: invalid nextval returned');
  }

  /**
   * Generates a globally unique customerCode using PostgreSQL sequence.
   * Concurrency-safe: fails fast if sequence is unavailable rather than falling back to table count/random.
   */
  async generateCustomerCode(client: any): Promise<string> {
    if (!client || typeof client.$queryRaw !== 'function') {
      throw new Error('Database client does not support query execution for customer sequence');
    }
    try {
      const result = await client.$queryRaw<[{ nextval: bigint }]>`
        SELECT nextval('customer_number_seq')`;
      if (result?.[0]?.nextval !== undefined) {
        return `CUST-${result[0].nextval.toString().padStart(6, '0')}`;
      }
    } catch (err: any) {
      if (typeof client.$executeRaw === 'function') {
        try {
          await client.$executeRaw`CREATE SEQUENCE IF NOT EXISTS customer_number_seq START 1;`;
          const retry = await client.$queryRaw<[{ nextval: bigint }]>`
            SELECT nextval('customer_number_seq')`;
          if (retry?.[0]?.nextval !== undefined) {
            return `CUST-${retry[0].nextval.toString().padStart(6, '0')}`;
          }
        } catch {
          // Fall through to error handler
        }
      }
      this.logger.error(`Failed to retrieve next sequence value from customer_number_seq: ${err?.message}`);
      throw new Error(`Customer code sequence unavailable: ${err?.message || 'customer_number_seq failure'}`);
    }
    throw new Error('Customer code sequence unavailable: invalid nextval returned');
  }

  /**
   * Atomically ensures linked Contact and optional Customer within a transaction.
   * If identity is ambiguous, throws ConflictException without partial mutation.
   * Uses sequence-based code generation and retries on P2002 collision.
   */
  async ensureLinkedContactAndCustomer(
    tx: Prisma.TransactionClient,
    params: EnsureIdentityParams,
  ): Promise<{ contact: any; customer: any }> {
    const match = await this.resolveIdentity(params, tx);

    if (match.status === 'AMBIGUOUS') {
      throw new ConflictException({
        statusCode: 409,
        error: 'Conflict',
        message: match.conflictReason || 'Ambiguous identity match across multiple existing records.',
      });
    }

    let contact = match.contact;
    let customer = match.customer;

    const normPhone = match.normalizedPhone || this.normalizePhone(params.phone);
    const normAltPhone = this.normalizePhone(params.alternatePhone);
    const normEmail = match.normalizedEmail || this.normalizeEmail(params.email);

    // 1. Ensure Contact exists
    if (!contact) {
      let retries = 3;
      while (retries > 0) {
        try {
          const contactCode = await this.generateContactCode(tx);
          contact = await tx.contact.create({
            data: {
              contactCode,
              companyId: params.companyId,
              firstName: params.firstName.trim(),
              lastName: (params.lastName || '').trim(),
              phone: normPhone,
              alternatePhone:
                normAltPhone && normAltPhone !== normPhone ? normAltPhone : null,
              email: normEmail,
              panNumber: params.panNumber ? params.panNumber.trim().toUpperCase() : null,
              aadhaarNumber: params.aadhaarNumber || null,
              isOldCustomer: params.isOldCustomer || false,
              type: 'INDIVIDUAL',
              status: 'ACTIVE',
              createdById: params.createdById || null,
              updatedById: params.createdById || null,
            },
          });
          break;
        } catch (err: any) {
          if (err?.code === 'P2002' && retries > 1) {
            retries--;
            continue;
          }
          throw err;
        }
      }
    } else if (
      normAltPhone &&
      normAltPhone !== this.normalizePhone(contact.phone) &&
      normAltPhone !== this.normalizePhone(contact.alternatePhone)
    ) {
      contact = await tx.contact.update({
        where: { id: contact.id },
        data: {
          alternatePhone: normAltPhone,
          updatedById: params.createdById || undefined,
        },
      });
    }

    // 2. Ensure Customer exists if requested or already matched
    if (customer) {
      if (customer.contactId !== contact.id) {
        customer = await tx.customer.update({
          where: { id: customer.id },
          data: { contactId: contact.id },
        });
      }
    } else if (params.createCustomerIfMissing) {
      let retries = 3;
      while (retries > 0) {
        try {
          const customerCode = await this.generateCustomerCode(tx);
          customer = await tx.customer.create({
            data: {
              companyId: params.companyId,
              customerCode,
              firstName: params.firstName.trim(),
              lastName: (params.lastName || '').trim() || null,
              mobile: normPhone || params.phone || '',
              email: normEmail,
              panNumber: params.panNumber ? params.panNumber.trim().toUpperCase() : null,
              aadhaarNumber: params.aadhaarNumber || null,
              addressLine1: params.addressLine1 || null,
              addressLine2: params.addressLine2 || null,
              city: params.city || null,
              state: params.state || null,
              pincode: params.pincode || null,
              isVip: params.isVip || false,
              isOldCustomer: params.isOldCustomer || false,
              primaryAgentId: params.primaryAgentId || null,
              primaryAgentExternalCodeId: params.primaryAgentExternalCodeId || null,
              contactId: contact.id,
              createdById: params.createdById || null,
            },
          });
          break;
        } catch (err: any) {
          if (err?.code === 'P2002' && retries > 1) {
            retries--;
            continue;
          }
          throw err;
        }
      }
    }

    return { contact, customer };
  }

  isPlaceholderName(firstName?: string | null, lastName?: string | null): boolean {
    return isPlaceholderPersonName(firstName, lastName);
  }

  isNameCompatible(
    existingFirst?: string | null,
    existingLast?: string | null,
    incomingFirst?: string | null,
    incomingLast?: string | null,
  ): boolean {
    return arePersonNamesCompatible(
      existingFirst,
      existingLast,
      incomingFirst,
      incomingLast,
    );
  }
}
