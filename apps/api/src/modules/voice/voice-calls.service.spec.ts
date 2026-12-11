import { BadRequestException, NotFoundException } from '@nestjs/common';
import { RoleType, VoiceCallReviewResult, VoiceCallStatus } from '@prisma/client';
import { VoiceCallsService } from './voice-calls.service';

const admin: any = { id: 'user-admin', companyId: 'co-1', role: RoleType.ADMIN, roles: [RoleType.ADMIN] };
const agent: any = { id: 'user-agent', companyId: 'co-1', role: RoleType.AGENT, roles: [RoleType.AGENT], agentId: 'agent-7' };

describe('VoiceCallsService (AI Calls pages)', () => {
  let prisma: any;
  let service: VoiceCallsService;

  beforeEach(() => {
    prisma = {
      voiceCall: {
        count: jest.fn().mockResolvedValue(0),
        findMany: jest.fn().mockResolvedValue([]),
        findFirst: jest.fn(),
        updateMany: jest.fn(),
        groupBy: jest.fn().mockResolvedValue([]),
      },
      voiceCallTurn: {
        aggregate: jest.fn().mockResolvedValue({ _avg: { latencyMs: null }, _count: { _all: 0 } }),
        count: jest.fn().mockResolvedValue(0),
      },
      task: { findMany: jest.fn().mockResolvedValue([]) },
      user: { findFirst: jest.fn() },
    };
    service = new VoiceCallsService(prisma);
  });

  // ------------------------------------------------------------------ list

  describe('list', () => {
    it('shows only calls of the user’s company, newest first, with the number of lines', async () => {
      prisma.voiceCall.count.mockResolvedValue(1);
      prisma.voiceCall.findMany.mockResolvedValue([{ id: 'call-1', reviewResult: null, _count: { turns: 5 } }]);

      const res = await service.list(admin, {});

      const args = prisma.voiceCall.findMany.mock.calls[0][0];
      expect(args.where).toEqual({ companyId: 'co-1' });
      expect(args.orderBy).toEqual({ createdAt: 'desc' });
      expect(res.data).toEqual([{ id: 'call-1', reviewResult: null, turnCount: 5 }]);
      expect(res).toMatchObject({ total: 1, page: 1, limit: 25, totalPages: 1 });
    });

    it('an agent only sees calls handled for them', async () => {
      await service.list(agent, {});
      expect(prisma.voiceCall.findMany.mock.calls[0][0].where).toEqual({ companyId: 'co-1', agentId: 'agent-7' });
    });

    it('an agent without an agent record sees nothing', async () => {
      await service.list({ ...agent, agentId: undefined }, {});
      expect(prisma.voiceCall.findMany.mock.calls[0][0].where.agentId).toBe('__no_agent__');
    });

    it('filters by direction, outcome and review result', async () => {
      await service.list(admin, { direction: 'INBOUND', outcome: 'CALLBACK_SCHEDULED', review: 'INCORRECT' });
      expect(prisma.voiceCall.findMany.mock.calls[0][0].where).toMatchObject({
        direction: 'INBOUND',
        outcome: 'CALLBACK_SCHEDULED',
        reviewResult: 'INCORRECT',
      });
    });

    it('"waiting for review" means finished calls nobody has checked', async () => {
      await service.list(admin, { review: 'PENDING' });
      expect(prisma.voiceCall.findMany.mock.calls[0][0].where).toMatchObject({
        reviewResult: null,
        status: VoiceCallStatus.COMPLETED,
      });
    });

    it('ignores unknown filter values instead of failing', async () => {
      await service.list(admin, { direction: 'SIDEWAYS', outcome: 'DROP TABLE', review: 'MAYBE' });
      expect(prisma.voiceCall.findMany.mock.calls[0][0].where).toEqual({ companyId: 'co-1' });
    });

    it('keeps page and page size within limits', async () => {
      prisma.voiceCall.count.mockResolvedValue(250);
      const res = await service.list(admin, { page: 3, limit: 500 });
      const args = prisma.voiceCall.findMany.mock.calls[0][0];
      expect(args.take).toBe(100);
      expect(args.skip).toBe(200);
      expect(res.totalPages).toBe(3);

      await service.list(admin, { page: -4, limit: 0 });
      expect(prisma.voiceCall.findMany.mock.calls[1][0]).toMatchObject({ skip: 0, take: 25 });
    });
  });

  // ------------------------------------------------------------------ findOne

  describe('findOne', () => {
    it('returns the call with its tasks and who reviewed it', async () => {
      prisma.voiceCall.findFirst.mockResolvedValue({ id: 'call-1', reviewedById: 'user-admin', turns: [] });
      prisma.task.findMany.mockResolvedValue([{ id: 'task-1', taskCode: 'TSK-000001' }]);
      prisma.user.findFirst.mockResolvedValue({ firstName: 'System', lastName: 'Administrator' });

      const call: any = await service.findOne(admin, 'call-1');

      expect(prisma.voiceCall.findFirst.mock.calls[0][0].where).toEqual({ id: 'call-1', companyId: 'co-1' });
      expect(prisma.task.findMany.mock.calls[0][0].where.description).toEqual({ contains: 'call-1' });
      expect(prisma.user.findFirst.mock.calls[0][0].where).toEqual({ id: 'user-admin', companyId: 'co-1' });
      expect(call.tasks).toHaveLength(1);
      expect(call.reviewedBy).toEqual({ firstName: 'System', lastName: 'Administrator' });
    });

    it('a call that is not reviewed has no reviewer', async () => {
      prisma.voiceCall.findFirst.mockResolvedValue({ id: 'call-1', reviewedById: null, turns: [] });
      const call: any = await service.findOne(admin, 'call-1');
      expect(call.reviewedBy).toBeNull();
      expect(prisma.user.findFirst).not.toHaveBeenCalled();
    });

    it('a call of another company (or another agent) is "not found"', async () => {
      prisma.voiceCall.findFirst.mockResolvedValue(null);
      await expect(service.findOne(agent, 'call-x')).rejects.toBeInstanceOf(NotFoundException);
      expect(prisma.voiceCall.findFirst.mock.calls[0][0].where).toEqual({ id: 'call-x', companyId: 'co-1', agentId: 'agent-7' });
    });
  });

  // ------------------------------------------------------------------ review

  describe('review', () => {
    it('saves "correct" with the reviewer and the time', async () => {
      prisma.voiceCall.updateMany.mockResolvedValue({ count: 1 });

      const res = await service.review(admin, 'call-1', { result: 'CORRECT' });

      const args = prisma.voiceCall.updateMany.mock.calls[0][0];
      expect(args.where).toEqual({ id: 'call-1', companyId: 'co-1' });
      expect(args.data).toMatchObject({ reviewResult: 'CORRECT', reviewNote: null, reviewedById: 'user-admin' });
      expect(args.data.reviewedAt).toBeInstanceOf(Date);
      expect(res).toEqual({ ok: true, reviewResult: 'CORRECT' });
    });

    it('saves "wrong" with the note, trimmed', async () => {
      prisma.voiceCall.updateMany.mockResolvedValue({ count: 1 });
      await service.review(admin, 'call-1', { result: 'INCORRECT', note: '  gave the wrong renewal date  ' });
      expect(prisma.voiceCall.updateMany.mock.calls[0][0].data.reviewNote).toBe('gave the wrong renewal date');
    });

    it('"wrong" needs a note saying what went wrong', async () => {
      await expect(service.review(admin, 'call-1', { result: 'INCORRECT' })).rejects.toBeInstanceOf(BadRequestException);
      await expect(service.review(admin, 'call-1', { result: 'INCORRECT', note: '   ' })).rejects.toBeInstanceOf(
        BadRequestException,
      );
      expect(prisma.voiceCall.updateMany).not.toHaveBeenCalled();
    });

    it('rejects anything other than CORRECT or INCORRECT', async () => {
      await expect(service.review(admin, 'call-1', { result: 'MAYBE' })).rejects.toBeInstanceOf(BadRequestException);
      await expect(service.review(admin, 'call-1', undefined as any)).rejects.toBeInstanceOf(BadRequestException);
      expect(prisma.voiceCall.updateMany).not.toHaveBeenCalled();
    });

    it('cuts very long notes to 1000 characters', async () => {
      prisma.voiceCall.updateMany.mockResolvedValue({ count: 1 });
      await service.review(admin, 'call-1', { result: 'INCORRECT', note: 'x'.repeat(5000) });
      expect(prisma.voiceCall.updateMany.mock.calls[0][0].data.reviewNote).toHaveLength(1000);
    });

    it('cannot review a call of another company', async () => {
      prisma.voiceCall.updateMany.mockResolvedValue({ count: 0 });
      await expect(service.review(admin, 'call-other', { result: 'CORRECT' })).rejects.toBeInstanceOf(NotFoundException);
    });
  });

  // ------------------------------------------------------------------ stats

  describe('stats', () => {
    it('works out accuracy, verification, reply time and waiting reviews', async () => {
      // total, completed, verified, correct, incorrect
      prisma.voiceCall.count
        .mockResolvedValueOnce(12)
        .mockResolvedValueOnce(10)
        .mockResolvedValueOnce(4)
        .mockResolvedValueOnce(3)
        .mockResolvedValueOnce(1);
      prisma.voiceCall.groupBy.mockResolvedValue([
        { outcome: null, _count: { _all: 7 } },
        { outcome: 'CALLBACK_SCHEDULED', _count: { _all: 3 } },
      ]);
      prisma.voiceCallTurn.aggregate.mockResolvedValue({ _avg: { latencyMs: 1240 }, _count: { _all: 8 } });
      prisma.voiceCallTurn.count.mockResolvedValue(2);

      const s = await service.stats(admin);

      expect(s).toEqual({
        totalCalls: 12,
        completedCalls: 10,
        verifiedPercent: 40,
        reviewedCalls: 4,
        pendingReview: 6,
        correctCalls: 3,
        incorrectCalls: 1,
        accuracyPercent: 75,
        avgReplySeconds: 1.2,
        safetyFlaggedLines: 2,
        outcomes: [
          { outcome: 'NO_OUTCOME', count: 7 },
          { outcome: 'CALLBACK_SCHEDULED', count: 3 },
        ],
      });
    });

    it('with nothing reviewed yet, accuracy is empty (not 0%)', async () => {
      const s = await service.stats(admin);
      expect(s.accuracyPercent).toBeNull();
      expect(s.verifiedPercent).toBeNull();
      expect(s.avgReplySeconds).toBeNull();
      expect(s.pendingReview).toBe(0);
    });

    it('an agent’s figures only count their own calls', async () => {
      await service.stats(agent);
      for (const [args] of prisma.voiceCall.count.mock.calls) {
        expect(args.where).toMatchObject({ companyId: 'co-1', agentId: 'agent-7' });
      }
      expect(prisma.voiceCallTurn.aggregate.mock.calls[0][0].where.voiceCall).toEqual({
        companyId: 'co-1',
        agentId: 'agent-7',
      });
    });
  });

  it('review results are only CORRECT or INCORRECT', () => {
    expect(Object.values(VoiceCallReviewResult).sort()).toEqual(['CORRECT', 'INCORRECT']);
  });
});
