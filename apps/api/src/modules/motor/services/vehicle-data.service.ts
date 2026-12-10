import {
  Injectable,
  BadRequestException,
  ConflictException,
  NotFoundException,
  ForbiddenException,
  InternalServerErrorException,
  Logger,
} from '@nestjs/common';
import * as crypto from 'crypto';
import { Prisma, VehicleCategory, VehicleStatus } from '@prisma/client';
import { PrismaService } from '../../../database/prisma.service';

export interface NormalizedRegistrationResult {
  raw: string;
  normalized: string;
  isValid: boolean;
  isNewVehicle: boolean;
  stateCode?: string;
  rtoCode?: string;
  seriesType: 'STANDARD' | 'BH_SERIES' | 'UNREGISTERED' | 'INVALID';
  errorMessage?: string;
}

export interface VehicleSpecValidationResult {
  isValid: boolean;
  category: VehicleCategory;
  missingFields: string[];
  errors: string[];
  sanitizedSpecs: Record<string, any>;
}

export interface UpsertVehicleDto {
  contactId: string;
  customerId?: string;
  category: VehicleCategory;
  registrationNumber?: string;
  makeModel?: string;
  manufactureYearMonth?: string;
  dateOfRegistration?: string | Date;
  engineNumber?: string;
  chassisNumber?: string;
  fuelType?: string;
  rtoLocation?: string;
  categorySpecificData?: Record<string, any>;
}

const INDIAN_STATE_NAMES: Record<string, string> = {
  AN: 'Andaman & Nicobar',
  AP: 'Andhra Pradesh',
  AR: 'Arunachal Pradesh',
  AS: 'Assam',
  BR: 'Bihar',
  CH: 'Chandigarh',
  CG: 'Chhattisgarh',
  DD: 'Daman & Diu',
  DL: 'Delhi',
  DN: 'Dadra & Nagar Haveli',
  GA: 'Goa',
  GJ: 'Gujarat',
  HP: 'Himachal Pradesh',
  HR: 'Haryana',
  JH: 'Jharkhand',
  JK: 'Jammu & Kashmir',
  KA: 'Karnataka',
  KL: 'Kerala',
  LA: 'Ladakh',
  LD: 'Lakshadweep',
  MH: 'Maharashtra',
  ML: 'Meghalaya',
  MN: 'Manipur',
  MP: 'Madhya Pradesh',
  MZ: 'Mizoram',
  NL: 'Nagaland',
  OD: 'Odisha',
  PB: 'Punjab',
  PY: 'Puducherry',
  RJ: 'Rajasthan',
  SK: 'Sikkim',
  TN: 'Tamil Nadu',
  TR: 'Tripura',
  TS: 'Telangana',
  UK: 'Uttarakhand',
  UP: 'Uttar Pradesh',
  WB: 'West Bengal',
};

@Injectable()
export class VehicleDataService {
  private readonly logger = new Logger(VehicleDataService.name);

  constructor(private readonly prisma: PrismaService) {}

  /**
   * Normalizes and validates Indian registration numbers across Standard and BH Series plates.
   */
  normalizeRegistrationNumber(rawReg?: string): NormalizedRegistrationResult {
    if (!rawReg || !rawReg.trim() || rawReg.trim().toUpperCase() === 'NEW') {
      return {
        raw: rawReg || '',
        normalized: 'NEW',
        isValid: true,
        isNewVehicle: true,
        seriesType: 'UNREGISTERED',
      };
    }

    // Strip whitespace, hyphens, dots
    const cleaned = rawReg.toUpperCase().replace(/[\s\-\.]/g, '');

    // 1. Check Standard Indian Plate: e.g. MH02CB1234, DL10A1234, KA011234
    const standardRegex = /^([A-Z]{2})([0-9]{1,2})([A-Z]{0,3})([0-9]{4})$/;
    const standardMatch = cleaned.match(standardRegex);

    if (standardMatch) {
      const stateCode = standardMatch[1];
      const rtoDigit = standardMatch[2].padStart(2, '0');
      const seriesLetters = standardMatch[3];
      const numberPart = standardMatch[4];

      const rtoCode = `${stateCode}${rtoDigit}`;
      const normalized = `${rtoCode}${seriesLetters}${numberPart}`;

      return {
        raw: rawReg,
        normalized,
        isValid: true,
        isNewVehicle: false,
        stateCode,
        rtoCode,
        seriesType: 'STANDARD',
      };
    }

    // 2. Check Bharat Series (BH): e.g. 22BH1234AA, 23BH5678Z
    const bhRegex = /^([0-9]{2})BH([0-9]{4})([A-Z]{1,2})$/;
    const bhMatch = cleaned.match(bhRegex);

    if (bhMatch) {
      return {
        raw: rawReg,
        normalized: cleaned,
        isValid: true,
        isNewVehicle: false,
        seriesType: 'BH_SERIES',
      };
    }

    return {
      raw: rawReg,
      normalized: cleaned,
      isValid: false,
      isNewVehicle: false,
      seriesType: 'INVALID',
      errorMessage: `Registration number "${rawReg}" is not a valid Indian vehicle plate format (expected e.g. MH02CB1234, 22BH1234AA, or NEW).`,
    };
  }

