import {
  Injectable,
  NotFoundException,
  BadRequestException,
  ForbiddenException,
  ConflictException,
} from '@nestjs/common';
import { PrismaService } from '../../../database/prisma.service';
import { EndorsementType, EndorsementStatus, Prisma } from '@prisma/client';
import { PaginationDto } from '../../../common/pagination/pagination.dto';
import { PaginatedResponseDto } from '../../../common/pagination/paginated-response.dto';
import { NumberingEngineService } from '../../administration/services/numbering-engine/numbering-engine.service';

@Injectable()
export class EndorsementService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly numberingEngine: NumberingEngineService,
  ) {}

  private async generateEndNumber(): Promise<string> {
    return this.numberingEngine.generateNext('ENDORSEMENT');
  }

  /**
   * Computes Pro-Rata Premium Differential based on remaining policy coverage days.
   * GST @ 18% is applied strictly to taxable differential.
   */
  async calculateProRataPremium(
    policyId: string,
    newAnnualPremium: number,
    actor?: any,
  ) {
    const policy = await this.prisma.policy.findUnique({
      where: { id: policyId },
    });

    if (!policy || (policy as any).deletedAt) {
      throw new NotFoundException(`Policy with ID ${policyId} not found`);
    }

    const actorCompanyId =
      actor?.companyId || actor?.organizationId || actor?.user?.companyId;
    if (
      actorCompanyId &&
      policy.companyId &&
      policy.companyId !== actorCompanyId
    ) {
      throw new ForbiddenException('Policy belongs to another organization');
    }

    const now = new Date();
    const expiryTime = new Date(policy.expiryDate).getTime();
    const effectiveTime = new Date(policy.effectiveDate).getTime();
    const currentTime = now.getTime();

    const remainingMs = Math.max(0, expiryTime - currentTime);
    const remainingDays = Math.ceil(remainingMs / (1000 * 60 * 60 * 24));

    const totalTenureMs = Math.max(1, expiryTime - effectiveTime);
    const totalDays = Math.ceil(totalTenureMs / (1000 * 60 * 60 * 24));

    const proRataFactor = Math.min(1, Math.max(0, remainingDays / totalDays));
    const currentBase = Number(policy.premiumAmount || 0);
    const annualDiff = newAnnualPremium - currentBase;

    const proRataNetDifferential =
      Math.round(annualDiff * proRataFactor * 100) / 100;
    const gstAmount = Math.round(proRataNetDifferential * 0.18 * 100) / 100;
    const totalPayable =
      Math.round((proRataNetDifferential + gstAmount) * 100) / 100;

    return {
      policyId,
      currentAnnualPremium: currentBase,
      newAnnualPremium,
      annualDifferential: annualDiff,
      remainingDays,
      totalDays,
      proRataFactor: Number(proRataFactor.toFixed(4)),
      proRataNetDifferential,
      gstAmount,
      totalPayable,
    };
  }

  // ---------------------------------------------------------------------------
  // Type-specific validator dispatcher
  // ---------------------------------------------------------------------------
  private async dispatchEndorsementValidator(
    type: EndorsementType,
    requestedChanges: Record<string, any>,
    policy: any,
    tx: any,
  ): Promise<{
    validatedChanges: Record<string, any>;
    beforeSnapshot: Record<string, any>;
    updateFn: () => Promise<void>;
  }> {
    switch (type) {
      case EndorsementType.CONTACT_CHANGE: {
        const allowed = ['firstName', 'lastName', 'email', 'phone'];
        const contact = await tx.contact.findUnique({
          where: { id: policy.contactId },
        });
        const before = Object.fromEntries(
          allowed.map((k) => [k, contact?.[k]]),
        );
        const validated = Object.fromEntries(
          allowed
            .filter((k) => requestedChanges[k] !== undefined)
            .map((k) => [k, requestedChanges[k]]),
        );
        return {
          validatedChanges: validated,
          beforeSnapshot: before,
          updateFn: async () => {
            if (Object.keys(validated).length > 0) {
              await tx.contact.update({
                where: { id: policy.contactId },
                data: validated,
              });
            }
          },
        };
      }

      case EndorsementType.ADDRESS_CHANGE: {
        const allowed = ['address', 'city', 'state', 'pincode'];
        const contact = await tx.contact.findUnique({
          where: { id: policy.contactId },
        });
        const before = Object.fromEntries(
          allowed.map((k) => [k, contact?.[k]]),
        );
        const validated = Object.fromEntries(
          allowed
            .filter((k) => requestedChanges[k] !== undefined)
            .map((k) => [k, requestedChanges[k]]),
        );
        return {
          validatedChanges: validated,
          beforeSnapshot: before,
          updateFn: async () => {
            if (Object.keys(validated).length > 0) {
              await tx.contact.update({
                where: { id: policy.contactId },
                data: validated,
              });
            }
          },
        };
      }

      case EndorsementType.VEHICLE_CHANGE: {
        const allowed = ['registrationNumber', 'engineNumber', 'chassisNumber'];
        const vehicle = policy.vehicleId
          ? await tx.vehicle.findUnique({ where: { id: policy.vehicleId } })
          : null;
        const before = vehicle
          ? Object.fromEntries(allowed.map((k) => [k, vehicle[k]]))
          : {};
        const validated = Object.fromEntries(
          allowed
            .filter((k) => requestedChanges[k] !== undefined)
            .map((k) => [k, requestedChanges[k]]),
        );
        return {
          validatedChanges: validated,
          beforeSnapshot: before,
          updateFn: async () => {
            if (policy.vehicleId && Object.keys(validated).length > 0) {
              await tx.vehicle.update({
                where: { id: policy.vehicleId },
                data: validated,
              });
            }
          },
        };
      }

      case EndorsementType.OWNER_TRANSFER: {
        // IRDAI Rule: Transfer of ownership resets NCB to 0% unless NCB retention certificate is attached
        const hasNcbRetentionCert = !!requestedChanges.ncbRetentionCertificate;
        const newNcb = hasNcbRetentionCert
          ? requestedChanges.retainedNcb || 0
          : 0;

        const before = {
          contactId: policy.contactId,
          motorMetadata: policy.motorMetadata,
        };

        const validated = {
          newContactId: requestedChanges.newContactId,
          transferDate:
            requestedChanges.transferDate || new Date().toISOString(),
          ncbPercentage: newNcb,
          ncbResetApplied: !hasNcbRetentionCert,
          unearnedNcbRecoveryRequired: !hasNcbRetentionCert,
        };

        return {
          validatedChanges: validated,
          beforeSnapshot: before,
          updateFn: async () => {
            const updatePayload: any = {};
            if (validated.newContactId) {
              updatePayload.contactId = validated.newContactId;
            }
            if (policy.motorMetadata) {
              const currentMeta =
                typeof policy.motorMetadata === 'string'
                  ? JSON.parse(policy.motorMetadata)
                  : policy.motorMetadata;
              updatePayload.motorMetadata = {
                ...currentMeta,
                ncbPercentage: newNcb,
                ownershipTransferredAt: validated.transferDate,
              };
            }
            await tx.policy.update({
              where: { id: policy.id },
              data: updatePayload,
            });
          },
        };
      }

      case EndorsementType.NOMINEE_CHANGE: {
        const allowed = ['firstName', 'lastName', 'relation', 'percentage'];
        const validated = Object.fromEntries(
          allowed
            .filter((k) => requestedChanges[k] !== undefined)
            .map((k) => [k, requestedChanges[k]]),
        );
        return {
          validatedChanges: validated,
          beforeSnapshot: {},
          updateFn: async () => {
            /* Nominee update recorded in history */
          },
        };
      }

      case EndorsementType.PREMIUM_CHANGE: {
        const rawPremium = requestedChanges.newAnnualPremium;
        const newPremium = rawPremium !== undefined ? Number(rawPremium) : NaN;

        if (isNaN(newPremium) || newPremium <= 0) {
          throw new BadRequestException(
            'A valid positive newAnnualPremium is required for PREMIUM_CHANGE endorsements',
          );
        }

        // Financial invariant: Premium cannot be manipulated below statutory minimum underwriting floor (₹100)
        if (newPremium < 100) {
          throw new BadRequestException(
            'New annual premium must meet minimum policy underwriting floor of ₹100',
          );
        }

        const currentPremium = Number(policy.premiumAmount || 0);

        // Authoritative pro-rata recalculation
        const now = new Date();
        const expiryTime = new Date(policy.expiryDate).getTime();
        const effectiveTime = new Date(policy.effectiveDate).getTime();
        const remainingMs = Math.max(0, expiryTime - now.getTime());
        const remainingDays = Math.ceil(remainingMs / (1000 * 60 * 60 * 24));
        const totalTenureMs = Math.max(1, expiryTime - effectiveTime);
        const totalDays = Math.ceil(totalTenureMs / (1000 * 60 * 60 * 24));
        const proRataFactor = Math.min(
          1,
          Math.max(0, remainingDays / totalDays),
        );
        const annualDiff = newPremium - currentPremium;
        const proRataNetDifferential =
          Math.round(annualDiff * proRataFactor * 100) / 100;
        const gstAmount =
          Math.round(proRataNetDifferential * 0.18 * 100) / 100;
        const totalPayable =
          Math.round((proRataNetDifferential + gstAmount) * 100) / 100;

        const validated = {
          ...requestedChanges,
          newAnnualPremium: newPremium,
          previousAnnualPremium: currentPremium,
          annualDifferential: annualDiff,
          remainingDays,
          totalDays,
          proRataFactor: Number(proRataFactor.toFixed(4)),
          proRataNetDifferential,
          gstAmount,
          totalPayable,
        };

        return {
          validatedChanges: validated,
          beforeSnapshot: { premiumAmount: policy.premiumAmount },
          updateFn: async () => {
            await tx.policy.update({
              where: { id: policy.id },
              data: {
                premiumAmount: new Prisma.Decimal(newPremium),
              },
            });
          },
        };
      }

      case EndorsementType.GENERAL_CHANGE: {
        const allowed = [
          'actualPolicyNumber',
          'startDate',
          'endDate',
          'odStartDate',
          'odExpiryDate',
          'tpStartDate',
          'tpExpiryDate',
          'effectiveDate',
          'expiryDate',
          'premiumAmount',
          'motorMetadata',
        ];
        const before = Object.fromEntries(
          allowed.map((k) => [k, (policy as any)[k]]),
        );
        const validated = Object.fromEntries(
          allowed
            .filter((k) => requestedChanges[k] !== undefined)
            .map((k) => [k, requestedChanges[k]]),
        );
        return {
          validatedChanges: validated,
          beforeSnapshot: before,
          updateFn: async () => {
            if (Object.keys(validated).length > 0) {
              await tx.policy.update({
                where: { id: policy.id },
                data: validated,
              });
            }
          },
        };
      }

      default: {
        // For IDV_CHANGE, COVERAGE_CHANGE, NCB_CHANGE
        return {
          validatedChanges: requestedChanges,
          beforeSnapshot: { premiumAmount: policy.premiumAmount },
          updateFn: async () => {
            // Non-PREMIUM_CHANGE endorsements do not alter premiumAmount directly
          },
        };
      }
    }
  }

  // ---------------------------------------------------------------------------
  // Standard CRUD / list methods
  // ---------------------------------------------------------------------------

  async getEndorsements(pagination: PaginationDto, actor?: any) {
    const {
      page = 1,
      limit = 25,
      sortBy = 'createdAt',
      sortOrder = 'desc',
    } = pagination;
    const skip = (page - 1) * limit;

    const actorCompanyId =
      actor?.companyId || actor?.organizationId || actor?.user?.companyId;
    const where: Prisma.EndorsementWhereInput = actorCompanyId
      ? { policy: { companyId: actorCompanyId } }
      : {};

    const [data, total] = await Promise.all([
      this.prisma.endorsement.findMany({
        where,
        skip,
        take: limit,
        include: {
          policy: true,
          requestedBy: { select: { firstName: true, lastName: true } },
        },
        orderBy: { [sortBy]: sortOrder },
      }),
      this.prisma.endorsement.count({ where }),
    ]);

    return new PaginatedResponseDto(data, total, page, limit);
  }

  async getEndorsementDetails(id: string, actor?: any) {
    const end = await this.prisma.endorsement.findUnique({
      where: { id },
      include: {
        policy: true,
        documents: { include: { document: true } },
        histories: {
          include: {
            performedBy: { select: { firstName: true, lastName: true } },
          },
        },
      },
    });
    if (!end) {
      throw new NotFoundException('Endorsement not found');
    }

    const actorCompanyId =
      actor?.companyId || actor?.organizationId || actor?.user?.companyId;
    if (
      actorCompanyId &&
      end.policy?.companyId &&
      end.policy.companyId !== actorCompanyId
    ) {
      throw new NotFoundException('Endorsement not found');
    }

    return end;
  }

  private async captureBeforeSnapshot(
    policy: any,
    type: EndorsementType,
    requestedChanges: Record<string, any> = {},
    tx: any = this.prisma,
  ): Promise<Record<string, any>> {
    switch (type) {
      case EndorsementType.CONTACT_CHANGE: {
        const allowed = ['firstName', 'lastName', 'email', 'phone'];
        const contact = policy.contactId
          ? await tx.contact.findUnique({ where: { id: policy.contactId } })
          : null;
        return contact ? Object.fromEntries(allowed.map((k) => [k, contact[k]])) : {};
      }
      case EndorsementType.ADDRESS_CHANGE: {
        const allowed = ['address', 'city', 'state', 'pincode'];
        const contact = policy.contactId
          ? await tx.contact.findUnique({ where: { id: policy.contactId } })
          : null;
        return contact ? Object.fromEntries(allowed.map((k) => [k, contact[k]])) : {};
      }
      case EndorsementType.VEHICLE_CHANGE: {
        const allowed = ['registrationNumber', 'engineNumber', 'chassisNumber'];
        const vehicle = policy.vehicleId
          ? await tx.vehicle.findUnique({ where: { id: policy.vehicleId } })
          : null;
        return vehicle ? Object.fromEntries(allowed.map((k) => [k, vehicle[k]])) : {};
      }
      case EndorsementType.OWNER_TRANSFER: {
        return {
          contactId: policy.contactId,
          motorMetadata: policy.motorMetadata,
        };
      }
      case EndorsementType.PREMIUM_CHANGE: {
        return {
          premiumAmount: Number(policy.premiumAmount || 0),
        };
      }
      case EndorsementType.GENERAL_CHANGE:
      default: {
        const keys = Object.keys(requestedChanges);
        const snapshot: Record<string, any> = {};
        for (const k of keys) {
          if ((policy as any)[k] !== undefined) {
            snapshot[k] = (policy as any)[k];
          }
        }
        return snapshot;
      }
    }
  }

  async createEndorsement(
    policyId: string,
    type: EndorsementType,
    reason: string,
    userId: string,
    requestedChanges?: Record<string, any>,
    actor?: any,
  ) {
    const policy = await this.prisma.policy.findUnique({
      where: { id: policyId },
    });

    if (!policy || (policy as any).deletedAt) {
      throw new NotFoundException('Policy not found');
    }

    const actorCompanyId =
      actor?.companyId || actor?.organizationId || actor?.user?.companyId;
    if (
      actorCompanyId &&
      policy.companyId &&
      policy.companyId !== actorCompanyId
    ) {
      throw new ForbiddenException('Policy belongs to another organization');
    }

    const eligibleStatuses = ['ISSUED', 'ACTIVE', 'RENEWED', 'LAPSED', 'PENDING_RENEWAL'];
    if (!eligibleStatuses.includes(policy.status)) {
      throw new BadRequestException(
        `Endorsements can only be requested on official policies (${eligibleStatuses.join(', ')}). Current policy status is ${policy.status}.`,
      );
    }

    if (!reason || !reason.trim()) {
      throw new BadRequestException(
        'A reason is mandatory when requesting an endorsement.',
      );
    }

    const beforeSnapshot = await this.captureBeforeSnapshot(
      policy,
      type,
      requestedChanges || {},
      this.prisma,
    );

    const endorsementNumber = await this.generateEndNumber();

    return this.prisma.$transaction(async (tx) => {
      const end = await tx.endorsement.create({
        data: {
          endorsementNumber,
          policyId,
          type,
          status: EndorsementStatus.REQUESTED,
          baseVersion: policy.version ?? 1,
          requestedById: userId,
          reason,
          beforeSnapshot: beforeSnapshot as any,
          requestedChanges: requestedChanges || Prisma.DbNull,
        },
      });

      await tx.policy.update({
        where: { id: policyId },
        data: { hasPendingApproval: true },
      });

      await tx.endorsementHistory.create({
        data: {
          endorsementId: end.id,
          status: EndorsementStatus.REQUESTED,
          comments: `Endorsement requested: ${type}`,
          performedById: userId,
        },
      });

      return end;
    });
  }

  async attachDocument(endorsementId: string, documentId: string, actor?: any) {
    const end = await this.prisma.endorsement.findUnique({
      where: { id: endorsementId },
      include: { policy: true },
    });
    if (!end) throw new NotFoundException('Endorsement not found');

    const actorCompanyId =
      actor?.companyId || actor?.organizationId || actor?.user?.companyId;
    if (
      actorCompanyId &&
      end.policy?.companyId &&
      end.policy.companyId !== actorCompanyId
    ) {
      throw new ForbiddenException(
        'Endorsement belongs to another organization',
      );
    }

    // Verify supplied documentId exists, is active, belongs to the same tenant,
    // and (for AGENT actors) was uploaded by the acting agent.
    const doc = await this.prisma.document.findUnique({
      where: { id: documentId },
      include: {
        uploadedBy: {
          select: {
            id: true,
            companyId: true,
            branch: {
              select: {
                zone: {
                  select: {
                    region: { select: { company: { select: { id: true } } } },
                  },
                },
              },
            },
          },
        },
      },
    });
    if (!doc || (doc as any).deletedAt || (doc as any).status === 'DELETED') {
      throw new NotFoundException('Document not found');
    }
    const docCompanyId =
      doc.uploadedBy?.companyId ||
      doc.uploadedBy?.branch?.zone?.region?.company?.id;
    if (!docCompanyId || (actorCompanyId && docCompanyId !== actorCompanyId)) {
      throw new ForbiddenException('Document belongs to another organization');
    }
    const actorRole = actor?.role || actor?.user?.role;
    const actorId = actor?.id || actor?.userId || actor?.user?.id;
    if (actorRole === 'AGENT' && actorId && doc.uploadedById !== actorId) {
      throw new ForbiddenException(
        'You do not have permission to attach this document',
      );
    }

    return this.prisma.endorsementDocument.create({
      data: {
        endorsementId,
        documentId,
      },
    });
  }

  // ---------------------------------------------------------------------------
  // Approve endorsement (with transactional AuditLog + Four-Eye Principle)
  // ---------------------------------------------------------------------------

  async approveEndorsement(
    id: string,
    comments: string,
    reviewerId: string,
    actor?: any,
  ) {
    const end = await this.prisma.endorsement.findUnique({
      where: { id },
      include: { policy: true },
    });

    if (!end) throw new NotFoundException('Endorsement not found');

    const actorCompanyId =
      actor?.companyId || actor?.organizationId || actor?.user?.companyId;
    if (
      actorCompanyId &&
      end.policy?.companyId &&
      end.policy.companyId !== actorCompanyId
    ) {
      throw new ForbiddenException(
        'Endorsement belongs to another organization',
      );
    }

    // Four-Eye Principle: Requester cannot approve their own endorsement
    if (end.requestedById === reviewerId) {
      throw new ForbiddenException(
        'Four-Eye Violation: Endorsement requester cannot approve their own alteration request',
      );
    }

    if (
      end.status !== EndorsementStatus.REQUESTED &&
      end.status !== EndorsementStatus.UNDER_REVIEW
    ) {
      throw new BadRequestException(
        `Cannot approve endorsement with status ${end.status}`,
      );
    }

    // Optimistic Concurrency / Stale Base Version Check (Section 4.5 & 6.1)
    if (end.baseVersion && end.policy.version !== end.baseVersion) {
      throw new ConflictException({
        statusCode: 409,
        error: 'Conflict',
        errorCode: 'POLICY_CHANGE_STALE_VERSION',
        message:
          'This policy was updated while your request was being reviewed. The proposed changes are based on an older policy version. Please refresh the policy and submit the changes again.',
        policyVersion: end.policy.version,
        changeRequestBaseVersion: end.baseVersion,
      });
    }

    let requestedChanges: Record<string, any> = {};
    if (end.requestedChanges) {
      requestedChanges =
        typeof end.requestedChanges === 'string'
          ? JSON.parse(end.requestedChanges)
          : (end.requestedChanges as Record<string, any>);
    }

    return this.prisma.$transaction(async (tx) => {
      // 1. Type-specific validation + mutation
      const { validatedChanges, beforeSnapshot, updateFn } =
        await this.dispatchEndorsementValidator(
          end.type,
          requestedChanges,
          end.policy,
          tx,
        );

      await updateFn();

      // 2. Update endorsement status to APPROVED
      await tx.endorsement.update({
        where: { id },
        data: {
          status: EndorsementStatus.APPROVED,
          approvedById: reviewerId,
          validatedChanges: validatedChanges as any,
        },
      });

      // 3. Write structured AuditLog INSIDE the same transaction
      await tx.auditLog.create({
        data: {
          action: 'APPROVE',
          entity: 'ENDORSEMENT',
          entityId: id,
          oldValue: beforeSnapshot as any,
          newValue: validatedChanges as any,
          userId: reviewerId,
          module: `ENDORSEMENT:${end.type}`,
          correlationId: end.endorsementNumber,
        },
      });

      // 4. Endorsement history
      await tx.endorsementHistory.create({
        data: {
          endorsementId: id,
          status: EndorsementStatus.APPROVED,
          comments: comments || 'Endorsement approved and changes applied.',
          performedById: reviewerId,
        },
      });

      // 5. Policy history
      await tx.policyHistory.create({
        data: {
          policyId: end.policyId,
          status: 'ENDORSED',
          comments: `Endorsement ${end.endorsementNumber} (${end.type}) applied.`,
          createdById: reviewerId,
        },
      });

      // 6. Synchronize hasPendingApproval flag and increment official policy version
      const remainingPending = tx.endorsement?.count
        ? await tx.endorsement.count({
            where: {
              policyId: end.policyId,
              id: { not: id },
              status: { in: [EndorsementStatus.REQUESTED, EndorsementStatus.UNDER_REVIEW] },
            },
          })
        : 0;

      const policySyncData: any = {
        version: { increment: 1 },
      };
      if (remainingPending === 0) {
        policySyncData.hasPendingApproval = false;
      }

      await tx.policy.update({
        where: { id: end.policyId },
        data: policySyncData,
      });

      const updated = await tx.endorsement.update({
        where: { id },
        data: {
          status: EndorsementStatus.COMPLETED,
          beforeSnapshot: (end.beforeSnapshot || beforeSnapshot) as any,
        },
      });

      await tx.endorsementHistory.create({
        data: {
          endorsementId: id,
          status: EndorsementStatus.COMPLETED,
          comments: 'Endorsement completed. Changes applied to policy record.',
          performedById: reviewerId,
        },
      });

      return { endorsement: updated, validatedChanges, status: 'COMPLETED' };
    });
  }

  async rejectEndorsement(
    id: string,
    reason: string,
    reviewerId: string,
    actor?: any,
  ) {
    const end = await this.prisma.endorsement.findUnique({
      where: { id },
      include: { policy: true },
    });

    if (!end) throw new NotFoundException('Endorsement not found');

    const actorCompanyId =
      actor?.companyId || actor?.organizationId || actor?.user?.companyId;
    if (
      actorCompanyId &&
      end.policy?.companyId &&
      end.policy.companyId !== actorCompanyId
    ) {
      throw new ForbiddenException(
        'Endorsement belongs to another organization',
      );
    }

    if (end.requestedById === reviewerId) {
      throw new ForbiddenException(
        'Four-Eye Violation: Endorsement requester cannot reject their own alteration request',
      );
    }

    // END-02 FIX: Reject only from active reviewable states with atomic conditional transition.
    const rejectableStatuses: EndorsementStatus[] = [
      EndorsementStatus.REQUESTED,
      EndorsementStatus.UNDER_REVIEW,
    ];
    if (!rejectableStatuses.includes(end.status)) {
      throw new BadRequestException(
        `Cannot reject an endorsement in status '${end.status}'. Only REQUESTED or UNDER_REVIEW endorsements can be rejected.`,
      );
    }

    return this.prisma.$transaction(async (tx) => {
      if (typeof tx.endorsement.updateMany === 'function') {
        const claim = await tx.endorsement.updateMany({
          where: {
            id,
            status: { in: rejectableStatuses },
          },
          data: {
            status: EndorsementStatus.REJECTED,
            rejectionReason: reason || 'Endorsement rejected by reviewer.',
            approvedById: reviewerId,
          },
        });
        if (claim.count !== 1) {
          throw new BadRequestException(
            'Endorsement status changed concurrently and can no longer be rejected.',
          );
        }
      }
      const updated =
        typeof tx.endorsement.updateMany === 'function'
          ? await tx.endorsement.findUnique({ where: { id } })
          : await tx.endorsement.update({
              where: { id },
              data: {
                status: EndorsementStatus.REJECTED,
                rejectionReason: reason || 'Endorsement rejected by reviewer.',
                approvedById: reviewerId,
              },
            });

      await tx.endorsementHistory.create({
        data: {
          endorsementId: id,
          status: EndorsementStatus.REJECTED,
          comments: reason || 'Endorsement rejected by reviewer.',
          performedById: reviewerId,
        },
      });

      // Synchronize hasPendingApproval flag
      const remainingPending = await tx.endorsement.count({
        where: {
          policyId: end.policyId,
          id: { not: id },
          status: { in: [EndorsementStatus.REQUESTED, EndorsementStatus.UNDER_REVIEW] },
        },
      });
      if (remainingPending === 0) {
        await tx.policy.update({
          where: { id: end.policyId },
          data: { hasPendingApproval: false },
        });
      }

      return updated;
    });
  }
}
