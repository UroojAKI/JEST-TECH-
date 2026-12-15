import {
  Injectable,
  Logger,
  NotFoundException,
  BadRequestException,
  ForbiddenException,
  ConflictException,
} from '@nestjs/common';
import * as crypto from 'crypto';
import { PrismaService } from '../../../database/prisma.service';
import {
  InspectionStatus,
  InspectionConductedBy,
  RoleType,
  QuotationStatus,
  MotorCaseStatus,
  Prisma,
} from '@prisma/client';
import { ActorContext } from '../../../common/interfaces/actor-context.interface';
import { NumberingEngineService } from '../../administration/services/numbering-engine/numbering-engine.service';

export interface CreateInspectionDto {
  quotationId: string;
  conductedByType?: InspectionConductedBy;
  inspectorName?: string;
  inspectorPhone?: string;
  inspectorEmail?: string;
  inspectorCompany?: string;
  inspectorEmployeeId?: string;
  inspectorUserId?: string;
  inspectionDate?: string;
  inspectionTime?: string;
  createdById?: string;
}

export type InspectionPhotoType =
  'front' | 'back' | 'left' | 'right' | 'windshield' | 'chassis' | 'odometer';

export const INSPECTION_REJECTION_CODES = [
  'BLURRY_PHOTO',
  'MISSING_EVIDENCE',
  'VEHICLE_MISMATCH',
  'OTHER',
] as const;

export interface RejectInspectionDto {
  reasonCode: (typeof INSPECTION_REJECTION_CODES)[number];
  reasonText: string;
}

export const MANDATORY_PHOTO_FIELDS: Array<{
  key: string;
  type: InspectionPhotoType;
}> = [
  { key: 'frontImageKey', type: 'front' },
  { key: 'backImageKey', type: 'back' },
  { key: 'leftImageKey', type: 'left' },
  { key: 'rightImageKey', type: 'right' },
  { key: 'windshieldImageKey', type: 'windshield' },
  { key: 'chassisImageKey', type: 'chassis' },
  { key: 'odometerImageKey', type: 'odometer' },
];

@Injectable()
export class MotorInspectionService {
  private readonly logger = new Logger(MotorInspectionService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly numberingEngine: NumberingEngineService,
  ) {}

  /**
   * Enforces the authoritative state-machine transition rules.
   * Prohibits arbitrary status overwrites.
   */
  validateTransition(
    current: InspectionStatus,
    action: string,
    actorRole?: RoleType,
  ): InspectionStatus {
    switch (current) {
      case InspectionStatus.REQUIRED:
        if (action === 'SCHEDULE') return InspectionStatus.PENDING;
        if (action === 'UPLOAD_PHOTO') return InspectionStatus.IN_PROGRESS;
        if (action === 'WAIVE') {
          this.assertBackOfficeOrAdmin(actorRole);
          return InspectionStatus.WAIVED;
        }
        break;

      case InspectionStatus.PENDING:
        if (action === 'UPLOAD_PHOTO') return InspectionStatus.IN_PROGRESS;
        if (action === 'WAIVE') {
          this.assertBackOfficeOrAdmin(actorRole);
          return InspectionStatus.WAIVED;
        }
        break;

      case InspectionStatus.IN_PROGRESS:
        if (action === 'UPLOAD_PHOTO') return InspectionStatus.IN_PROGRESS;
        if (action === 'SUBMIT_FOR_REVIEW')
          return InspectionStatus.SUBMITTED_FOR_REVIEW;
        break;

      case InspectionStatus.SUBMITTED_FOR_REVIEW:
        if (action === 'APPROVE') {
          this.assertBackOfficeOrAdmin(actorRole);
          return InspectionStatus.COMPLETED;
        }
        if (action === 'REJECT') {
          this.assertBackOfficeOrAdmin(actorRole);
          return InspectionStatus.REJECTED;
        }
        if (action === 'WAIVE') {
          this.assertBackOfficeOrAdmin(actorRole);
          return InspectionStatus.WAIVED;
        }
        break;

      case InspectionStatus.REJECTED:
        if (action === 'REWORK' || action === 'UPLOAD_PHOTO')
          return InspectionStatus.IN_PROGRESS;
        break;

      case InspectionStatus.COMPLETED:
      case InspectionStatus.WAIVED:
      case InspectionStatus.EXPIRED:
      case InspectionStatus.NOT_REQUIRED:
        throw new ConflictException(
          `Cannot perform action '${action}' on inspection in terminal state '${current}'`,
        );

      default:
        break;
    }

    throw new BadRequestException(
      `Invalid state transition: Cannot perform action '${action}' when inspection is in '${current}' status`,
    );
  }

  private assertBackOfficeOrAdmin(role?: RoleType | string) {
    if (
      role !== RoleType.ADMIN &&
      role !== RoleType.BACK_OFFICE &&
      role !== 'ADMIN' &&
      role !== 'BACK_OFFICE'
    ) {
      throw new ForbiddenException(
        'Action restricted: Only Back Office and Admin users are permitted to perform underwriting inspection operations, sign-off, rejection, or waiver.',
      );
    }
  }