  /**
   * Validates vehicle category and enforces categorySpecificData rules per IRDAI standards.
   */
  validateVehicleSpecs(
    category: VehicleCategory,
    specs: Record<string, any>,
  ): VehicleSpecValidationResult {
    const missingFields: string[] = [];
    const errors: string[] = [];

    const allowedCategories = Object.values(VehicleCategory);
    if (!allowedCategories.includes(category)) {
      errors.push(
        `Invalid vehicle category "${category}". Must be one of: ${allowedCategories.join(', ')}`,
      );
      return {
        isValid: false,
        category,
        missingFields,
        errors,
        sanitizedSpecs: specs,
      };
    }

    switch (category) {
      case VehicleCategory.BIKE:
        if (!specs.vehicleSubType)
          missingFields.push(
            'vehicleSubType (Scooter/Motorcycle/Moped/Electric)',
          );
        if (!specs.engineCapacityCcOrKw && !specs.engineCapacity) {
          missingFields.push('engineCapacityCcOrKw');
        } else {
          const cc = Number(specs.engineCapacityCcOrKw || specs.engineCapacity);
          if (isNaN(cc) || cc <= 0 || cc > 10000) {
            errors.push('Engine capacity must be a valid positive number between 1 and 10,000 cc');
          }
        }
        break;

      case VehicleCategory.PRIVATE_CAR:
        if (!specs.vehicleSubType)
          missingFields.push(
            'vehicleSubType (Hatchback/Sedan/SUV/MPV/Electric)',
          );
        if (!specs.engineCapacityCcOrKw && !specs.engineCapacity) {
          missingFields.push('engineCapacityCcOrKw');
        } else {
          const cc = Number(specs.engineCapacityCcOrKw || specs.engineCapacity);
          if (isNaN(cc) || cc <= 0 || cc > 10000) {
            errors.push('Engine capacity must be a valid positive number between 1 and 10,000 cc');
          }
        }
        break;

      case VehicleCategory.GCV:
        if (!specs.grossVehicleWeightKg && !specs.gvwKg) {
          missingFields.push('grossVehicleWeightKg');
        } else {
          const gvw = Number(specs.grossVehicleWeightKg || specs.gvwKg);
          if (isNaN(gvw) || gvw <= 0 || gvw > 100000) {
            errors.push('Gross Vehicle Weight (GVW) must be a positive number between 1 and 100,000 kg');
          }
        }
        if (!specs.carryingCapacityTonnes && !specs.carryingCapacity) {
          missingFields.push('carryingCapacityTonnes');
        }
        break;

      case VehicleCategory.TRACTOR: {
        const horsepowerValue = specs.horsePowerHp ?? specs.hp ?? specs.horsePower;
        if (horsepowerValue === undefined || horsepowerValue === null || horsepowerValue === '') {
          missingFields.push('horsePowerHp');
        } else {
          const hp = Number(horsepowerValue);
          if (isNaN(hp) || hp <= 0 || hp > 500) {
            errors.push('Horsepower (HP) must be a valid positive number between 1 and 500 HP');
          }
        }

        const rawTrailerCount = specs.trailerCount !== undefined && specs.trailerCount !== null && specs.trailerCount !== ''
          ? Number(specs.trailerCount)
          : specs.attachmentUsed === 'Trailer 2'
          ? 2
          : specs.attachmentUsed === 'Trailer 1'
          ? 1
          : (specs.attachmentUsed === 'None' || specs.attachmentUsed === 'Harvester' || specs.attachmentUsed === 'Cultivator')
          ? 0
          : undefined;

        if (rawTrailerCount === undefined) {
          missingFields.push('trailerCount');
        } else if (![0, 1, 2].includes(rawTrailerCount)) {
          errors.push('Trailer count must be 0, 1, or 2');
        } else {
          if (rawTrailerCount >= 1 && !String(specs.trailer1RegistrationNumber || '').trim()) {
            missingFields.push('trailer1RegistrationNumber');
          }
          if (rawTrailerCount === 2 && !String(specs.trailer2RegistrationNumber || '').trim()) {
            missingFields.push('trailer2RegistrationNumber');
          }
        }
        break;
      }

      case VehicleCategory.AUTO:
        if (!specs.seatingOrLoadCapacity && !specs.seatingCapacity) {
          missingFields.push('seatingOrLoadCapacity');
        } else {
          const seats = Number(specs.seatingOrLoadCapacity || specs.seatingCapacity);
          if (isNaN(seats) || seats < 1 || seats > 20) {
            errors.push('Seating capacity must be a valid integer between 1 and 20');
          }
        }
        break;

      case VehicleCategory.TAXI:
        if (!specs.seatingCapacity) {
          missingFields.push('seatingCapacity');
        } else {
          const seats = Number(specs.seatingCapacity);
          if (isNaN(seats) || seats < 1 || seats > 30) {
            errors.push('Seating capacity must be a valid integer between 1 and 30');
          }
        }
        if (!specs.permitType)
          missingFields.push('permitType (Local/All India/State)');
        break;

      case VehicleCategory.BUS_COACH:
        if (!specs.seatingCapacity) {
          missingFields.push('seatingCapacity');
        } else {
          const seats = Number(specs.seatingCapacity);
          if (isNaN(seats) || seats < 1 || seats > 120) {
            errors.push('Seating capacity must be a valid integer between 1 and 120');
          }
        }
        if (!specs.routePermitType)
          missingFields.push(
            'routePermitType (School/Staff/Stage Carriage/Contract Carriage)',
          );
        break;

      case VehicleCategory.MISC_CLASS_D:
        if (!specs.purposeOfUse && !specs.specialClassType)
          missingFields.push('purposeOfUse (Ambulance/Hearse/Crane/Special)');
        break;
    }

    const sanitizedSpecs: Record<string, any> = { ...specs };
    if (category === VehicleCategory.TRACTOR) {
      const horsepowerValue = specs.horsePowerHp ?? specs.hp ?? specs.horsePower;
      if (horsepowerValue !== undefined && horsepowerValue !== null && horsepowerValue !== '') {
        sanitizedSpecs.horsePowerHp = Number(horsepowerValue);
      }
      const rawTrailerCount = specs.trailerCount !== undefined && specs.trailerCount !== null && specs.trailerCount !== ''
        ? Number(specs.trailerCount)
        : specs.attachmentUsed === 'Trailer 2'
        ? 2
        : specs.attachmentUsed === 'Trailer 1'
        ? 1
        : 0;
      sanitizedSpecs.trailerCount = rawTrailerCount;

      if (rawTrailerCount === 0) {
        delete sanitizedSpecs.trailer1RegistrationNumber;
        delete sanitizedSpecs.trailer2RegistrationNumber;
      } else if (rawTrailerCount === 1) {
        sanitizedSpecs.trailer1RegistrationNumber = String(specs.trailer1RegistrationNumber || '').trim().toUpperCase();
        delete sanitizedSpecs.trailer2RegistrationNumber;
      } else if (rawTrailerCount === 2) {
        sanitizedSpecs.trailer1RegistrationNumber = String(specs.trailer1RegistrationNumber || '').trim().toUpperCase();
        sanitizedSpecs.trailer2RegistrationNumber = String(specs.trailer2RegistrationNumber || '').trim().toUpperCase();
      }
    }

    return {
      isValid: missingFields.length === 0 && errors.length === 0,
      category,
      missingFields,
      errors,
      sanitizedSpecs: {
        ...sanitizedSpecs,
        validatedAt: new Date().toISOString(),
      },
    };
  }

