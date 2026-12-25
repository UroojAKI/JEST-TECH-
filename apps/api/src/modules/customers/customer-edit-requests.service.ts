import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  AuditAction,
  CustomerEditRequestStatus,
  NotificationPriority,
  NotificationType,
  Prisma,
  RoleType,
} from '@prisma/client';
import { PrismaService } from '../../database/prisma.service';
import { CrmIdentityService } from '../crm-identity/services/crm-identity.service';
import { syncCustomerProfileSnapshots } from './utils/sync-customer-snapshots.util';
import type { RequestUser } from '../auth/decorators/current-user.decorator';
import {
  CreateCustomerEditRequestDto,
  ListCustomerEditRequestsQueryDto,
  PolicyEditItemDto,
  VehicleEditItemDto,
} from './dto/customer-edit-request.dto';

export type EditSection = 'CUSTOMER' | 'VEHICLE' | 'POLICY';

export interface ChangedFieldItem {
  section: EditSection;
  entityId: string;
  entityLabel: string;
  field: string;
  label: string;
  previousValue: string | boolean | null;
  newValue: string | boolean | null;
}

interface ChangeSnapshot {
  customer?: Record<string, any>;
  vehicles?: Record<string, Record<string, any>>;
  policies?: Record<string, Record<string, any>>;
}

const CUSTOMER_FIELDS: Array<{ key: string; label: string }> = [
  { key: 'firstName', label: 'First Name' },
  { key: 'lastName', label: 'Last Name' },
  { key: 'mobile', label: 'Mobile Number' },
  { key: 'alternatePhone', label: 'Alternative Mobile' },
  { key: 'email', label: 'Email Address' },
  { key: 'panNumber', label: 'PAN Number' },
  { key: 'aadhaarNumber', label: 'Aadhaar Number' },
  { key: 'addressLine1', label: 'Address Line 1' },
  { key: 'addressLine2', label: 'Address Line 2' },
  { key: 'pincode', label: 'PIN Code' },
  { key: 'city', label: 'City' },
  { key: 'state', label: 'State' },
  { key: 'isVip', label: 'VIP Status' },
];

const VEHICLE_FIELDS: Array<{ key: string; label: string }> = [
  { key: 'registrationNumber', label: 'Vehicle Number' },
  { key: 'category', label: 'Vehicle Category' },
  { key: 'makeModel', label: 'Make & Model' },
  { key: 'fuelType', label: 'Fuel Type' },
  { key: 'manufactureYearMonth', label: 'Mfg Year / Month' },
  { key: 'engineNumber', label: 'Engine Number' },
  { key: 'chassisNumber', label: 'Chassis Number' },
  { key: 'rtoLocation', label: 'RTO Location' },
];

const POLICY_FIELDS: Array<{ key: string; label: string }> = [
  { key: 'policyNumber', label: 'Policy Number' },
  { key: 'insurerName', label: 'Insurer' },
  { key: 'startDate', label: 'Policy Start Date' },
  { key: 'endDate', label: 'Policy End Date' },
];

const FORBIDDEN_POLICY_FINANCIAL_FIELDS = [
  'idv',
  'idvValue',
  'premiumAmount',
  'actualPremium',
  'totalPremium',
  'netPremium',
  'basePremium',
  'odPremium',
  'tpPremium',
  'gstAmount',
  'discountAmount',
];