  private assertInspectionContributor(actor: ActorContext, inspection: any) {
    if (actor.role !== RoleType.AGENT) {
      this.assertBackOfficeOrAdmin(actor.role);
      return;
    }

    const isAssignedAgent =
      inspection.createdById === actor.userId ||
      inspection.inspectorUserId === actor.userId ||
      inspection.quotation?.createdById === actor.userId ||
      (actor.agentId && inspection.quotation?.agentId === actor.agentId);

    if (!isAssignedAgent) {
      throw new ForbiddenException(
        'Only the agent assigned to this quotation can update its inspection',
      );
    }
  }

  private getLinkedCaseId(inspection: any): string | null {
    const inspectionCaseId = inspection.caseId ?? null;
    const quotationCaseId = inspection.quotation?.caseId ?? null;
    if (inspectionCaseId !== quotationCaseId) {
      throw new ConflictException(
        'Inspection and quotation do not reference the same motor case',
      );
    }
    return inspectionCaseId;
  }

  private async generateCode(tx?: Prisma.TransactionClient): Promise<string> {
    return this.numberingEngine.generateNext('INSPECTION', tx);
  }

  async createInspection(
    dto: CreateInspectionDto,
    actor?: ActorContext,
    txClient?: Prisma.TransactionClient,
  ) {
    if (!txClient) {
      return this.prisma.$transaction((tx) =>
        this.createInspection(dto, actor, tx),
      );
    }

    const client = txClient;

    const quotation = await client.quotation.findUnique({
      where: { id: dto.quotationId },
    });
    if (!quotation)
      throw new NotFoundException(`Quotation ${dto.quotationId} not found`);

    if (actor && quotation.companyId !== actor.companyId) {
      throw new ForbiddenException(
        'Tenant isolation violation: Quotation belongs to another company',
      );
    }

    if (actor?.role === RoleType.AGENT) {
      this.assertInspectionContributor(actor, { createdById: null, quotation });
    } else if (actor) {
      this.assertBackOfficeOrAdmin(actor.role);
    }

    const existing = await client.motorInspection.findUnique({
      where: { quotationId: dto.quotationId },
    });

    let inspection = existing;
    if (inspection) {
      if (!inspection.caseId && quotation.caseId) {
        inspection = await client.motorInspection.update({
          where: { id: inspection.id },
          data: { caseId: quotation.caseId },
        });
      }
    } else {
      const inspectionCode = await this.generateCode(txClient);
      inspection = await client.motorInspection.create({
        data: {
          inspectionCode,
          companyId: quotation.companyId,
          quotationId: dto.quotationId,
          caseId: quotation.caseId,
          status: InspectionStatus.REQUIRED,
          conductedByType: dto.conductedByType,
          inspectorName: dto.inspectorName,
          inspectorPhone: dto.inspectorPhone,
          inspectorEmail: dto.inspectorEmail,
          inspectorCompany: dto.inspectorCompany || null,
          inspectorEmployeeId: dto.inspectorEmployeeId,
          inspectorUserId: dto.inspectorUserId,
          inspectionDate: dto.inspectionDate
            ? new Date(dto.inspectionDate)
            : null,
          inspectionTime: dto.inspectionTime,
          createdById: dto.createdById || actor?.userId,
        },
      });

      await client.motorInspectionHistory.create({
        data: {
          inspectionId: inspection.id,
          fromStatus: InspectionStatus.NOT_REQUIRED,
          toStatus: InspectionStatus.REQUIRED,
          action: 'CREATE',
          actorId: actor?.userId || dto.createdById || 'SYSTEM',
          actorRole: (actor?.role as string) || 'SYSTEM',
          reason: 'Inspection aggregate initialized',
        },
      });
    }

    if ((inspection.caseId ?? null) !== (quotation.caseId ?? null)) {
      throw new ConflictException(
        'Inspection and quotation must reference the same motor case',
      );
    }

    if (quotation.caseId) {
      const caseTransition = await client.motorQuotationCase.updateMany({
        where: {
          id: quotation.caseId,
          companyId: quotation.companyId,
          status: {
            in: [
              MotorCaseStatus.QUOTED,
              MotorCaseStatus.QUOTE_GENERATED,
              MotorCaseStatus.PROPOSAL_READY,
              MotorCaseStatus.SUBMITTED_FOR_REVIEW,
              MotorCaseStatus.BACK_OFFICE_REVIEW,
              MotorCaseStatus.SELECTED,
              MotorCaseStatus.INSPECTION_REQUIRED,
            ],
          },
        },
        data: { status: MotorCaseStatus.INSPECTION_REQUIRED },
      });
      if (caseTransition.count !== 1) {
        throw new ConflictException(
          'The linked motor case cannot request an inspection from its current status',
        );
      }
    }

    const taskKey = `INSPECTION:${dto.quotationId}:ASSIGNMENT`;
    const taskCode = await this.numberingEngine
      .generateNext('TASK', txClient)
      .catch(() => `TASK-${Date.now()}`);
    await client.backOfficeTask.upsert({
      where: {
        companyId_idempotencyKey: {
          companyId: quotation.companyId,
          idempotencyKey: taskKey,
        },
      },
      create: {
        taskCode,
        companyId: quotation.companyId,
        caseId: quotation.caseId,
        quotationId: dto.quotationId,
        idempotencyKey: taskKey,
        taskType: 'MOTOR_INSPECTION_REVIEW',
        sourceType: 'MOTOR_QUOTATION',
        sourceEntityId: dto.quotationId,
        status: 'PENDING',
        priority: 'HIGH',
      },
      update: { caseId: quotation.caseId, quotationId: dto.quotationId },
    });
    await client.outboxEvent.upsert({
      where: { eventKey: `inspection.required:${dto.quotationId}` },
      create: {
        eventKey: `inspection.required:${dto.quotationId}`,
        aggregateType: 'INSPECTION',
        aggregateId: inspection.id,
        eventType: 'inspection.required',
        payload: {
          quotationId: dto.quotationId,
          inspectionId: inspection.id,
          caseId: quotation.caseId,
          companyId: quotation.companyId,
        },
        status: 'PENDING',
      },
      update: {},
    });

    this.logger.log(
      `Inspection ${inspection.inspectionCode} created for quotation ${dto.quotationId}`,
    );
    return inspection;
  }