  /**
   * Records a vehicle verification attempt atomically.
   * MOTOR-REG-10 / Section 3.2:
   * Uses atomic upsert locking at max 3 attempts per (journeyId, registrationHash).
   */
  async recordVerificationAttempt(
    journeyId: string,
    registrationNumber: string,
    actorId: string,
    companyId: string,
  ): Promise<{ attemptCount: number; status: string; isLocked: boolean }> {
    const norm = this.normalizeRegistrationNumber(registrationNumber);
    const regToHash = norm.normalized || registrationNumber;
    const registrationHash = crypto
      .createHash('sha256')
      .update(regToHash.toUpperCase())
      .digest('hex');

    // 1. Verify journey is active and belongs to tenant & actor
    const journey = await this.prisma.motorJourney.findUnique({
      where: { id: journeyId },
    });
    if (!journey) {
      throw new NotFoundException(`Motor journey ${journeyId} not found`);
    }
    if (journey.companyId !== companyId || journey.actorId !== actorId) {
      throw new ForbiddenException('Cross-tenant or unauthorized journey access');
    }
    if (journey.expiresAt < new Date()) {
      throw new BadRequestException('Motor journey has expired (24h TTL exceeded)');
    }
    if (journey.status !== 'IN_PROGRESS') {
      throw new BadRequestException(`Journey is no longer in progress (${journey.status})`);
    }
    // 2. Check total verification attempts across ALL registrations for this journey
    if (this.prisma.vehicleVerificationAttempt?.aggregate) {
      const journeyAttempts = await this.prisma.vehicleVerificationAttempt.aggregate({
        where: { journeyId },
        _sum: { attemptCount: true },
      });
      const totalPreviousAttempts = journeyAttempts?._sum?.attemptCount || 0;
      if (totalPreviousAttempts >= 3) {
        throw new BadRequestException(
          'Registration verification attempts exhausted (3/3) for this journey. Please proceed with manual vehicle entry.',
        );
      }
    }

    try {
      const rows = await this.prisma.$queryRaw<
        Array<{ attempt_count: number; status: string }>
      >`
        INSERT INTO vehicle_verification_attempts (
          id, company_id, actor_id, journey_id, registration_hash, attempt_count, status, created_at, updated_at
        ) VALUES (
          gen_random_uuid(), ${companyId}, ${actorId}, ${journeyId}, ${registrationHash}, 1, 'ACTIVE', NOW(), NOW()
        )
        ON CONFLICT (journey_id, registration_hash) DO UPDATE
        SET attempt_count = vehicle_verification_attempts.attempt_count + 1,
            status = CASE WHEN vehicle_verification_attempts.attempt_count + 1 >= 3 THEN 'LOCKED' ELSE 'ACTIVE' END,
            locked_at = CASE WHEN vehicle_verification_attempts.attempt_count + 1 >= 3 THEN NOW() ELSE vehicle_verification_attempts.locked_at END,
            updated_at = NOW()
        WHERE vehicle_verification_attempts.attempt_count < 3
        RETURNING attempt_count, status;
      `;

      if (!rows || rows.length === 0) {
        throw new BadRequestException(
          'Registration verification attempts exhausted (3/3). Please proceed with manual vehicle entry.',
        );
      }

      const row = rows[0];
      return {
        attemptCount: row.attempt_count,
        status: row.status,
        isLocked: row.attempt_count >= 3 || row.status === 'LOCKED',
      };
    } catch (err: any) {
      if (
        err instanceof BadRequestException ||
        err instanceof ForbiddenException ||
        err instanceof NotFoundException
      ) {
        throw err;
      }
      this.logger.error(
        `Database error during verification attempt lock: ${err.message}`,
        err.stack,
      );
      // FAIL CLOSED: Do not downgrade to weaker non-atomic upsert fallback
      throw new InternalServerErrorException(
        'VEHICLE_VERIFICATION_LOCK_FAILED: Failed to reserve verification attempt atomically. Operation aborted to preserve security lock.',
      );
    }
  }

