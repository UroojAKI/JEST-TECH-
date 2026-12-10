import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import {
  Prisma,
  RoleType,
  VoiceCallDirection,
  VoiceCallOutcome,
  VoiceCallReviewResult,
  VoiceCallStatus,
} from '@prisma/client';
import { PrismaService } from '../../database/prisma.service';
import type { RequestUser } from '../auth/decorators/current-user.decorator';

export interface VoiceCallListQuery {
  direction?: string;
  outcome?: string;
  status?: string;
  review?: string; // CORRECT | INCORRECT | PENDING (not reviewed yet)
  page?: number;
  limit?: number;
}

export interface VoiceCallReviewInput {
  result: string;
  note?: string;
}

const REVIEW_NOTE_MAX = 1000;

const CONTACT_SELECT = { id: true, contactCode: true, firstName: true, lastName: true, phone: true } as const;

/**
 * Read-only views of AI voice calls for CRM users (the "AI Calls" pages).
 * Always scoped to the user's company. Admin and back office see every call of the
 * company; an agent sees only calls linked to their own agent record.
 */
@Injectable()
export class VoiceCallsService {
  constructor(private readonly prisma: PrismaService) {}

  async list(user: RequestUser, query: VoiceCallListQuery) {
    const page = Math.max(1, Number(query.page) || 1);
    const limit = Math.min(100, Math.max(1, Number(query.limit) || 25));

    const where: Prisma.VoiceCallWhereInput = { companyId: user.companyId, ...this.agentScope(user) };
    if (isEnumValue(VoiceCallDirection, query.direction)) where.direction = query.direction;
    if (isEnumValue(VoiceCallOutcome, query.outcome)) where.outcome = query.outcome;
    if (isEnumValue(VoiceCallStatus, query.status)) where.status = query.status;
    if (isEnumValue(VoiceCallReviewResult, query.review)) where.reviewResult = query.review;
    else if (query.review === 'PENDING') {
      where.reviewResult = null;
      where.status = VoiceCallStatus.COMPLETED;
    }

    const [total, rows] = await Promise.all([
      this.prisma.voiceCall.count({ where }),
      this.prisma.voiceCall.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * limit,
        take: limit,
        select: {
          id: true,
          direction: true,
          campaignType: true,
          status: true,
          outcome: true,
          language: true,
          verified: true,
          callerPhone: true,
          durationSeconds: true,
          createdAt: true,
          answeredAt: true,
          endedAt: true,
          reviewResult: true,
          contact: { select: CONTACT_SELECT },
          policy: { select: { id: true, policyNumber: true } },
          _count: { select: { turns: true } },
        },
      }),
    ]);

    return {
      data: rows.map(({ _count, ...call }) => ({ ...call, turnCount: _count.turns })),
      total,
      page,
      limit,
      totalPages: Math.max(1, Math.ceil(total / limit)),
    };
  }

  async findOne(user: RequestUser, id: string) {
    const call = await this.prisma.voiceCall.findFirst({
      where: { id, companyId: user.companyId, ...this.agentScope(user) },
      select: {
        id: true,
        direction: true,
        campaignType: true,
        status: true,
        outcome: true,
        skipReasons: true,
        language: true,
        modelVersion: true,
        verified: true,
        verifyAttempts: true,
        attemptNumber: true,
        daysBeforeExpiry: true,
        callerPhone: true,
        durationSeconds: true,
        failureReason: true,
        recordingKey: true,
        reviewResult: true,
        reviewNote: true,
        reviewedById: true,
        reviewedAt: true,
        scheduledFor: true,
        createdAt: true,
        answeredAt: true,
        endedAt: true,
        contact: { select: CONTACT_SELECT },
        policy: { select: { id: true, policyNumber: true, expiryDate: true, status: true } },
        agent: { select: { id: true, agentCode: true, user: { select: { firstName: true, lastName: true } } } },
        turns: {
          orderBy: { seq: 'asc' },
          select: { seq: true, speaker: true, text: true, toolName: true, safetyFlags: true, latencyMs: true, createdAt: true },
        },
      },
    });
    if (!call) throw new NotFoundException('AI call not found');

    // Tasks the bot created mention the call id in their description ("See AI ... call <id>").
    const tasks = await this.prisma.task.findMany({
      where: {
        deletedAt: null,
        description: { contains: call.id },
        OR: [{ assignedTo: { companyId: user.companyId } }, { customer: { companyId: user.companyId } }],
      },
      orderBy: { createdAt: 'asc' },
      select: {
        id: true,
        taskCode: true,
        title: true,
        type: true,
        priority: true,
        status: true,
        dueDate: true,
        assignedTo: { select: { firstName: true, lastName: true, email: true } },
      },
    });

    const reviewedBy = call.reviewedById
      ? await this.prisma.user.findFirst({
          where: { id: call.reviewedById, companyId: user.companyId },
          select: { firstName: true, lastName: true },
        })
      : null;

    return { ...call, tasks, reviewedBy };
  }

  /** Record a person's verdict on a finished call (feeds the accuracy figure). */
  async review(user: RequestUser, id: string, input: VoiceCallReviewInput) {
    if (!isEnumValue(VoiceCallReviewResult, input?.result)) {
      throw new BadRequestException('result must be CORRECT or INCORRECT');
    }
    const note = typeof input.note === 'string' ? input.note.trim().slice(0, REVIEW_NOTE_MAX) : '';
    if (input.result === VoiceCallReviewResult.INCORRECT && !note) {
      throw new BadRequestException('Please say what the bot got wrong');
    }

    const res = await this.prisma.voiceCall.updateMany({
      where: { id, companyId: user.companyId },
      data: {
        reviewResult: input.result,
        reviewNote: note || null,
        reviewedById: user.id,
        reviewedAt: new Date(),
      },
    });
    if (res.count !== 1) throw new NotFoundException('AI call not found');
    return { ok: true, reviewResult: input.result };
  }

  /** Accuracy figures for the AI Calls dashboard. */
  async stats(user: RequestUser) {
    const base: Prisma.VoiceCallWhereInput = { companyId: user.companyId, ...this.agentScope(user) };
    const finished: Prisma.VoiceCallWhereInput = { ...base, status: VoiceCallStatus.COMPLETED };

    const [total, completed, verified, correct, incorrect, byOutcome, latency, flaggedTurns] = await Promise.all([
      this.prisma.voiceCall.count({ where: base }),
      this.prisma.voiceCall.count({ where: finished }),
      this.prisma.voiceCall.count({ where: { ...finished, verified: true } }),
      this.prisma.voiceCall.count({ where: { ...base, reviewResult: VoiceCallReviewResult.CORRECT } }),
      this.prisma.voiceCall.count({ where: { ...base, reviewResult: VoiceCallReviewResult.INCORRECT } }),
      this.prisma.voiceCall.groupBy({ by: ['outcome'], where: finished, _count: { _all: true } }),
      this.prisma.voiceCallTurn.aggregate({
        where: { speaker: 'BOT', latencyMs: { not: null }, voiceCall: base },
        _avg: { latencyMs: true },
        _count: { _all: true },
      }),
      this.prisma.voiceCallTurn.count({ where: { voiceCall: base, NOT: { safetyFlags: { isEmpty: true } } } }),
    ]);

    const reviewed = correct + incorrect;
    return {
      totalCalls: total,
      completedCalls: completed,
      verifiedPercent: percent(verified, completed),
      reviewedCalls: reviewed,
      pendingReview: Math.max(0, completed - reviewed),
      correctCalls: correct,
      incorrectCalls: incorrect,
      accuracyPercent: percent(correct, reviewed),
      avgReplySeconds:
        latency._avg.latencyMs === null ? null : Math.round(latency._avg.latencyMs / 100) / 10,
      safetyFlaggedLines: flaggedTurns,
      outcomes: byOutcome
        .map((o) => ({ outcome: o.outcome ?? 'NO_OUTCOME', count: o._count._all }))
        .sort((a, b) => b.count - a.count),
    };
  }

  /** Agents only see calls handled for them; admin and back office see the whole company. */
  private agentScope(user: RequestUser): Prisma.VoiceCallWhereInput {
    const roles = user.roles?.length ? user.roles : [user.role];
    if (roles.includes(RoleType.ADMIN) || roles.includes(RoleType.BACK_OFFICE)) return {};
    return { agentId: user.agentId ?? '__no_agent__' };
  }
}

function percent(part: number, whole: number): number | null {
  return whole ? Math.round((part / whole) * 1000) / 10 : null;
}

function isEnumValue<T extends Record<string, string>>(e: T, value: unknown): value is T[keyof T] {
  return typeof value === 'string' && (Object.values(e) as string[]).includes(value);
}