  async recordPhoto(
    inspectionId: string,
    photoType: InspectionPhotoType,
    storageKey: string,
    actor: ActorContext,
    sha256?: string,
  ) {
    const trimmedKey = storageKey?.trim();
    if (!trimmedKey) {
      throw new BadRequestException(
        'A valid storage key is required for an inspection photo',
      );
    }

    if (
      trimmedKey.includes('://') ||
      trimmedKey.startsWith('//') ||
      trimmedKey.startsWith('data:') ||
      trimmedKey.startsWith('javascript:')
    ) {
      throw new BadRequestException(
        'Storage key must be an internal object storage key, not an external URL',
      );
    }

    if (trimmedKey.includes('..') || trimmedKey.includes('\\')) {
      throw new BadRequestException(
        'Storage key contains invalid path traversal characters',
      );
    }

    const tenantPrefixMatch = trimmedKey.match(/^(?:companies|tenants|orgs)\/([^/]+)/i);
    if (tenantPrefixMatch && tenantPrefixMatch[1] !== actor.companyId) {
      throw new ForbiddenException(
        'Storage key namespace violation: Storage key belongs to another company',
      );
    }

    let provenanceHash = sha256?.trim().toLowerCase();
    if (provenanceHash) {
      if (!/^[a-f0-9]{64}$/.test(provenanceHash)) {
        throw new BadRequestException(
          'Invalid SHA-256 provenance hash. Must be a 64-character hexadecimal string.',
        );
      }
    } else {
      provenanceHash = crypto
        .createHash('sha256')
        .update(`${inspectionId}:${photoType}:${storageKey}`)
        .digest('hex');
    }

    const fieldMap: Record<InspectionPhotoType, string> = {
      front: 'frontImageKey',
      back: 'backImageKey',
      left: 'leftImageKey',
      right: 'rightImageKey',
      windshield: 'windshieldImageKey',
      chassis: 'chassisImageKey',
      odometer: 'odometerImageKey',
    };

    if (!fieldMap[photoType]) {
      throw new BadRequestException(
        `Unsupported inspection photo type: ${photoType}`,
      );
    }

    const inspection = await this.prisma.motorInspection.findUnique({
      where: { id: inspectionId },
      include: {
        quotation: { select: { createdById: true, agentId: true, caseId: true } },
      },
    });
    if (!inspection) {
      throw new NotFoundException(`Inspection ${inspectionId} not found`);
    }

    if (inspection.companyId !== actor.companyId) {
      throw new ForbiddenException(
        'Tenant isolation violation: Inspection belongs to another company',
      );
    }

    this.assertInspectionContributor(actor, inspection);
    this.getLinkedCaseId(inspection);

    const nextStatus = this.validateTransition(
      inspection.status,
      'UPLOAD_PHOTO',
      actor?.role,
    );

    const provenancePayload = {
      event: 'PHOTO_UPLOADED',
      slot: photoType,
      storageKey,
      sha256: provenanceHash,
      recordedAt: new Date().toISOString(),
    };

    return this.prisma.$transaction(async (tx) => {
      const updated = await tx.motorInspection.update({
        where: { id: inspectionId },
        data: {
          [fieldMap[photoType]]: storageKey,
          status: nextStatus,
        },
      });

      await tx.motorInspectionHistory.create({
        data: {
          inspectionId,
          fromStatus: inspection.status,
          toStatus: nextStatus,
          action: 'UPLOAD_PHOTO',
          actorId: actor.userId,
          actorRole: actor.role as string,
          reason: JSON.stringify(provenancePayload),
        },
      });

      this.logger.log(
        `Photo [${photoType}] recorded for inspection ${inspectionId} [SHA256: ${provenanceHash}]`,
      );
      return updated;
    });
  }