  /**
   * Looks up a vehicle by registration number.
   * MOTOR-REG-10: If journeyId and actorId are provided, records atomic attempt before query.
   * Tenant Scoping: Filters strictly by actor tenant (direct or via contact/lead) to prevent vehicle metadata leakage.
   */
  async findByRegistration(
    registrationNumber: string,
    actorCompanyId?: string,
    journeyId?: string,
    actorId?: string,
  ) {
    if (journeyId && actorId && actorCompanyId) {
      await this.recordVerificationAttempt(
        journeyId,
        registrationNumber,
        actorId,
        actorCompanyId,
      );
    }

    const norm = this.normalizeRegistrationNumber(registrationNumber);
    if (!norm.isValid || norm.isNewVehicle) {
      throw new BadRequestException(
        norm.errorMessage ||
          'Cannot lookup unregistered or invalid vehicle plate',
      );
    }

    const tenantFilter = actorCompanyId
      ? {
          OR: [
            { companyId: actorCompanyId },
            { contact: { companyId: actorCompanyId } },
            { lead: { companyId: actorCompanyId } },
          ],
        }
      : {};

    const vehicle = await this.prisma.vehicle.findFirst({
      where: {
        registrationNumber: { equals: norm.normalized, mode: 'insensitive' },
        deletedAt: null,
        ...tenantFilter,
      },
      include: {
        contact: {
          select: {
            id: true,
            companyId: true,
            contactCode: true,
            firstName: true,
            lastName: true,
            phone: true,
            email: true,
          },
        },
      },
    });

    if (!vehicle) {
      throw new NotFoundException(
        `No vehicle record found for registration number ${norm.normalized}`,
      );
    }

    return vehicle;
  }

