import {
  Injectable,
  NotFoundException,
  BadRequestException,
  ForbiddenException,
} from '@nestjs/common';
import { PrismaService } from '../../../database/prisma.service';
import { ProposalStatus, PolicyStatus } from '@prisma/client';
import type { RequestUser } from '../../auth/decorators/current-user.decorator';
import { checkOptimisticLock } from '../../../common/utils/optimistic-lock';
import { WorkflowEngineService } from '../../platform/workflow/services/workflow-engine.service';
import { PaginationDto } from '../../../common/pagination/pagination.dto';
import { PaginatedResponseDto } from '../../../common/pagination/paginated-response.dto';

import { NumberingEngineService } from '../../administration/services/numbering-engine/numbering-engine.service';

@Injectable()
export class ProposalService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly workflowEngine: WorkflowEngineService,
    private readonly numberingEngine: NumberingEngineService,
  ) {}

  private async generatePropNumber(): Promise<string> {
    return this.numberingEngine.generateNext('PROPOSAL');
  }

  async getProposals(userOrUserId?: any, pagination?: PaginationDto) {
    const page = pagination?.page || 1;
    const limit = pagination?.limit || 25;
    const sortBy = pagination?.sortBy || 'createdAt';
    const sortOrder = pagination?.sortOrder || 'desc';
    const skip = (page - 1) * limit;

    const user = typeof userOrUserId === 'object' ? userOrUserId : null;
    const userId =
      typeof userOrUserId === 'string'
        ? userOrUserId
        : user?.role === 'AGENT'
          ? user.id
          : undefined;
    const actorCompanyId = user?.companyId || user?.organizationId;

    const where: any = {
      ...(actorCompanyId ? { quotation: { companyId: actorCompanyId } } : {}),
      ...(userId ? { submittedById: userId } : {}),
    };
    if (pagination?.status) {
      where.status = pagination.status;
    }
    const data = await this.prisma.proposal.findMany({
      skip,
      take: limit,
      where,
      include: { contact: true, quotation: true },
      orderBy: { [sortBy]: sortOrder },
    });
    const total = await this.prisma.proposal.count({ where });

    const mapped = data.map((prop) => this.attachWorkflowState(prop));
    return new PaginatedResponseDto(mapped, total, page, limit);
  }

  private async findProposalByIdOrNumber(idOrNumber: string) {
    const isUUID =
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
        idOrNumber,
      );
    return this.prisma.proposal.findFirst({
      where: isUUID
        ? { OR: [{ id: idOrNumber }, { proposalNumber: idOrNumber }] }
        : { proposalNumber: idOrNumber },
      include: {
        contact: true,
        quotation: true,
        documents: { include: { document: true } },
        histories: {
          include: {
            performedBy: { select: { firstName: true, lastName: true } },
          },
        },
      },
    });
  }

  private assertProposalAccess(
    prop: any,
    actor?: any,
    options?: { denyAgent?: boolean; crossOrgAsNotFound?: boolean },
  ) {
    const actorCompanyId =
      actor?.companyId || actor?.organizationId || actor?.user?.companyId;
    if (
      actorCompanyId &&
      prop.quotation?.companyId &&
      prop.quotation.companyId !== actorCompanyId
    ) {
      if (options?.crossOrgAsNotFound) {
        throw new NotFoundException('Proposal not found');
      }
      throw new ForbiddenException('Proposal belongs to another organization');
    }

    const actorRole = actor?.role || actor?.user?.role;
    const actorId = actor?.id || actor?.userId || actor?.user?.id;
    if (actorRole === 'AGENT') {
      if (options?.denyAgent) {
        throw new ForbiddenException(
          'Agents are not authorized to review or approve proposals',
        );
      }
      if (actorId && prop.submittedById !== actorId) {
        throw new ForbiddenException(
          'You do not have permission to access this proposal',
        );
      }
    }
  }

  async getProposalDetails(id: string, user: RequestUser) {
    const prop = await this.findProposalByIdOrNumber(id);
    if (!prop) {
      throw new NotFoundException('Proposal not found');
    }

    this.assertProposalAccess(prop, user, { crossOrgAsNotFound: true });

    return this.attachWorkflowState(prop);
  }

  private attachWorkflowState(prop: any) {
    const proposalNextActions: Record<
      string,
      { waitingFor: string; nextAction: string }
    > = {
      DRAFT: {
        waitingFor: 'Document Upload & Customer Signature',
        nextAction: 'Upload KYC documents and sign proposal form',
      },
      SUBMITTED: {
        waitingFor: 'Underwriting Verification',
        nextAction: 'Underwriter review and risk verification',
      },
      UNDER_REVIEW: {
        waitingFor: 'Underwriting Approval',
        nextAction: 'Approve or reject proposal terms',
      },
      APPROVED: {
        waitingFor: 'Premium Payment',
        nextAction: 'Collect premium payment for policy conversion',
      },
      REJECTED: { waitingFor: 'None', nextAction: 'Proposal rejected' },
      POLICY_ISSUED: {
        waitingFor: 'None',
        nextAction: 'Policy issued successfully',
      },
    };
    const prAction = proposalNextActions[prop.status] || {
      waitingFor: 'Review',
      nextAction: 'Assess proposal',
    };
    const contactName =
      [prop.contact?.firstName, prop.contact?.lastName]
        .filter(Boolean)
        .join(' ') || 'Customer Prospect';
    const productLine = prop.quotation?.productType || 'Motor Comprehensive';
    const totalPremium = prop.quotation?.totalPremium
      ? Number(prop.quotation.totalPremium)
      : 0;
    const documentsCount =
      prop.documents?.filter((d: any) => Boolean(d.documentId)).length || 0;
    const checklistProgress = prop.documents?.length
      ? Math.round((documentsCount / prop.documents.length) * 100)
      : 0;

    return {
      ...prop,
      contactName,
      productLine,
      totalPremium,
      documentsCount,
      checklistProgress,
      workflowState: {
        status: prop.status,
        ownerId: prop.submittedById,
        ownerName: contactName,
        waitingFor: prAction.waitingFor,
        nextAction: prAction.nextAction,
        blocker: null,
        dueAt: null,
        lastTransitionAt: prop.updatedAt,
      },
    };
  }

  async createProposal(quotationId: string, userId: string, actor?: any) {
    const quotation = await this.prisma.quotation.findUnique({
      where: { id: quotationId },
    });

    if (!quotation) {
      throw new NotFoundException('Quotation not found');
    }

    const actorCompanyId =
      actor?.companyId || actor?.organizationId || actor?.user?.companyId;
    if (
      actorCompanyId &&
      quotation.companyId &&
      quotation.companyId !== actorCompanyId
    ) {
      throw new ForbiddenException('Quotation belongs to another organization');
    }

    if (quotation.expiryDate && new Date(quotation.expiryDate) < new Date()) {
      throw new BadRequestException(
        'Quotation has expired. Please regenerate quotation with current tariff rates.',
      );
    }

    const inspection = await this.prisma.motorInspection.findUnique({
      where: { quotationId },
    });

    if (inspection) {
      const isApproved =
        inspection.status === ('COMPLETED' as any) ||
        inspection.status === ('APPROVED' as any) ||
        inspection.status === ('WAIVED' as any);

      if (!isApproved) {
        throw new BadRequestException(
          `Vehicle inspection is required and must be completed/approved prior to proposal generation (current inspection status: ${inspection.status}).`,
        );
      }
    }

    const proposalNumber = await this.generatePropNumber();

    return this.prisma.$transaction(async (tx) => {
      const proposal = await tx.proposal.create({
        data: {
          proposalNumber,
          quotationId,
          contactId: quotation.contactId,
          submittedById: userId,
          status: ProposalStatus.DRAFT,
        },
      });

      // Seed mandatory documents list (PAN is optional)
      const mandatoryDocs = [
        'RC',
        'Previous Policy',
        'Driving Licence',
        'PAN',
        'Aadhaar',
      ];
      for (const docName of mandatoryDocs) {
        await tx.proposalDocument.create({
          data: {
            proposalId: proposal.id,
            documentId: null, // Set to null instead of ''
            mandatory: docName !== 'PAN',
            verified: false,
            remarks: docName,
          },
        });
      }

      await tx.proposalHistory.create({
        data: {
          proposalId: proposal.id,
          status: ProposalStatus.DRAFT,
          comments: 'Proposal initialized as draft',
          performedById: userId,
        },
      });

      return proposal;
    });
  }

  async attachDocument(
    proposalId: string,
    checklistItemId: string,
    documentId: string,
    userId: string,
    actor?: any,
  ) {
    const prop = await this.findProposalByIdOrNumber(proposalId);
    if (!prop) {
      throw new NotFoundException('Proposal not found');
    }

    // F-14 FIX: Enforce consistent tenant AND agent ownership checks
    const effectiveActor = actor || { id: userId };
    this.assertProposalAccess(prop, effectiveActor);

    // F-11 FIX: Verify supplied documentId exists, is active, belongs to the same tenant,
    // and (for agents) was uploaded by the acting agent. Never auto-verify on attachment.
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

    const actorCompanyId = effectiveActor?.companyId || effectiveActor?.organizationId;
    const docCompanyId =
      doc.uploadedBy?.companyId ||
      doc.uploadedBy?.branch?.zone?.region?.company?.id;
    if (!docCompanyId || (actorCompanyId && docCompanyId !== actorCompanyId)) {
      throw new ForbiddenException('Document belongs to another organization');
    }

    const actorRole = effectiveActor?.role || effectiveActor?.user?.role;
    const actorId = effectiveActor?.id || effectiveActor?.userId || userId;
    if (actorRole === 'AGENT' && doc.uploadedById !== actorId) {
      throw new ForbiddenException(
        'You do not have permission to attach this document',
      );
    }

    const propDoc = await this.prisma.proposalDocument.findUnique({
      where: { id: checklistItemId },
    });

    if (!propDoc || propDoc.proposalId !== prop.id) {
      throw new NotFoundException('Checklist item not found');
    }

    const updated = await this.prisma.proposalDocument.update({
      where: { id: checklistItemId },
      data: {
        documentId,
        verified: false,
      },
    });

    return updated;
  }

  async submitProposal(
    id: string,
    userId: string,
    expectedVersion?: number,
    actor?: any,
  ) {
    const prop = await this.findProposalByIdOrNumber(id);

    if (!prop) {
      throw new NotFoundException('Proposal not found');
    }

    // F-14 FIX: Enforce consistent tenant AND agent ownership checks
    this.assertProposalAccess(prop, actor || { id: userId });

    const missingDocs = prop.documents.filter(
      (d) => d.mandatory && !d.documentId,
    );
    if (missingDocs.length > 0) {
      throw new BadRequestException(
        `Cannot submit proposal. Mandatory documents are missing: ${missingDocs.map((m) => m.remarks).join(', ')}`,
      );
    }

    if (expectedVersion !== undefined) {
      await checkOptimisticLock(this.prisma.proposal, prop.id, expectedVersion);
    }

    const workflow = await this.prisma.workflow.findFirst({
      where: { module: 'PROPOSALS', active: true },
      include: {
        transitions: {
          include: { fromState: true, toState: true },
        },
      },
    });

    if (!workflow) {
      throw new BadRequestException(
        'Proposal workflow configuration not found',
      );
    }

    const transition = workflow.transitions.find(
      (t) => t.fromState?.code === 'DRAFT' && t.toState.code === 'SUBMITTED',
    );

    if (!transition) {
      throw new BadRequestException('Submit Proposal transition not found');
    }

    await this.workflowEngine.transition(
      'PROPOSAL',
      prop.id,
      transition.id,
      userId,
      'Proposal submitted for underwriting review',
    );

    return this.prisma.proposal.findUnique({
      where: { id: prop.id },
      include: { documents: true },
    });
  }

  async reviewProposal(
    id: string,
    approve: boolean,
    remarks: string,
    reviewerId: string,
    expectedVersion?: number,
    actor?: any,
  ) {
    const prop = await this.findProposalByIdOrNumber(id);

    if (!prop) {
      throw new NotFoundException('Proposal not found');
    }

    // F-14 FIX: Enforce tenant access and block agents from underwriting review
    this.assertProposalAccess(prop, actor || { id: reviewerId }, { denyAgent: true });

    if (
      prop.status === ProposalStatus.POLICY_ISSUED ||
      prop.status === ProposalStatus.APPROVED ||
      prop.status === ProposalStatus.REJECTED
    ) {
      throw new BadRequestException(
        `Cannot review a proposal in status: ${prop.status}`,
      );
    }

    if (expectedVersion !== undefined) {
      await checkOptimisticLock(this.prisma.proposal, prop.id, expectedVersion);
    }

    const workflow = await this.prisma.workflow.findFirst({
      where: { module: 'PROPOSALS', active: true },
      include: {
        transitions: {
          include: { fromState: true, toState: true },
        },
      },
    });

    if (!workflow) {
      throw new BadRequestException(
        'Proposal workflow configuration not found',
      );
    }

    const variables = {
      premiumAmount: Number(prop.quotation?.totalPremium) || 0,
      basePremium: Number(prop.quotation?.basePremium) || 0,
      status: prop.status,
    };

    let transitionToExecute;
    if (prop.status === ProposalStatus.SUBMITTED) {
      // Direct transition using Start Review
      transitionToExecute = workflow.transitions.find(
        (t) =>
          t.fromState?.code === 'SUBMITTED' &&
          t.toState.code === 'UNDER_REVIEW',
      );
    } else if (prop.status === ProposalStatus.UNDER_REVIEW) {
      if (approve) {
        transitionToExecute = workflow.transitions.find((t) => {
          if (
            t.fromState?.code !== 'UNDER_REVIEW' ||
            t.toState.code !== 'APPROVED'
          )
            return false;

          const conditions = t.conditions as any;
          if (!conditions) return true;

          const logic = conditions.logic || 'AND';
          const rules = conditions.rules || [];
          if (rules.length === 0) return true;

          if (logic === 'AND') {
            return rules.every((rule: any) => {
              const val = variables[rule.field];
              if (rule.operator === 'lte') return val <= rule.value;
              if (rule.operator === 'gt') return val > rule.value;
              return false;
            });
          }
          return false;
        });
      } else {
        transitionToExecute = workflow.transitions.find(
          (t) =>
            t.fromState?.code === 'UNDER_REVIEW' &&
            t.toState.code === 'REJECTED',
        );
      }
    }

    if (!transitionToExecute) {
      throw new BadRequestException(
        `No valid transition path found for proposal in status ${prop.status}`,
      );
    }

    await this.workflowEngine.transition(
      'PROPOSAL',
      prop.id,
      transitionToExecute.id,
      reviewerId,
      remarks || (approve ? 'Proposal approved' : 'Proposal rejected'),
    );

    const updatedProposal = await this.prisma.proposal.findUnique({
      where: { id: prop.id },
    });

    const policy = await this.prisma.policy.findFirst({
      where: { proposalId: prop.id },
    });

    return {
      proposal: updatedProposal,
      policy,
      message: approve ? 'Policy issued successfully' : 'Proposal rejected',
    };
  }
}