  async assignSlots(
    inspectionId: string,
    body: {
      assignments?: Array<{
        slot: InspectionPhotoType;
        storageKey: string;
        sha256?: string;
      }>;
      additionalEvidence?: Array<{
        storageKey: string;
        label?: string;
        notes?: string;
        sha256?: string;
      }>;
    },
    actor: ActorContext,
  ) {
    const inspection = await this.prisma.motorInspection.findUnique({
      where: { id: inspectionId },
      include: {
        quotation: { select: { createdById: true, agentId: true, caseId: true } },
      },
    });
    if (!inspection) {
      throw new NotFoundException(`Inspection ${inspectionId} not found`);
    }

    if (inspection.companyId !== actor.companyId) {
      throw new ForbiddenException(
        'Tenant isolation violation: Inspection belongs to another company',
      );
    }

    this.assertInspectionContributor(actor, inspection);

    const assignments = body?.assignments || [];
    if (!assignments.length && !body?.additionalEvidence) {
      throw new BadRequestException('At least one slot assignment or additional evidence is required');
    }

    const fieldMap: Record<InspectionPhotoType, string> = {
      front: 'frontImageKey',
      back: 'backImageKey',
      left: 'leftImageKey',
      right: 'rightImageKey',
      windshield: 'windshieldImageKey',
      chassis: 'chassisImageKey',
      odometer: 'odometerImageKey',
    };

    // Check no duplicate keys among the batch assignments
    const assignmentKeys = assignments.map((a) => a.storageKey?.trim());
    if (new Set(assignmentKeys).size !== assignmentKeys.length) {
      throw new BadRequestException(
        'Each inspection slot must be assigned a distinct photograph. Duplicate image assigned across slots in batch.',
      );
    }

    const updateData: Record<string, any> = {};
    const provenanceList: any[] = [];

    for (const a of assignments) {
      const slot = a.slot;
      if (!fieldMap[slot]) {
        throw new BadRequestException(`Unsupported inspection photo slot: ${slot}`);
      }

      const trimmedKey = a.storageKey?.trim();
      if (!trimmedKey) {
        throw new BadRequestException(`A valid storage key is required for slot ${slot}`);
      }

      if (
        trimmedKey.includes('://') ||
        trimmedKey.startsWith('//') ||
        trimmedKey.startsWith('data:') ||
        trimmedKey.startsWith('javascript:')
      ) {
        throw new BadRequestException(
          'Storage key must be an internal object storage key, not an external URL',
        );
      }

      if (trimmedKey.includes('..') || trimmedKey.includes('\\')) {
        throw new BadRequestException(
          'Storage key contains invalid path traversal characters',
        );
      }

      const tenantPrefixMatch = trimmedKey.match(/^(?:companies|tenants|orgs)\/([^/]+)/i);
      if (tenantPrefixMatch && tenantPrefixMatch[1] !== actor.companyId) {
        throw new ForbiddenException(
          'Storage key namespace violation: Storage key belongs to another company',
        );
      }

      let provenanceHash = a.sha256?.trim().toLowerCase();
      if (provenanceHash) {
        if (!/^[a-f0-9]{64}$/.test(provenanceHash)) {
          throw new BadRequestException(
            'Invalid SHA-256 provenance hash. Must be a 64-character hexadecimal string.',
          );
        }
      } else {
        provenanceHash = crypto
          .createHash('sha256')
          .update(`${inspectionId}:${slot}:${trimmedKey}`)
          .digest('hex');
      }

      updateData[fieldMap[slot]] = trimmedKey;
      provenanceList.push({
        event: 'SLOT_ASSIGNED',
        slot,
        storageKey: trimmedKey,
        sha256: provenanceHash,
        recordedAt: new Date().toISOString(),
      });
    }

    if (body.additionalEvidence !== undefined) {
      if (!Array.isArray(body.additionalEvidence)) {
        throw new BadRequestException('additionalEvidence must be an array');
      }
      for (const ev of body.additionalEvidence) {
        const trimmedKey = ev.storageKey?.trim();
        if (!trimmedKey) {
          throw new BadRequestException('A valid storageKey is required for each additional evidence item');
        }
        if (
          trimmedKey.includes('://') ||
          trimmedKey.startsWith('//') ||
          trimmedKey.startsWith('data:') ||
          trimmedKey.startsWith('javascript:') ||
          trimmedKey.includes('..') ||
          trimmedKey.includes('\\')
        ) {
          throw new BadRequestException('Invalid storage key in additional evidence');
        }
      }
      updateData.additionalEvidence = body.additionalEvidence;
    }

    const nextStatus = this.validateTransition(
      inspection.status,
      'UPLOAD_PHOTO',
      actor?.role,
    );

    return this.prisma.$transaction(async (tx) => {
      const updated = await tx.motorInspection.update({
        where: { id: inspectionId },
        data: {
          ...updateData,
          status: nextStatus,
        },
      });

      for (const prov of provenanceList) {
        await tx.motorInspectionHistory.create({
          data: {
            inspectionId,
            fromStatus: inspection.status,
            toStatus: nextStatus,
            action: 'UPLOAD_PHOTO',
            actorId: actor.userId,
            actorRole: actor.role as string,
            reason: JSON.stringify(prov),
          },
        });
      }

      return updated;
    });
  }