  private async generateVehicleCode(): Promise<string> {
    const year = new Date().getFullYear();
    try {
      const result = await this.prisma.$queryRaw<[{ nextval: bigint }]>`
        SELECT nextval('vehicle_code_seq')`;
      return `VEH-${year}-${result[0].nextval.toString().padStart(6, '0')}`;
    } catch {
      try {
        await this.prisma
          .$executeRaw`CREATE SEQUENCE IF NOT EXISTS vehicle_code_seq START 1;`;
        const retry = await this.prisma.$queryRaw<[{ nextval: bigint }]>`
          SELECT nextval('vehicle_code_seq')`;
        return `VEH-${year}-${retry[0].nextval.toString().padStart(6, '0')}`;
      } catch {
        const count = await this.prisma.vehicle.count().catch(() => 0);
        return `VEH-${year}-${String(count + 1).padStart(6, '0')}`;
      }
    }
  }

  /**
   * Creates or updates a canonical Vehicle under a Contact.
   * F-017 FIX: actorCompanyId is verified against the contact's company before mutation.
   */
  async upsertVehicle(
    dto: UpsertVehicleDto,
    actorId?: string,
    actorCompanyId?: string,
    tx?: Prisma.TransactionClient,
  ) {
    const db = tx || this.prisma;
    const contact = await db.contact.findUnique({
      where: { id: dto.contactId },
      select: { id: true, companyId: true, customer: { select: { id: true } } },
    });
    if (!contact) {
      throw new NotFoundException(`Contact with ID ${dto.contactId} not found`);
    }

    // Tenant boundary: actor can only create/update vehicles for contacts in their company
    if (actorCompanyId && contact.companyId !== actorCompanyId) {
      throw new BadRequestException(
        'Cross-tenant vehicle mutation is forbidden. Contact does not belong to your organization.',
      );
    }

    let normalizedPlate: string | null = null;
    let rtoLoc = dto.rtoLocation;

    if (dto.registrationNumber) {
      const norm = this.normalizeRegistrationNumber(dto.registrationNumber);
      if (!norm.isValid) {
        throw new BadRequestException(norm.errorMessage);
      }
      normalizedPlate = norm.normalized === 'NEW' ? null : norm.normalized;
      if (norm.rtoCode && !rtoLoc) {
        const stateName = norm.stateCode
          ? INDIAN_STATE_NAMES[norm.stateCode] || norm.stateCode
          : '';
        rtoLoc = `${norm.rtoCode} (${stateName})`;
      }
    }

    // Validate category specs
    const validation = this.validateVehicleSpecs(
      dto.category,
      dto.categorySpecificData || {},
    );

    const effectiveCompanyId = contact.companyId || actorCompanyId;
    const effectiveCustomerId = dto.customerId || contact.customer?.id || null;

    // Detect duplicate registration across agency or under current customer
    let existingVehicle: any = null;
    if (normalizedPlate) {
      const rawVehicles = await db.vehicle.findMany({
        where: {
          registrationNumber: { equals: normalizedPlate, mode: 'insensitive' },
          companyId: effectiveCompanyId,
          deletedAt: null,
        },
        include: {
          contact: {
            select: { id: true, firstName: true, lastName: true, phone: true },
          },
          customer: {
            select: { id: true, customerCode: true, firstName: true, lastName: true, mobile: true },
          },
        },
      });
      const agencyVehicles = rawVehicles || [];

      if (agencyVehicles.length > 0) {
        const ownedByCurrentCustomer = agencyVehicles.find(
          (v) =>
            v.contactId === dto.contactId ||
            (effectiveCustomerId && v.customerId === effectiveCustomerId),
        );

        if (ownedByCurrentCustomer) {
          existingVehicle = ownedByCurrentCustomer;
        } else {
          const conflicting = agencyVehicles[0];
          const ownerName = conflicting.customer
            ? `${conflicting.customer.firstName || ''} ${conflicting.customer.lastName || ''}`.trim()
            : conflicting.contact
            ? `${conflicting.contact.firstName || ''} ${conflicting.contact.lastName || ''}`.trim()
            : 'another customer';

          throw new ConflictException({
            statusCode: 409,
            error: 'Conflict',
            errorCode: 'VEHICLE_OWNERSHIP_CONFLICT',
            message: `Vehicle registration ${normalizedPlate} is already registered under ${ownerName} in this agency. Transfer or re-assignment requires authorized resolution.`,
            existingVehicleId: conflicting.id,
            vehicleCode: conflicting.vehicleCode,
          });
        }
      }
    }

    if (existingVehicle) {
      return db.vehicle.update({
        where: { id: existingVehicle.id },
        data: {
          category: dto.category,
          makeModel: dto.makeModel || existingVehicle.makeModel,
          fuelType: dto.fuelType || existingVehicle.fuelType,
          manufactureYearMonth:
            dto.manufactureYearMonth || existingVehicle.manufactureYearMonth,
          dateOfRegistration: dto.dateOfRegistration
            ? new Date(dto.dateOfRegistration)
            : existingVehicle.dateOfRegistration,
          engineNumber: dto.engineNumber || existingVehicle.engineNumber,
          chassisNumber: dto.chassisNumber || existingVehicle.chassisNumber,
          rtoLocation: rtoLoc || existingVehicle.rtoLocation,
          categorySpecificData: validation.sanitizedSpecs,
          status: VehicleStatus.EXISTING,
          ...(effectiveCompanyId ? { company: { connect: { id: effectiveCompanyId } } } : {}),
          ...(effectiveCustomerId && !existingVehicle.customerId ? { customer: { connect: { id: effectiveCustomerId } } } : {}),
        },
      });
    }

    // Generate unique vehicleCode via atomic sequence (F-021)
    const vehicleCode = await this.generateVehicleCode();

    return db.vehicle.create({
      data: {
        vehicleCode,
        ...(effectiveCompanyId ? { company: { connect: { id: effectiveCompanyId } } } : {}),
        status: normalizedPlate ? VehicleStatus.EXISTING : VehicleStatus.NEW,
        category: dto.category,
        registrationNumber: normalizedPlate,
        makeModel: dto.makeModel,
        fuelType: dto.fuelType,
        manufactureYearMonth: dto.manufactureYearMonth,
        dateOfRegistration: dto.dateOfRegistration
          ? new Date(dto.dateOfRegistration)
          : undefined,
        engineNumber: dto.engineNumber,
        chassisNumber: dto.chassisNumber,
        rtoLocation: rtoLoc,
        categorySpecificData: validation.sanitizedSpecs,
        contact: { connect: { id: dto.contactId } },
        ...(effectiveCustomerId ? { customer: { connect: { id: effectiveCustomerId } } } : {}),
        createdBy: actorId ? { connect: { id: actorId } } : undefined,
      },
    });
  }

