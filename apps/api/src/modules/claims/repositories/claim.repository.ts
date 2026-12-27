import { Injectable } from '@nestjs/common';
import {
  Prisma,
  Claim,
  ClaimDocument,
  ClaimHistory,
  ClaimCommunication,
  ClaimStatus,
} from '@prisma/client';
import { PrismaService } from '../../../database/prisma.service';

import { checkOptimisticLock } from '../../../common/utils/optimistic-lock';

const claimWithRelations = Prisma.validator<Prisma.ClaimDefaultArgs>()({
  include: {
    policy: true,
    contact: true,
    account: true,
    documents: true,
    histories: { orderBy: { createdAt: 'desc' } },
    communications: { orderBy: { sentAt: 'desc' } },
  },
});

export type ClaimWithRelations = Prisma.ClaimGetPayload<
  typeof claimWithRelations
>;

@Injectable()
export class ClaimRepository {
  constructor(private readonly prisma: PrismaService) {}

  async generateClaimNumber(): Promise<string> {
    try {
      const result = await this.prisma.$queryRaw<[{ nextval: bigint }]>`
        SELECT nextval('claim_number_seq')`;
      return `CLM-${result[0].nextval.toString().padStart(6, '0')}`;
    } catch {
      await this.prisma
        .$executeRaw`CREATE SEQUENCE IF NOT EXISTS claim_number_seq START 1;`;
      const retry = await this.prisma.$queryRaw<[{ nextval: bigint }]>`
        SELECT nextval('claim_number_seq')`;
      return `CLM-${retry[0].nextval.toString().padStart(6, '0')}`;
    }
  }

  async create(
    data: Prisma.ClaimCreateInput,
    tx?: Prisma.TransactionClient,
  ): Promise<ClaimWithRelations> {
    const client = tx || this.prisma;
    return client.claim.create({
      data,
      include: {
        policy: true,
        contact: true,
        account: true,
        documents: true,
        histories: { orderBy: { createdAt: 'desc' } },
        communications: { orderBy: { sentAt: 'desc' } },
      },
    });
  }

  async findById(
    id: string,
    companyId?: string,
  ): Promise<ClaimWithRelations | null> {
    return this.prisma.claim.findFirst({
      where: { id, deletedAt: null, ...(companyId ? { companyId } : {}) },
      include: {
        policy: true,
        contact: true,
        account: true,
        documents: true,
        histories: { orderBy: { createdAt: 'desc' } },
        communications: { orderBy: { sentAt: 'desc' } },
      },
    });
  }

  async findByClaimNumber(
    claimNumber: string,
    companyId?: string,
  ): Promise<ClaimWithRelations | null> {
    return this.prisma.claim.findFirst({
      where: {
        claimNumber,
        deletedAt: null,
        ...(companyId ? { companyId } : {}),
      },
      include: {
        policy: true,
        contact: true,
        account: true,
        documents: true,
        histories: { orderBy: { createdAt: 'desc' } },
        communications: { orderBy: { sentAt: 'desc' } },
      },
    });
  }

  async findAll(
    skip?: number,
    take?: number,
    where?: Prisma.ClaimWhereInput,
    orderBy?: Prisma.ClaimOrderByWithRelationInput,
  ): Promise<ClaimWithRelations[]> {
    const { organizationId, ...safeWhere } = (where || {}) as any;
    const companyId = safeWhere.companyId || organizationId;
    const finalWhere = {
      ...safeWhere,
      ...(companyId ? { companyId } : {}),
      deletedAt: null,
    };
    return this.prisma.claim.findMany({
      skip,
      take,
      where: finalWhere,
      include: {
        policy: true,
        contact: true,
        account: true,
        documents: true,
        histories: { orderBy: { createdAt: 'desc' } },
        communications: { orderBy: { sentAt: 'desc' } },
      },
      orderBy: orderBy || { createdAt: 'desc' },
    });
  }

  async count(where?: Prisma.ClaimWhereInput): Promise<number> {
    const { organizationId, ...safeWhere } = (where || {}) as any;
    const companyId = safeWhere.companyId || organizationId;
    const finalWhere = {
      ...safeWhere,
      ...(companyId ? { companyId } : {}),
      deletedAt: null,
    };
    return this.prisma.claim.count({
      where: finalWhere,
    });
  }

  async update(
    id: string,
    data: Prisma.ClaimUpdateInput,
    tx?: Prisma.TransactionClient,
    expectedVersion?: number,
  ): Promise<ClaimWithRelations> {
    const client = tx || this.prisma;
    if (expectedVersion !== undefined) {
      const nextVersion = await checkOptimisticLock(
        client.claim,
        id,
        expectedVersion,
      );
      data.version = nextVersion;
    }
    return client.claim.update({
      where: { id },
      data,
      include: {
        policy: true,
        contact: true,
        account: true,
        documents: true,
        histories: { orderBy: { createdAt: 'desc' } },
        communications: { orderBy: { sentAt: 'desc' } },
      },
    });
  }

  /**
   * Conditional atomic claim update guarded against terminal/committed status races (F-06).
   */
  async updateIfNotInStatuses(
    id: string,
    forbiddenStatuses: ClaimStatus[],
    data: Prisma.ClaimUncheckedUpdateManyInput,
    companyId?: string,
  ): Promise<ClaimWithRelations | null> {
    const result = await this.prisma.claim.updateMany({
      where: {
        id,
        deletedAt: null,
        ...(companyId ? { companyId } : {}),
        status: { notIn: forbiddenStatuses },
      },
      data,
    });
    if (result.count !== 1) return null;
    return this.findById(id, companyId);
  }

  async addDocument(
    data: Prisma.ClaimDocumentCreateInput,
  ): Promise<ClaimDocument> {
    return this.prisma.claimDocument.create({ data });
  }

  async addHistoryEntry(
    claimId: string,
    status: ClaimStatus,
    action: string,
    comments?: string,
    createdById?: string,
    tx?: Prisma.TransactionClient,
  ): Promise<ClaimHistory> {
    const client = tx || this.prisma;
    const data: Prisma.ClaimHistoryCreateInput = {
      status,
      action,
      comments,
      claim: { connect: { id: claimId } },
    };

    if (createdById) {
      data.createdBy = { connect: { id: createdById } };
    }

    return client.claimHistory.create({ data });
  }

  async recordInsurerDecision(
    claimId: string,
    decision: 'APPROVED' | 'REJECTED',
    reason: string,
    approvedAmount: number | null,
    userId: string,
    tx?: Prisma.TransactionClient,
  ): Promise<ClaimHistory> {
    const client = tx || this.prisma;
    const claim = await client.claim.findUnique({ where: { id: claimId } });
    if (!claim) throw new Error(`Claim ${claimId} not found`);

    // Map decision to ClaimStatus
    const newStatus: ClaimStatus =
      decision === 'APPROVED' ? 'APPROVED' : 'REJECTED';

    await client.claim.update({
      where: { id: claimId },
      data: {
        status: newStatus,
        ...(approvedAmount !== null && decision === 'APPROVED'
          ? { approvedAmount }
          : {}),
      },
    });

    return this.addHistoryEntry(
      claimId,
      newStatus,
      `Insurer decision recorded: ${decision}. Reason: ${reason}`,
      reason,
      userId,
      client,
    );
  }

  async addCommunication(
    data: Prisma.ClaimCommunicationCreateInput,
    tx?: Prisma.TransactionClient,
  ): Promise<ClaimCommunication> {
    const client = tx || this.prisma;
    return client.claimCommunication.create({ data });
  }
}