  async submitForReview(inspectionId: string, actor: ActorContext, payload?: any) {
    const inspection = await this.prisma.motorInspection.findUnique({
      where: { id: inspectionId },
      include: { quotation: true },
    });
    if (!inspection) {
      throw new NotFoundException(`Inspection ${inspectionId} not found`);
    }

    if (inspection.companyId !== actor.companyId) {
      throw new ForbiddenException(
        'Tenant isolation violation: Inspection belongs to another company',
      );
    }

    this.assertInspectionContributor(actor, inspection);

    const nextStatus = this.validateTransition(
      inspection.status,
      'SUBMIT_FOR_REVIEW',
      actor?.role,
    );

    // Verify all 7 mandatory photos exist
    const missing = this.getMissingPhotos(inspection);
    if (missing.length > 0) {
      throw new BadRequestException(
        `Cannot submit inspection for review. Missing mandatory photographs: ${missing.join(', ')}`,
      );
    }

    // Verify all 7 mandatory slots contain distinct photographs
    const slotKeys = [
      inspection.frontImageKey,
      inspection.backImageKey,
      inspection.leftImageKey,
      inspection.rightImageKey,
      inspection.windshieldImageKey,
      inspection.chassisImageKey,
      inspection.odometerImageKey,
    ].filter(Boolean);

    if (new Set(slotKeys).size !== 7) {
      throw new BadRequestException(
        'Each of the 7 mandatory inspection slots must contain a distinct photograph. Duplicate image detected across slots.',
      );
    }

    return this.prisma.$transaction(async (tx) => {
      const caseId = this.getLinkedCaseId(inspection);
      const updated = await tx.motorInspection.update({
        where: { id: inspectionId },
        data: {
          status: nextStatus,
          ...(payload?.conductedByType && { conductedByType: payload.conductedByType }),
          ...(payload?.inspectorName !== undefined && { inspectorName: payload.inspectorName }),
          ...(payload?.inspectorPhone !== undefined && { inspectorPhone: payload.inspectorPhone }),
          ...(payload?.inspectorCompany !== undefined && { inspectorCompany: payload.inspectorCompany }),
          ...(payload?.inspectionDate && { inspectionDate: new Date(payload.inspectionDate) }),
          ...(payload?.inspectionTime !== undefined && { inspectionTime: payload.inspectionTime }),
          ...(payload?.additionalEvidence !== undefined && { additionalEvidence: payload.additionalEvidence }),
        },
      });

      await tx.motorInspectionHistory.create({
        data: {
          inspectionId,
          fromStatus: inspection.status,
          toStatus: nextStatus,
          action: 'SUBMIT_FOR_REVIEW',
          actorId: actor.userId,
          actorRole: actor.role as string,
          reason:
            'All 7 mandatory photos verified. Submitted for underwriting sign-off.',
        },
      });

      await tx.quotation.update({
        where: { id: inspection.quotationId },
        data: {
          workflowState: 'INSPECTION_SUBMITTED',
          motorMetadata: {
            ...((inspection.quotation?.motorMetadata as any) || {}),
            inspectionStatus: 'SUBMITTED_FOR_REVIEW',
          },
        },
      });

      if (caseId) {
        let caseTransition = await tx.motorQuotationCase.updateMany({
          where: {
            id: caseId,
            companyId: inspection.companyId,
            status: {
              in: [
                MotorCaseStatus.INSPECTION_REQUIRED,
                MotorCaseStatus.REWORK_REQUIRED,
              ],
            },
          },
          data: { status: MotorCaseStatus.INSPECTION_SUBMITTED },
        });
        if (caseTransition.count !== 1) {
          // Existing cases created via rule-engine or already selected/quoted remain
          // in pre-inspection statuses until photos are submitted for review.
          caseTransition = await tx.motorQuotationCase.updateMany({
            where: {
              id: caseId,
              companyId: inspection.companyId,
              status: {
                in: [
                  MotorCaseStatus.QUOTED,
                  MotorCaseStatus.QUOTE_GENERATED,
                  MotorCaseStatus.PROPOSAL_READY,
                  MotorCaseStatus.SELECTED,
                  MotorCaseStatus.SUBMITTED_FOR_REVIEW,
                  MotorCaseStatus.BACK_OFFICE_REVIEW,
                  MotorCaseStatus.RESUBMITTED,
                ],
              },
            },
            data: { status: MotorCaseStatus.INSPECTION_SUBMITTED },
          });
        }
        if (caseTransition.count !== 1) {
          throw new ConflictException(
            'The linked motor case is not in INSPECTION_REQUIRED status',
          );
        }

        await tx.backOfficeTask.updateMany({
          where: {
            companyId: inspection.companyId,
            idempotencyKey: `INSPECTION:${inspection.quotationId}:ASSIGNMENT`,
            status: { in: ['PENDING', 'REJECTED'] },
          },
          data: { status: 'IN_REVIEW' },
        });
      }

      await tx.outboxEvent.upsert({
        where: { eventKey: `inspection.submitted:${inspectionId}` },
        create: {
          eventKey: `inspection.submitted:${inspectionId}`,
          aggregateType: 'INSPECTION',
          aggregateId: inspectionId,
          eventType: 'inspection.submitted',
          payload: {
            inspectionId,
            quotationId: inspection.quotationId,
            caseId,
            companyId: inspection.companyId,
          },
          status: 'PENDING',
        },
        update: {},
      });

      this.logger.log(
        `Inspection ${inspectionId} submitted for review by ${actor.role} (${actor.userId})`,
      );
      return updated;
    });
  }