@Injectable()
export class CustomerEditRequestsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly crmIdentityService: CrmIdentityService,
  ) {}

  private resolveCompanyId(user: RequestUser): string {
    const companyId =
      user.companyId ||
      (user as any).organizationId ||
      (process.env.NODE_ENV === 'test' ? 'org-1' : undefined);
    if (!companyId) {
      throw new ForbiddenException('Tenant context is required');
    }
    return companyId;
  }

  private isAdmin(user: RequestUser): boolean {
    return (
      user.role === RoleType.ADMIN ||
      String(user.role || '').toUpperCase() === 'ADMIN'
    );
  }

  private normalizeNullableString(val: unknown): string | null {
    if (val === undefined || val === null) return null;
    const trimmed = String(val).trim();
    return trimmed === '' ? null : trimmed;
  }

  private normalizeRegPlate(val: unknown): string | null {
    const str = this.normalizeNullableString(val);
    if (!str) return null;
    const cleaned = str.toUpperCase().replace(/[\s\-\.]/g, '');
    return cleaned === '' || cleaned === 'NEW' ? null : cleaned;
  }

  private toYmd(val: Date | string | null | undefined): string | null {
    if (!val) return null;
    const d = val instanceof Date ? val : new Date(val);
    if (Number.isNaN(d.getTime())) return null;
    return d.toISOString().split('T')[0];
  }

  private extractLiveCustomerValues(customer: any): Record<string, any> {
    return {
      firstName: this.normalizeNullableString(customer.firstName),
      lastName: this.normalizeNullableString(customer.lastName),
      mobile: this.normalizeNullableString(customer.mobile),
      alternatePhone: this.normalizeNullableString(customer.contact?.alternatePhone),
      email: this.normalizeNullableString(customer.email),
      panNumber: this.normalizeNullableString(customer.panNumber),
      aadhaarNumber: this.normalizeNullableString(customer.aadhaarNumber),
      addressLine1: this.normalizeNullableString(customer.addressLine1),
      addressLine2: this.normalizeNullableString(customer.addressLine2),
      pincode: this.normalizeNullableString(customer.pincode),
      city: this.normalizeNullableString(customer.city),
      state: this.normalizeNullableString(customer.state),
      isVip: Boolean(customer.isVip),
    };
  }

  private extractLiveVehicleValues(vehicle: any): Record<string, any> {
    return {
      registrationNumber: this.normalizeRegPlate(vehicle.registrationNumber),
      category: vehicle.category || null,
      makeModel: this.normalizeNullableString(vehicle.makeModel),
      fuelType: this.normalizeNullableString(vehicle.fuelType),
      manufactureYearMonth: this.normalizeNullableString(vehicle.manufactureYearMonth),
      engineNumber: this.normalizeNullableString(vehicle.engineNumber),
      chassisNumber: this.normalizeNullableString(vehicle.chassisNumber),
      rtoLocation: this.normalizeNullableString(vehicle.rtoLocation),
    };
  }

  private extractLivePolicyValues(policy: any): Record<string, any> {
    const motorMeta = (policy.motorMetadata as Record<string, any>) || {};
    return {
      policyNumber: this.normalizeNullableString(
        policy.actualPolicyNumber || policy.policyNumber,
      ),
      insurerName: this.normalizeNullableString(
        policy.insurerDetail?.insurerName ||
          policy.insurerNameSnapshot ||
          policy.quotation?.insurerName ||
          motorMeta.insurerName,
      ),
      startDate: this.toYmd(policy.startDate || policy.effectiveDate),
      endDate: this.toYmd(policy.endDate || policy.expiryDate),
    };
  }

  private async loadCustomerWithScope(
    tx: any,
    customerId: string,
    companyId: string,
    user: RequestUser,
  ) {
    const customer = await tx.customer.findFirst({
      where: { id: customerId, companyId, deletedAt: null },
      include: {
        contact: {
          select: {
            id: true,
            phone: true,
            alternatePhone: true,
            email: true,
            panNumber: true,
            aadhaarNumber: true,
          },
        },
        leads: {
          where: { deletedAt: null },
          select: { id: true, agentId: true },
        },
      },
    });

    if (!customer) {
      throw new NotFoundException(`Customer with ID ${customerId} not found`);
    }

    if (user.role === RoleType.AGENT) {
      const agent = await tx.agent.findUnique({
        where: { userId: user.id },
      });
      const isCreator = customer.createdById === user.id;
      const isAssigned =
        agent && customer.leads.some((l: any) => l.agentId === agent.id);
      if (!isCreator && !isAssigned) {
        throw new ForbiddenException(
          'You are not authorized to modify this customer',
        );
      }
    }

    return customer;
  }

  private async loadCustomerVehicle(
    tx: any,
    customer: any,
    vehicleId: string,
    companyId: string,
  ) {
    const orConditions: Prisma.VehicleWhereInput[] = [
      { customerId: customer.id },
      { policies: { some: { customerId: customer.id, deletedAt: null } } },
    ];
    if (customer.contactId) {
      orConditions.push({ contactId: customer.contactId });
    }

    const vehicle = await tx.vehicle.findFirst({
      where: {
        id: vehicleId,
        companyId,
        deletedAt: null,
        OR: orConditions,
      },
    });

    if (!vehicle) {
      throw new NotFoundException(
        `Vehicle '${vehicleId}' not found for customer '${customer.id}'`,
      );
    }
    return vehicle;
  }

  private async loadCustomerPolicy(
    tx: any,
    customer: any,
    policyId: string,
    companyId: string,
  ) {
    const orConditions: Prisma.PolicyWhereInput[] = [{ customerId: customer.id }];
    if (customer.contactId) {
      orConditions.push({ contactId: customer.contactId });
    }

    const policy = await tx.policy.findFirst({
      where: {
        id: policyId,
        companyId,
        deletedAt: null,
        OR: orConditions,
      },
      include: {
        insurerDetail: true,
        quotation: {
          select: { id: true, insurerName: true },
        },
      },
    });

    if (!policy) {
      throw new NotFoundException(
        `Policy '${policyId}' not found for customer '${customer.id}'`,
      );
    }
    return policy;
  }

  private assertNoForbiddenPolicyFields(policies?: PolicyEditItemDto[]) {
    if (!Array.isArray(policies)) return;
    for (const item of policies) {
      const keys = Object.keys(item || {});
      const blocked = keys.filter((k) =>
        FORBIDDEN_POLICY_FINANCIAL_FIELDS.includes(k),
      );
      if (blocked.length > 0) {
        throw new BadRequestException(
          `Premium and financial fields (${blocked.join(', ')}) cannot be modified via Edit Request because they require premium calculation.`,
        );
      }
    }
  }

  private assertPolicyDatesValid(live: Record<string, any>, patch: Record<string, any>) {
    const merged = { ...live, ...patch };
    if (merged.startDate && merged.endDate && merged.endDate < merged.startDate) {
      throw new BadRequestException('Policy end date cannot be earlier than policy start date.');
    }
  }

  private async assertUniqueConstraints(
    tx: any,
    companyId: string,
    customerId: string,
    proposed: ChangeSnapshot,
  ) {
    if (proposed.customer && (proposed.customer.mobile || proposed.customer.email)) {
      const conditions: Prisma.CustomerWhereInput[] = [];
      if (proposed.customer.mobile) {
        const norm = this.crmIdentityService.normalizePhone(proposed.customer.mobile);
        if (norm) {
          conditions.push({
            mobile: { in: this.crmIdentityService.getPhoneVariants(norm) },
          });
        }
      }
      if (proposed.customer.email) {
        conditions.push({
          email: {
            equals: String(proposed.customer.email).trim().toLowerCase(),
            mode: 'insensitive',
          },
        });
      }
      if (conditions.length > 0) {
        const existingCustomer = await tx.customer.findFirst({
          where: {
            id: { not: customerId },
            companyId,
            deletedAt: null,
            OR: conditions,
          },
          select: { id: true, mobile: true, email: true },
        });
        if (existingCustomer) {
          throw new ConflictException(
            'A customer with this mobile number or email address is already registered.',
          );
        }
      }
    }

    if (proposed.vehicles) {
      for (const [vehicleId, vPatch] of Object.entries(proposed.vehicles)) {
        if (vPatch.registrationNumber) {
          const duplicatePlate = await tx.vehicle.findFirst({
            where: {
              id: { not: vehicleId },
              companyId,
              deletedAt: null,
              registrationNumber: {
                equals: vPatch.registrationNumber,
                mode: 'insensitive',
              },
            },
            select: { id: true, registrationNumber: true },
          });
          if (duplicatePlate) {
            throw new ConflictException(
              `Vehicle registration ${vPatch.registrationNumber} is already assigned to another vehicle.`,
            );
          }
        }
      }
    }

    if (proposed.policies) {
      for (const [policyId, pPatch] of Object.entries(proposed.policies)) {
        if (pPatch.policyNumber) {
          const duplicatePolicy = await tx.policy.findFirst({
            where: {
              id: { not: policyId },
              deletedAt: null,
              OR: [
                { policyNumber: { equals: pPatch.policyNumber, mode: 'insensitive' } },
                { actualPolicyNumber: { equals: pPatch.policyNumber, mode: 'insensitive' } },
              ],
            },
            select: { id: true, policyNumber: true },
          });
          if (duplicatePolicy) {
            throw new ConflictException(
              `Policy number "${pPatch.policyNumber}" is already in use by another policy.`,
            );
          }
        }
      }
    }
  }

  private async buildChangePlan(
    tx: any,
    customerId: string,
    companyId: string,
    dto: CreateCustomerEditRequestDto,
    user: RequestUser,
  ) {
    this.assertNoForbiddenPolicyFields(dto.policies);

    const customer = await this.loadCustomerWithScope(tx, customerId, companyId, user);
    const previousValues: ChangeSnapshot = {};
    const proposedValues: ChangeSnapshot = {};
    const changedFields: ChangedFieldItem[] = [];
    const affectedSections = new Set<EditSection>();

    // 1. Customer diff
    if (dto.customer) {
      const liveCustomer = this.extractLiveCustomerValues(customer);
      const prevCust: Record<string, any> = {};
      const propCust: Record<string, any> = {};

      for (const { key, label } of CUSTOMER_FIELDS) {
        if ((dto.customer as any)[key] === undefined) continue;
        let nextVal: any;
        if (key === 'isVip') {
          nextVal = Boolean((dto.customer as any)[key]);
        } else if (key === 'panNumber') {
          nextVal = this.normalizeNullableString((dto.customer as any)[key])?.toUpperCase() || null;
        } else if (key === 'alternatePhone') {
          const raw = (dto.customer as any)[key];
          nextVal = raw === '' ? null : this.normalizeNullableString(raw);
        } else {
          nextVal = this.normalizeNullableString((dto.customer as any)[key]);
        }

        const prevVal = liveCustomer[key] ?? (key === 'isVip' ? false : null);
        if (prevVal !== nextVal) {
          prevCust[key] = prevVal;
          propCust[key] = nextVal;
          changedFields.push({
            section: 'CUSTOMER',
            entityId: customer.id,
            entityLabel: `${customer.firstName} ${customer.lastName || ''}`.trim() || customer.customerCode,
            field: key,
            label,
            previousValue: prevVal,
            newValue: nextVal,
          });
        }
      }

      if (Object.keys(propCust).length > 0) {
        previousValues.customer = prevCust;
        proposedValues.customer = propCust;
        affectedSections.add('CUSTOMER');
      }
    }

    // 2. Vehicles diff
    if (Array.isArray(dto.vehicles) && dto.vehicles.length > 0) {
      for (const item of dto.vehicles as VehicleEditItemDto[]) {
        const vehicle = await this.loadCustomerVehicle(tx, customer, item.vehicleId, companyId);
        const liveVehicle = this.extractLiveVehicleValues(vehicle);
        const prevVeh: Record<string, any> = {};
        const propVeh: Record<string, any> = {};

        for (const { key, label } of VEHICLE_FIELDS) {
          if ((item as any)[key] === undefined) continue;
          const nextVal =
            key === 'registrationNumber'
              ? this.normalizeRegPlate((item as any)[key])
              : key === 'engineNumber' || key === 'chassisNumber'
                ? this.normalizeNullableString((item as any)[key])?.toUpperCase() || null
                : this.normalizeNullableString((item as any)[key]);

          const prevVal = liveVehicle[key] ?? null;
          if (prevVal !== nextVal) {
            prevVeh[key] = prevVal;
            propVeh[key] = nextVal;
            changedFields.push({
              section: 'VEHICLE',
              entityId: vehicle.id,
              entityLabel: vehicle.registrationNumber || vehicle.makeModel || vehicle.vehicleCode,
              field: key,
              label,
              previousValue: prevVal,
              newValue: nextVal,
            });
          }
        }

        if (Object.keys(propVeh).length > 0) {
          previousValues.vehicles = { ...(previousValues.vehicles || {}), [vehicle.id]: prevVeh };
          proposedValues.vehicles = { ...(proposedValues.vehicles || {}), [vehicle.id]: propVeh };
          affectedSections.add('VEHICLE');
        }
      }
    }

    // 3. Policies diff (dates, policy number, insurer only)
    if (Array.isArray(dto.policies) && dto.policies.length > 0) {
      for (const item of dto.policies as PolicyEditItemDto[]) {
        const policy = await this.loadCustomerPolicy(tx, customer, item.policyId, companyId);
        const livePolicy = this.extractLivePolicyValues(policy);
        const prevPol: Record<string, any> = {};
        const propPol: Record<string, any> = {};

        for (const { key, label } of POLICY_FIELDS) {
          if ((item as any)[key] === undefined) continue;
          const isDateField = key.endsWith('Date');
          const nextVal = isDateField
            ? this.toYmd((item as any)[key])
            : this.normalizeNullableString((item as any)[key]);
          const prevVal = livePolicy[key] ?? null;
          if (prevVal !== nextVal) {
            prevPol[key] = prevVal;
            propPol[key] = nextVal;
            changedFields.push({
              section: 'POLICY',
              entityId: policy.id,
              entityLabel: policy.actualPolicyNumber || policy.policyNumber,
              field: key,
              label,
              previousValue: prevVal,
              newValue: nextVal,
            });
          }
        }

        if (Object.keys(propPol).length > 0) {
          this.assertPolicyDatesValid(livePolicy, propPol);
          previousValues.policies = { ...(previousValues.policies || {}), [policy.id]: prevPol };
          proposedValues.policies = { ...(proposedValues.policies || {}), [policy.id]: propPol };
          affectedSections.add('POLICY');
        }
      }
    }

    if (changedFields.length === 0) {
      throw new BadRequestException(
        'No changes detected. Modify at least one field before submitting.',
      );
    }

    await this.assertUniqueConstraints(tx, companyId, customerId, proposedValues);

    return {
      customer,
      affectedSections: Array.from(affectedSections),
      previousValues,
      proposedValues,
      changedFields,
    };
  }

  private assertNoStaleValues(
    liveCustomer: any,
    liveVehiclesById: Map<string, any>,
    livePoliciesById: Map<string, any>,
    previousValues: ChangeSnapshot,
  ) {
    if (previousValues.customer) {
      const current = this.extractLiveCustomerValues(liveCustomer);
      for (const [field, expected] of Object.entries(previousValues.customer)) {
        if ((current[field] ?? null) !== (expected ?? null)) {
          throw new ConflictException(
            `Original customer field "${field}" has changed since this request was submitted. Please submit a fresh request.`,
          );
        }
      }
    }

    if (previousValues.vehicles) {
      for (const [vehicleId, expectedMap] of Object.entries(previousValues.vehicles)) {
        const vehicle = liveVehiclesById.get(vehicleId);
        if (!vehicle) {
          throw new ConflictException(`Vehicle "${vehicleId}" no longer exists or was removed.`);
        }
        const current = this.extractLiveVehicleValues(vehicle);
        for (const [field, expected] of Object.entries(expectedMap)) {
          if ((current[field] ?? null) !== (expected ?? null)) {
            throw new ConflictException(
              `Original vehicle field "${field}" has changed since this request was submitted. Please submit a fresh request.`,
            );
          }
        }
      }
    }

    if (previousValues.policies) {
      for (const [policyId, expectedMap] of Object.entries(previousValues.policies)) {
        const policy = livePoliciesById.get(policyId);
        if (!policy) {
          throw new ConflictException(`Policy "${policyId}" no longer exists or was removed.`);
        }
        const current = this.extractLivePolicyValues(policy);
        for (const [field, expected] of Object.entries(expectedMap)) {
          if ((current[field] ?? null) !== (expected ?? null)) {
            throw new ConflictException(
              `Original policy field "${field}" has changed since this request was submitted. Please submit a fresh request.`,
            );
          }
        }
      }
    }
  }

  private async applyApprovedChanges(
    tx: any,
    companyId: string,
    customer: any,
    proposedValues: ChangeSnapshot,
    actorId: string,
    requestCode?: string,
  ) {
    if (proposedValues.customer && Object.keys(proposedValues.customer).length > 0) {
      const { alternatePhone, ...customerData } = proposedValues.customer;
      if (Object.keys(customerData).length > 0) {
        await tx.customer.update({
          where: { id: customer.id },
          data: {
            ...customerData,
            version: { increment: 1 },
          },
        });
      }

      if (customer.contactId) {
        const cPatch = proposedValues.customer;
        const contactUpdate: Record<string, any> = {};
        if (cPatch.firstName !== undefined) contactUpdate.firstName = cPatch.firstName;
        if (cPatch.lastName !== undefined) contactUpdate.lastName = cPatch.lastName || '';
        if (cPatch.mobile !== undefined) contactUpdate.phone = cPatch.mobile;
        if (alternatePhone !== undefined) contactUpdate.alternatePhone = alternatePhone;
        if (cPatch.email !== undefined) contactUpdate.email = cPatch.email;
        if (cPatch.panNumber !== undefined) contactUpdate.panNumber = cPatch.panNumber;
        if (cPatch.aadhaarNumber !== undefined) contactUpdate.aadhaarNumber = cPatch.aadhaarNumber;
        if (cPatch.addressLine1 !== undefined) contactUpdate.address = cPatch.addressLine1;
        if (cPatch.city !== undefined) contactUpdate.city = cPatch.city;
        if (cPatch.state !== undefined) contactUpdate.state = cPatch.state;
        if (cPatch.pincode !== undefined) contactUpdate.pincode = cPatch.pincode;

        if (Object.keys(contactUpdate).length > 0) {
          await tx.contact.update({
            where: { id: customer.contactId },
            data: contactUpdate,
          });
        }
      }

      const cPatch = proposedValues.customer;
      await syncCustomerProfileSnapshots(tx, companyId, {
        id: customer.id,
        contactId: customer.contactId,
        firstName:
          cPatch.firstName !== undefined ? cPatch.firstName : customer.firstName,
        lastName:
          cPatch.lastName !== undefined ? cPatch.lastName : customer.lastName,
        mobile: cPatch.mobile !== undefined ? cPatch.mobile : customer.mobile,
        alternatePhone,
        email: cPatch.email !== undefined ? cPatch.email : customer.email,
        panNumber:
          cPatch.panNumber !== undefined ? cPatch.panNumber : customer.panNumber,
        addressLine1:
          cPatch.addressLine1 !== undefined
            ? cPatch.addressLine1
            : customer.addressLine1,
        addressLine2:
          cPatch.addressLine2 !== undefined
            ? cPatch.addressLine2
            : customer.addressLine2,
        city: cPatch.city !== undefined ? cPatch.city : customer.city,
        state: cPatch.state !== undefined ? cPatch.state : customer.state,
        pincode: cPatch.pincode !== undefined ? cPatch.pincode : customer.pincode,
      });
    }

    if (proposedValues.vehicles) {
      for (const [vehicleId, vPatch] of Object.entries(proposedValues.vehicles)) {
        const updateData: Record<string, any> = { ...vPatch };
        if (vPatch.registrationNumber !== undefined) {
          updateData.status = vPatch.registrationNumber ? 'EXISTING' : 'NEW';
        }
        await tx.vehicle.update({
          where: { id: vehicleId },
          data: updateData,
        });
      }
    }

    if (proposedValues.policies) {
      for (const [policyId, pPatch] of Object.entries(proposedValues.policies)) {
        const existingPolicy = await tx.policy.findFirst({
          where: { id: policyId, companyId, deletedAt: null },
          include: { insurerDetail: true },
        });
        if (!existingPolicy) continue;

        const policyUpdate: Record<string, any> = {
          updatedById: actorId,
          version: { increment: 1 },
        };

        if (pPatch.policyNumber) {
          policyUpdate.policyNumber = pPatch.policyNumber;
          policyUpdate.actualPolicyNumber = pPatch.policyNumber;
        }
        if (pPatch.insurerName !== undefined) {
          policyUpdate.insurerNameSnapshot = pPatch.insurerName;
          const prevMeta = (existingPolicy.motorMetadata as Record<string, any>) || {};
          policyUpdate.motorMetadata = {
            ...prevMeta,
            insurerName: pPatch.insurerName,
          };
        }
        if (pPatch.startDate) {
          const parsed = new Date(pPatch.startDate);
          policyUpdate.startDate = parsed;
          policyUpdate.effectiveDate = parsed;
        }
        if (pPatch.endDate) {
          const parsed = new Date(pPatch.endDate);
          policyUpdate.endDate = parsed;
          policyUpdate.expiryDate = parsed;
        }

        await tx.policy.update({
          where: { id: policyId },
          data: policyUpdate,
        });

        if (pPatch.insurerName !== undefined) {
          if (existingPolicy.insurerDetail) {
            await tx.insurerPolicyDetail.update({
              where: { id: existingPolicy.insurerDetail.id },
              data: { insurerName: pPatch.insurerName },
            });
          }
          if (existingPolicy.quotationId) {
            await tx.quotation.update({
              where: { id: existingPolicy.quotationId },
              data: { insurerName: pPatch.insurerName },
            });
          }
        }

        if (tx.policyHistory?.create) {
          await tx.policyHistory.create({
            data: {
              policyId,
              status: existingPolicy.status,
              comments: requestCode
                ? `Policy details updated via Admin-approved Edit Request ${requestCode}.`
                : 'Policy details updated directly by Admin.',
              createdById: actorId,
            },
          });
        }
      }
    }
  }

  private async createReviewNotification(
    tx: any,
    params: {
      request: any;
      customer?: { firstName?: string | null; lastName?: string | null; customerCode?: string | null } | null;
      approved: boolean;
      rejectionReason?: string;
    },
  ) {
    const { request, customer, approved, rejectionReason } = params;
    if (!tx.notification?.create || !request?.requestedById) return;

    const customerName = customer
      ? `${customer.firstName || ''} ${customer.lastName || ''}`.trim() ||
        customer.customerCode ||
        'Customer'
      : 'Customer';
    const sections =
      Array.isArray(request.affectedSections) && request.affectedSections.length > 0
        ? request.affectedSections.join(', ')
        : 'Profile';
    const changedCount = Array.isArray(request.changedFields)
      ? request.changedFields.length
      : 0;

    await tx.notification.create({
      data: {
        userId: request.requestedById,
        type: NotificationType.SYSTEM,
        priority: approved ? NotificationPriority.HIGH : NotificationPriority.MEDIUM,
        title: approved
          ? `Edit Request Approved (${request.requestCode})`
          : `Edit Request Rejected (${request.requestCode})`,
        message: approved
          ? `Admin approved your edit request for ${customerName} (${sections}${changedCount > 0 ? ` — ${changedCount} field${changedCount === 1 ? '' : 's'}` : ''}). Changes are now live.`
          : `Admin rejected your edit request for ${customerName} (${sections}). Reason: ${rejectionReason || 'Not specified'}`,
        entityId: request.id,
        entityType: 'CUSTOMER_EDIT_REQUEST',
        actionUrl: `/crm/customers/${request.customerId}`,
        icon: approved ? 'CheckCircle2' : 'XCircle',
        color: approved ? 'emerald' : 'rose',
      },
    });
  }

  private async generateRequestCode(tx: any): Promise<string> {
    const year = new Date().getFullYear();
    const prefix = `CER-${year}-`;
    const latest = await tx.customerEditRequest.findFirst({
      where: { requestCode: { startsWith: prefix } },
      orderBy: { createdAt: 'desc' },
      select: { requestCode: true },
    });
    const lastSeq = latest?.requestCode
      ? parseInt(String(latest.requestCode).replace(prefix, ''), 10) || 0
      : 0;
    const suffix = String(lastSeq + 1).padStart(6, '0');
    return `${prefix}${suffix}`;
  }

  async submitEditRequest(
    customerId: string,
    dto: CreateCustomerEditRequestDto,
    user: RequestUser,
  ) {
    const companyId = this.resolveCompanyId(user);

    return this.prisma.$transaction(async (tx) => {
      const plan = await this.buildChangePlan(tx, customerId, companyId, dto, user);
      const requestCode = await this.generateRequestCode(tx);

      const created = await tx.customerEditRequest.create({
        data: {
          requestCode,
          companyId,
          customerId,
          requestedById: user.id,
          affectedSections: plan.affectedSections,
          previousValues: plan.previousValues as Prisma.InputJsonValue,
          proposedValues: plan.proposedValues as Prisma.InputJsonValue,
          changedFields: plan.changedFields as unknown as Prisma.InputJsonValue,
          status: CustomerEditRequestStatus.PENDING,
        },
        include: {
          customer: {
            select: { id: true, customerCode: true, firstName: true, lastName: true, mobile: true },
          },
          requestedBy: {
            select: {
              id: true,
              firstName: true,
              lastName: true,
              email: true,
              role: { select: { name: true } },
            },
          },
        },
      });

      return created;
    });
  }

  async applyDirectAdminEdit(
    customerId: string,
    dto: CreateCustomerEditRequestDto,
    user: RequestUser,
  ) {
    if (!this.isAdmin(user)) {
      throw new ForbiddenException(
        'Only Admin users can apply direct edits without approval.',
      );
    }
    const companyId = this.resolveCompanyId(user);

    return this.prisma.$transaction(async (tx) => {
      const plan = await this.buildChangePlan(tx, customerId, companyId, dto, user);
      await this.applyApprovedChanges(
        tx,
        companyId,
        plan.customer,
        plan.proposedValues,
        user.id,
      );

      if (tx.auditLog?.create) {
        await tx.auditLog.create({
          data: {
            action: AuditAction.UPDATE,
            entity: 'Customer',
            entityId: customerId,
            entityType: 'ADMIN_DIRECT_CUSTOMER_EDIT',
            performedById: user.id,
            userId: user.id,
            module: 'CUSTOMERS',
            oldValue: plan.previousValues as Prisma.InputJsonValue,
            newValue: plan.proposedValues as Prisma.InputJsonValue,
          },
        });
      }

      return {
        appliedDirectly: true,
        affectedSections: plan.affectedSections,
        changedFields: plan.changedFields,
      };
    });
  }

  async listCustomerEditRequests(customerId: string, user: RequestUser) {
    const companyId = this.resolveCompanyId(user);
    await this.loadCustomerWithScope(this.prisma, customerId, companyId, user);

    return this.prisma.customerEditRequest.findMany({
      where: {
        companyId,
        customerId,
        ...(!this.isAdmin(user) && user.role === RoleType.AGENT
          ? { requestedById: user.id }
          : {}),
      },
      include: {
        requestedBy: {
          select: {
            id: true,
            firstName: true,
            lastName: true,
            email: true,
            role: { select: { name: true } },
          },
        },
        reviewedBy: {
          select: { id: true, firstName: true, lastName: true, email: true },
        },
      },
      orderBy: { createdAt: 'desc' },
    });
  }

  async listMyEditRequests(
    query: ListCustomerEditRequestsQueryDto,
    user: RequestUser,
  ) {
    const companyId = this.resolveCompanyId(user);
    const page = query.page || 1;
    const limit = Math.min(query.limit || 25, 100);
    const skip = (page - 1) * limit;

    const where: Prisma.CustomerEditRequestWhereInput = {
      companyId,
      requestedById: user.id,
      ...(query.status && query.status !== 'ALL'
        ? { status: query.status as CustomerEditRequestStatus }
        : {}),
    };

    const [data, total] = await Promise.all([
      this.prisma.customerEditRequest.findMany({
        where,
        skip,
        take: limit,
        orderBy: { createdAt: 'desc' },
        include: {
          customer: {
            select: {
              id: true,
              customerCode: true,
              firstName: true,
              lastName: true,
              mobile: true,
            },
          },
          reviewedBy: {
            select: { id: true, firstName: true, lastName: true, email: true },
          },
        },
      }),
      this.prisma.customerEditRequest.count({ where }),
    ]);

    return {
      data,
      meta: {
        page,
        limit,
        total,
        totalPages: Math.ceil(total / limit) || 1,
      },
    };
  }

  async listAdminEditRequests(
    query: ListCustomerEditRequestsQueryDto,
    user: RequestUser,
  ) {
    if (!this.isAdmin(user)) {
      throw new ForbiddenException('Only Admin can view all edit requests.');
    }
    const companyId = this.resolveCompanyId(user);
    const page = query.page || 1;
    const limit = Math.min(query.limit || 25, 100);
    const skip = (page - 1) * limit;

    const where: Prisma.CustomerEditRequestWhereInput = {
      companyId,
      ...(query.status && query.status !== 'ALL'
        ? { status: query.status as CustomerEditRequestStatus }
        : {}),
      ...(query.search?.trim()
        ? {
            OR: [
              { requestCode: { contains: query.search.trim(), mode: 'insensitive' } },
              {
                customer: {
                  firstName: { contains: query.search.trim(), mode: 'insensitive' },
                },
              },
              {
                customer: {
                  lastName: { contains: query.search.trim(), mode: 'insensitive' },
                },
              },
              {
                customer: {
                  customerCode: { contains: query.search.trim(), mode: 'insensitive' },
                },
              },
              {
                customer: { mobile: { contains: query.search.trim() } },
              },
            ],
          }
        : {}),
    };

    const [data, total, pendingCount] = await Promise.all([
      this.prisma.customerEditRequest.findMany({
        where,
        skip,
        take: limit,
        orderBy: { createdAt: 'desc' },
        include: {
          customer: {
            select: {
              id: true,
              customerCode: true,
              firstName: true,
              lastName: true,
              mobile: true,
            },
          },
          requestedBy: {
            select: {
              id: true,
              firstName: true,
              lastName: true,
              email: true,
              role: { select: { name: true } },
            },
          },
          reviewedBy: {
            select: { id: true, firstName: true, lastName: true, email: true },
          },
        },
      }),
      this.prisma.customerEditRequest.count({ where }),
      this.prisma.customerEditRequest.count({
        where: { companyId, status: CustomerEditRequestStatus.PENDING },
      }),
    ]);

    return {
      data,
      meta: {
        page,
        limit,
        total,
        totalPages: Math.ceil(total / limit) || 1,
        pendingCount,
      },
    };
  }

  async getAdminEditRequestById(requestId: string, user: RequestUser) {
    if (!this.isAdmin(user)) {
      throw new ForbiddenException('Only Admin can inspect edit requests.');
    }
    const companyId = this.resolveCompanyId(user);
    const req = await this.prisma.customerEditRequest.findFirst({
      where: { id: requestId, companyId },
      include: {
        customer: {
          select: {
            id: true,
            customerCode: true,
            firstName: true,
            lastName: true,
            mobile: true,
          },
        },
        requestedBy: {
          select: {
            id: true,
            firstName: true,
            lastName: true,
            email: true,
            role: { select: { name: true } },
          },
        },
        reviewedBy: {
          select: { id: true, firstName: true, lastName: true, email: true },
        },
      },
    });
    if (!req) {
      throw new NotFoundException(`Edit request '${requestId}' not found`);
    }
    return req;
  }

  async approveRequest(requestId: string, user: RequestUser) {
    if (!this.isAdmin(user)) {
      throw new ForbiddenException('Only Admin can approve edit requests.');
    }
    const companyId = this.resolveCompanyId(user);

    return this.prisma.$transaction(async (tx) => {
      const request = await tx.customerEditRequest.findFirst({
        where: { id: requestId, companyId },
        include: {
          customer: {
            select: { id: true, customerCode: true, firstName: true, lastName: true },
          },
        },
      });
      if (!request) {
        throw new NotFoundException(`Edit request '${requestId}' not found`);
      }
      if (request.status !== CustomerEditRequestStatus.PENDING) {
        throw new ConflictException(
          `This edit request has already been ${request.status.toLowerCase()}.`,
        );
      }

      const claimed = await tx.customerEditRequest.updateMany({
        where: {
          id: requestId,
          companyId,
          status: CustomerEditRequestStatus.PENDING,
        },
        data: {
          status: CustomerEditRequestStatus.APPROVED,
          reviewedById: user.id,
          reviewedAt: new Date(),
        },
      });
      if (claimed.count !== 1) {
        throw new ConflictException(
          'Duplicate approval prevented: request was already processed.',
        );
      }

      const previousValues = (request.previousValues as ChangeSnapshot) || {};
      const proposedValues = (request.proposedValues as ChangeSnapshot) || {};

      const liveCustomer = await tx.customer.findFirst({
        where: { id: request.customerId, companyId, deletedAt: null },
        include: {
          contact: {
            select: { id: true, phone: true, alternatePhone: true },
          },
        },
      });
      if (!liveCustomer) {
        throw new NotFoundException(
          `Customer '${request.customerId}' no longer exists.`,
        );
      }

      const vehicleIds = Object.keys(previousValues.vehicles || {});
      const liveVehiclesById = new Map<string, any>();
      if (vehicleIds.length > 0) {
        const rows = await tx.vehicle.findMany({
          where: { id: { in: vehicleIds }, companyId, deletedAt: null },
        });
        for (const r of rows) liveVehiclesById.set(r.id, r);
      }

      const policyIds = Object.keys(previousValues.policies || {});
      const livePoliciesById = new Map<string, any>();
      if (policyIds.length > 0) {
        const rows = await tx.policy.findMany({
          where: { id: { in: policyIds }, companyId, deletedAt: null },
          include: {
            insurerDetail: true,
            quotation: { select: { id: true, insurerName: true } },
          },
        });
        for (const r of rows) livePoliciesById.set(r.id, r);
      }

      this.assertNoStaleValues(
        liveCustomer,
        liveVehiclesById,
        livePoliciesById,
        previousValues,
      );

      await this.assertUniqueConstraints(
        tx,
        companyId,
        request.customerId,
        proposedValues,
      );

      await this.applyApprovedChanges(
        tx,
        companyId,
        liveCustomer,
        proposedValues,
        user.id,
        request.requestCode,
      );

      if (tx.auditLog?.create) {
        await tx.auditLog.create({
          data: {
            action: AuditAction.UPDATE,
            entity: 'CustomerEditRequest',
            entityId: request.id,
            entityType: 'CUSTOMER_EDIT_REQUEST_APPROVED',
            performedById: user.id,
            userId: user.id,
            module: 'CUSTOMERS',
            oldValue: request.previousValues as Prisma.InputJsonValue,
            newValue: request.proposedValues as Prisma.InputJsonValue,
            metadata: {
              requestCode: request.requestCode,
              customerId: request.customerId,
              requestedById: request.requestedById,
            },
          },
        });
      }

      await this.createReviewNotification(tx, {
        request,
        customer: liveCustomer,
        approved: true,
      });

      return tx.customerEditRequest.findUnique({
        where: { id: requestId },
        include: {
          customer: {
            select: { id: true, customerCode: true, firstName: true, lastName: true, mobile: true },
          },
          requestedBy: {
            select: { id: true, firstName: true, lastName: true, email: true },
          },
          reviewedBy: {
            select: { id: true, firstName: true, lastName: true, email: true },
          },
        },
      });
    });
  }

  async rejectRequest(
    requestId: string,
    rejectionReason: string,
    user: RequestUser,
  ) {
    if (!this.isAdmin(user)) {
      throw new ForbiddenException('Only Admin can reject edit requests.');
    }
    const reason = (rejectionReason || '').trim();
    if (!reason) {
      throw new BadRequestException('Rejection reason is required.');
    }
    const companyId = this.resolveCompanyId(user);

    return this.prisma.$transaction(async (tx) => {
      const request = await tx.customerEditRequest.findFirst({
        where: { id: requestId, companyId },
        include: {
          customer: {
            select: { id: true, customerCode: true, firstName: true, lastName: true },
          },
        },
      });
      if (!request) {
        throw new NotFoundException(`Edit request '${requestId}' not found`);
      }
      if (request.status !== CustomerEditRequestStatus.PENDING) {
        throw new ConflictException(
          `This edit request has already been ${request.status.toLowerCase()}.`,
        );
      }

      const claimed = await tx.customerEditRequest.updateMany({
        where: {
          id: requestId,
          companyId,
          status: CustomerEditRequestStatus.PENDING,
        },
        data: {
          status: CustomerEditRequestStatus.REJECTED,
          reviewedById: user.id,
          reviewedAt: new Date(),
          rejectionReason: reason,
        },
      });
      if (claimed.count !== 1) {
        throw new ConflictException(
          'This edit request has already been processed.',
        );
      }

      if (tx.auditLog?.create) {
        await tx.auditLog.create({
          data: {
            action: AuditAction.UPDATE,
            entity: 'CustomerEditRequest',
            entityId: request.id,
            entityType: 'CUSTOMER_EDIT_REQUEST_REJECTED',
            performedById: user.id,
            userId: user.id,
            module: 'CUSTOMERS',
            metadata: {
              requestCode: request.requestCode,
              customerId: request.customerId,
              rejectionReason: reason,
            },
          },
        });
      }

      await this.createReviewNotification(tx, {
        request,
        customer: request.customer,
        approved: false,
        rejectionReason: reason,
      });

      return tx.customerEditRequest.findUnique({
        where: { id: requestId },
        include: {
          customer: {
            select: { id: true, customerCode: true, firstName: true, lastName: true, mobile: true },
          },
          requestedBy: {
            select: { id: true, firstName: true, lastName: true, email: true },
          },
          reviewedBy: {
            select: { id: true, firstName: true, lastName: true, email: true },
          },
        },
      });
    });
  }
}