  /**
   * Retrieves all vehicles owned by a contact.
   * Scoped to actor's organization.
   */
  async findByContact(contactId: string, actorCompanyId?: string) {
    if (actorCompanyId) {
      const contact = await this.prisma.contact.findUnique({
        where: { id: contactId },
        select: { id: true, companyId: true },
      });
      if (
        !contact ||
        (contact.companyId && contact.companyId !== actorCompanyId)
      ) {
        throw new ForbiddenException('Contact belongs to another organization');
      }
    }
    return this.prisma.vehicle.findMany({
      where: { contactId, deletedAt: null },
      orderBy: { createdAt: 'desc' },
    });
  }

  /**
   * Checks if a vehicle has an existing active policy or quotation in the system.
   * If an active policy exists, returns the running policy details and its renewal date.
   * If an active quotation exists, returns the quotation details and its renewal date.
   */
  async checkVehicleRunningPolicy(
    registrationNumber: string,
    companyId?: string,
    excludeQuotationId?: string,
  ) {
    if (!registrationNumber || !registrationNumber.trim()) {
      return { hasExisting: false };
    }

    const norm = this.normalizeRegistrationNumber(registrationNumber);
    if (!norm.isValid || norm.isNewVehicle || !norm.normalized || norm.normalized === 'NEW') {
      return { hasExisting: false };
    }

    const cleanReg = norm.normalized;

    const formatDate = (date: Date | string): string => {
      const d = new Date(date);
      if (isNaN(d.getTime())) return String(date);
      const day = String(d.getDate()).padStart(2, '0');
      const month = String(d.getMonth() + 1).padStart(2, '0');
      const year = d.getFullYear();
      return `${day}/${month}/${year}`;
    };

    // 1. Check for running active policy
    const now = new Date();
    const runningPolicy = await this.prisma.policy.findFirst({
      where: {
        deletedAt: null,
        ...(companyId ? { companyId } : {}),
        status: { in: ['ACTIVE', 'ISSUED', 'PENDING_RENEWAL'] },
        expiryDate: { gt: now },
        ...(excludeQuotationId ? { quotationId: { not: excludeQuotationId } } : {}),
        OR: [
          { quotation: { registrationNumber: { equals: cleanReg, mode: 'insensitive' } } },
          { vehicle: { registrationNumber: { equals: cleanReg, mode: 'insensitive' } } },
        ],
      },
      include: {
        quotation: { select: { id: true, quotationCode: true, registrationNumber: true } },
        vehicle: { select: { id: true, registrationNumber: true } },
      },
      orderBy: { expiryDate: 'desc' },
    });

    if (runningPolicy) {
      const diffMs = runningPolicy.expiryDate.getTime() - now.getTime();
      const daysRemaining = Math.ceil(diffMs / (1000 * 60 * 60 * 24));

      // If the policy expires outside the renewal window (> 90 days), block new quotes
      if (daysRemaining > 90) {
        const policyNumber = runningPolicy.actualPolicyNumber || runningPolicy.policyNumber;
        const renewalDate = runningPolicy.expiryDate;
        const formattedRenewalDate = formatDate(renewalDate);
        const message = `Vehicle ${cleanReg} already has an active policy issued (${policyNumber}, expires ${formattedRenewalDate}). Cannot issue a duplicate policy.`;

        return {
          hasExisting: true,
          type: 'POLICY' as const,
          policyNumber,
          renewalDate,
          formattedRenewalDate,
          quotationCode: runningPolicy.quotation?.quotationCode,
          message,
        };
      }
    }

    // 2. Open quotations DO NOT block creating multiple quotations for the same vehicle
    return { hasExisting: false };
  }
}