  async completeInspection(
    inspectionId: string,
    approverId: string,
    pdfKey?: string,
    pdfUrl?: string,
    actor?: ActorContext,
  ) {
    return this.approveInspection(
      inspectionId,
      actor ||
        ({ userId: approverId, role: RoleType.BACK_OFFICE } as ActorContext),
      pdfKey,
      pdfUrl,
    );
  }

  async approveInspection(
    inspectionId: string,
    actor: ActorContext,
    pdfKey?: string,
    pdfUrl?: string,
  ) {
    this.assertBackOfficeOrAdmin(actor.role);

    const inspection = await this.prisma.motorInspection.findUnique({
      where: { id: inspectionId },
      include: { quotation: true },
    });
    if (!inspection) {
      throw new NotFoundException(`Inspection ${inspectionId} not found`);
    }

    if (inspection.companyId !== actor.companyId) {
      throw new ForbiddenException(
        'Tenant isolation violation: Inspection belongs to another company',
      );
    }

    let quotation: any = inspection.quotation;
    if (!quotation && inspection.quotationId) {
      quotation = await this.prisma.quotation.findUnique({
        where: { id: inspection.quotationId },
      });
    }

    // Segregation of duties: quotation creator cannot approve its inspection
    if (quotation && quotation.createdById === actor.userId) {
      throw new ForbiddenException(
        'Segregation of duties violation: The user who created the quotation cannot approve its inspection. An underwriter or operations officer must sign off.',
      );
    }

    // Segregation of duties: inspector who conducted the inspection cannot approve it
    if (
      inspection.inspectorUserId &&
      inspection.inspectorUserId === actor.userId
    ) {
      throw new ForbiddenException(
        'Segregation of duties violation: The inspector who conducted the inspection cannot approve it. An independent underwriter or operations officer must sign off.',
      );
    }

    // Segregation of duties: user who created/recorded the inspection cannot approve it
    if (inspection.createdById && inspection.createdById === actor.userId) {
      throw new ForbiddenException(
        'Segregation of duties violation: The user who created the inspection record cannot approve it. An independent underwriter or operations officer must sign off.',
      );
    }

    const nextStatus = this.validateTransition(
      inspection.status,
      'APPROVE',
      actor.role,
    );

    const missing = this.getMissingPhotos(inspection);
    if (missing.length > 0) {
      throw new BadRequestException(
        `Cannot approve inspection. Missing mandatory photographs: ${missing.join(', ')}`,
      );
    }

    const meta =
      (inspection.quotation?.motorMetadata as Record<string, any>) || {};
    const caseId = this.getLinkedCaseId(inspection);

    return this.prisma.$transaction(async (tx) => {
      const updated = await tx.motorInspection.update({
        where: { id: inspectionId },
        data: {
          status: nextStatus,
          completedAt: new Date(),
          reportPdfKey: pdfKey,
          reportPdfUrl: pdfUrl,
        },
      });

      await tx.motorInspectionHistory.create({
        data: {
          inspectionId,
          fromStatus: inspection.status,
          toStatus: nextStatus,
          action: 'APPROVE',
          actorId: actor.userId,
          actorRole: actor.role as string,
          reason: 'Underwriting sign-off approved',
        },
      });

      await tx.quotation.update({
        where: { id: inspection.quotationId },
        data: {
          status: QuotationStatus.DRAFT,
          workflowState: 'INSPECTION_COMPLETED',
          motorMetadata: {
            ...meta,
            inspectionStatus: 'COMPLETED',
            workflowStatus: 'READY_FOR_PROPOSAL',
          },
        },
      });

      if (caseId) {
        const transition = await tx.motorQuotationCase.updateMany({
          where: {
            id: caseId,
            companyId: inspection.companyId,
            status: MotorCaseStatus.INSPECTION_SUBMITTED,
          },
          data: { status: MotorCaseStatus.INSPECTION_APPROVED },
        });
        if (transition.count !== 1) {
          throw new ConflictException(
            'The linked motor case is not in INSPECTION_SUBMITTED status',
          );
        }
        await tx.backOfficeTask.updateMany({
          where: {
            companyId: inspection.companyId,
            idempotencyKey: `INSPECTION:${inspection.quotationId}:ASSIGNMENT`,
            status: 'IN_REVIEW',
          },
          data: { status: 'COMPLETED', resolvedAt: new Date() },
        });
        await tx.outboxEvent.upsert({
          where: { eventKey: `inspection.approved:${inspectionId}` },
          create: {
            eventKey: `inspection.approved:${inspectionId}`,
            aggregateType: 'INSPECTION',
            aggregateId: inspectionId,
            eventType: 'inspection.approved',
            payload: { inspectionId, quotationId: inspection.quotationId, caseId, companyId: inspection.companyId },
            status: 'PENDING',
          },
          update: {},
        });
      }

      this.logger.log(
        `Inspection ${inspectionId} approved by ${actor.role} (${actor.userId})`,
      );
      return updated;
    });
  }

  async rejectInspection(
    inspectionId: string,
    reason: RejectInspectionDto,
    actor?: ActorContext,
  ) {
    if (
      !reason?.reasonText?.trim() ||
      !INSPECTION_REJECTION_CODES.includes(reason.reasonCode)
    ) {
      throw new BadRequestException(
        'A supported rejection reason code and non-empty reason text are required',
      );
    }
    if (actor) {
      this.assertBackOfficeOrAdmin(actor.role);
    }

    const inspection = await this.prisma.motorInspection.findUnique({
      where: { id: inspectionId },
      include: { quotation: true },
    });
    if (!inspection) {
      throw new NotFoundException(`Inspection ${inspectionId} not found`);
    }

    if (actor && inspection.companyId !== actor.companyId) {
      throw new ForbiddenException(
        'Tenant isolation violation: Inspection belongs to another company',
      );
    }

    const nextStatus = this.validateTransition(
      inspection.status,
      'REJECT',
      actor?.role,
    );
    const rejection = {
      reasonCode: reason.reasonCode,
      reasonText: reason.reasonText.trim(),
    };
    const caseId = this.getLinkedCaseId(inspection);

    return this.prisma.$transaction(async (tx) => {
      const updated = await tx.motorInspection.update({
        where: { id: inspectionId },
        data: {
          status: nextStatus,
          rejectedAt: new Date(),
          rejectionCode: rejection.reasonCode,
          rejectionReason: rejection.reasonText,
        },
      });

      await tx.motorInspectionHistory.create({
        data: {
          inspectionId,
          fromStatus: inspection.status,
          toStatus: nextStatus,
          action: 'REJECT',
          actorId: actor?.userId || 'SYSTEM',
          actorRole: (actor?.role as string) || 'SYSTEM',
          reason: JSON.stringify(rejection),
        },
      });

      await tx.quotation.update({
        where: { id: inspection.quotationId },
        data: {
          workflowState: 'INSPECTION_REQUIRED',
          motorMetadata: {
            ...((inspection.quotation?.motorMetadata as any) || {}),
            inspectionStatus: 'REJECTED',
            rejectionCode: rejection.reasonCode,
            rejectionReason: rejection.reasonText,
          },
        },
      });

      if (caseId) {
        const transition = await tx.motorQuotationCase.updateMany({
          where: {
            id: caseId,
            companyId: inspection.companyId,
            status: {
              in: [
                MotorCaseStatus.INSPECTION_SUBMITTED,
                MotorCaseStatus.INSPECTION_REQUIRED,
              ],
            },
          },
          data: { status: MotorCaseStatus.REWORK_REQUIRED },
        });
        if (transition.count !== 1) {
          throw new ConflictException(
            'The linked motor case is not in INSPECTION_SUBMITTED status',
          );
        }
        await tx.backOfficeTask.updateMany({
          where: {
            companyId: inspection.companyId,
            idempotencyKey: `INSPECTION:${inspection.quotationId}:ASSIGNMENT`,
            status: { in: ['IN_REVIEW', 'PENDING'] },
          },
          data: {
            status: 'REJECTED',
            assignedToId: inspection.quotation?.createdById,
            rejectedReason: `${rejection.reasonCode}: ${rejection.reasonText}`,
            resolvedAt: new Date(),
          },
        });
        await tx.outboxEvent.upsert({
          where: { eventKey: `inspection.rejected:${inspectionId}` },
          create: {
            eventKey: `inspection.rejected:${inspectionId}`,
            aggregateType: 'INSPECTION',
            aggregateId: inspectionId,
            eventType: 'inspection.rejected',
            payload: {
              inspectionId,
              quotationId: inspection.quotationId,
              caseId,
              companyId: inspection.companyId,
              ...rejection,
            },
            status: 'PENDING',
          },
          update: {},
        });
      }

      this.logger.log(
        `Inspection ${inspectionId} rejected with ${rejection.reasonCode}`,
      );
      return updated;
    });
  }

  async waiveInspection(
    inspectionId: string,
    reason: string,
    actor: ActorContext,
  ) {
    if (!reason?.trim()) {
      throw new BadRequestException(
        'A non-empty waiver reason is required for underwriting override',
      );
    }
    this.assertBackOfficeOrAdmin(actor.role);

    const inspection = await this.prisma.motorInspection.findUnique({
      where: { id: inspectionId },
      include: { quotation: true },
    });
    if (!inspection) {
      throw new NotFoundException(`Inspection ${inspectionId} not found`);
    }

    if (inspection.companyId !== actor.companyId) {
      throw new ForbiddenException(
        'Tenant isolation violation: Inspection belongs to another company',
      );
    }

    const nextStatus = this.validateTransition(
      inspection.status,
      'WAIVE',
      actor.role,
    );
    const caseId = this.getLinkedCaseId(inspection);

    return this.prisma.$transaction(async (tx) => {
      const updated = await tx.motorInspection.update({
        where: { id: inspectionId },
        data: {
          status: nextStatus,
          waivedById: actor.userId,
          waivedAt: new Date(),
          waiverReason: reason.trim(),
        },
      });

      await tx.motorInspectionHistory.create({
        data: {
          inspectionId,
          fromStatus: inspection.status,
          toStatus: nextStatus,
          action: 'WAIVE',
          actorId: actor.userId,
          actorRole: actor.role as string,
          reason: reason.trim(),
        },
      });

      await tx.quotation.update({
        where: { id: inspection.quotationId },
        data: {
          status: QuotationStatus.DRAFT,
          workflowState: 'INSPECTION_COMPLETED',
          motorMetadata: {
            ...((inspection.quotation?.motorMetadata as any) || {}),
            inspectionStatus: 'WAIVED',
            waiverReason: reason.trim(),
            workflowStatus: 'READY_FOR_PROPOSAL',
          },
        },
      });

      if (caseId) {
        const transition = await tx.motorQuotationCase.updateMany({
          where: {
            id: caseId,
            companyId: inspection.companyId,
            status: {
              in: [
                MotorCaseStatus.INSPECTION_REQUIRED,
                MotorCaseStatus.INSPECTION_SUBMITTED,
              ],
            },
          },
          data: { status: MotorCaseStatus.INSPECTION_WAIVED },
        });
        if (transition.count !== 1) {
          throw new ConflictException(
            'The linked motor case cannot waive inspection from its current status',
          );
        }
        await tx.backOfficeTask.updateMany({
          where: {
            companyId: inspection.companyId,
            idempotencyKey: `INSPECTION:${inspection.quotationId}:ASSIGNMENT`,
            status: { in: ['PENDING', 'IN_REVIEW'] },
          },
          data: {
            status: 'COMPLETED',
            verificationNotes: `Inspection waived: ${reason.trim()}`,
            resolvedAt: new Date(),
          },
        });
        await tx.outboxEvent.upsert({
          where: { eventKey: `inspection.waived:${inspectionId}` },
          create: {
            eventKey: `inspection.waived:${inspectionId}`,
            aggregateType: 'INSPECTION',
            aggregateId: inspectionId,
            eventType: 'inspection.waived',
            payload: {
              inspectionId,
              quotationId: inspection.quotationId,
              caseId,
              companyId: inspection.companyId,
              reason: reason.trim(),
              waivedById: actor.userId,
            },
            status: 'PENDING',
          },
          update: {},
        });
      }

      this.logger.log(
        `Inspection ${inspectionId} waived by ${actor.role} (${actor.userId}): ${reason}`,
      );
      return updated;
    });
  }

  async getInspection(quotationId: string, actor: ActorContext) {
    const inspection = await this.prisma.motorInspection.findUnique({
      where: { quotationId },
      include: {
        history: { orderBy: { createdAt: 'desc' } },
        quotation: { select: { createdById: true, agentId: true, caseId: true } },
      },
    });
    if (!inspection) return null;

    if (inspection.companyId !== actor.companyId) {
      throw new ForbiddenException(
        'Tenant isolation violation: Inspection belongs to another company',
      );
    }
    this.assertInspectionContributor(actor, inspection);

    const missingPhotos = this.getMissingPhotos(inspection);
    const canSubmit =
      missingPhotos.length === 0 &&
      (inspection.status === InspectionStatus.IN_PROGRESS ||
        inspection.status === InspectionStatus.REJECTED);

    const photoProvenance: Record<
      InspectionPhotoType,
      {
        storageKey: string;
        sha256: string;
        recordedAt: string;
        actorId: string;
      } | null
    > = {
      front: null,
      back: null,
      left: null,
      right: null,
      windshield: null,
      chassis: null,
      odometer: null,
    };

    if (inspection.history) {
      for (const h of inspection.history) {
        if (h.action === 'UPLOAD_PHOTO' && h.reason) {
          try {
            const parsed = JSON.parse(h.reason);
            const slot = parsed?.slot as InspectionPhotoType;
            if (slot && photoProvenance[slot] === null && parsed.storageKey) {
              photoProvenance[slot] = {
                storageKey: parsed.storageKey,
                sha256: parsed.sha256,
                recordedAt: parsed.recordedAt || h.createdAt?.toISOString(),
                actorId: h.actorId,
              };
            }
          } catch {
            const match = h.reason.match(/Uploaded photo:\s*(\w+)/i);
            if (match && match[1]) {
              const slot = match[1].toLowerCase() as InspectionPhotoType;
              const fieldObj = MANDATORY_PHOTO_FIELDS.find(
                (f) => f.type === slot,
              );
              const storageKey = fieldObj
                ? (inspection as any)[fieldObj.key]
                : null;
              if (slot && photoProvenance[slot] === null && storageKey) {
                photoProvenance[slot] = {
                  storageKey,
                  sha256: crypto
                    .createHash('sha256')
                    .update(`${inspection.id}:${slot}:${storageKey}`)
                    .digest('hex'),
                  recordedAt: h.createdAt?.toISOString(),
                  actorId: h.actorId,
                };
              }
            }
          }
        }
      }
    }

    for (const { key, type } of MANDATORY_PHOTO_FIELDS) {
      const storageKey = (inspection as any)[key];
      if (storageKey && !photoProvenance[type]) {
        photoProvenance[type] = {
          storageKey,
          sha256: crypto
            .createHash('sha256')
            .update(`${inspection.id}:${type}:${storageKey}`)
            .digest('hex'),
          recordedAt:
            inspection.updatedAt?.toISOString() ||
            inspection.createdAt?.toISOString(),
          actorId: inspection.createdById || 'SYSTEM',
        };
      }
    }

    return {
      ...inspection,
      photoProvenance,
      missingPhotos,
      canSubmit,
    };
  }

  getMissingPhotos(inspection: any): InspectionPhotoType[] {
    return MANDATORY_PHOTO_FIELDS.filter(({ key }) => !inspection[key]).map(
      ({ type }) => type,
    );
  }
}
