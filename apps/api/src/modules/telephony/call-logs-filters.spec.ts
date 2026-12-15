import { BadRequestException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { CallHistoryService } from './call-history.service';
import { ClickToCallService } from './click-to-call.service';

const admin: any = { id: 'admin-1', userId: 'admin-1', companyId: 'co-1', role: 'ADMIN', roles: ['ADMIN'] };
const agent: any = { id: 'agent-1', userId: 'agent-1', companyId: 'co-1', role: 'AGENT', roles: ['AGENT'] };

describe('Call button on a team member (ClickToCallService.callUser)', () => {
  let prisma: any;
  let exotel: any;
  let service: ClickToCallService;

  beforeEach(() => {
    prisma = {
      user: {
        findFirst: jest.fn(),
        findUnique: jest.fn().mockResolvedValue({ phone: '7845677386' }), // the caller's own phone
      },
      callLog: {
        create: jest.fn().mockResolvedValue({ id: 'log-1' }),
        update: jest.fn().mockResolvedValue({ id: 'log-1', providerCallSid: 'sid-1', callStatus: 'in-progress' }),
      },
    };
    exotel = { connectCall: jest.fn().mockResolvedValue({ callSid: 'sid-1', status: 'in-progress' }) };
    const webhooks: any = { statusCallbackUrl: () => undefined };
    service = new ClickToCallService(prisma, exotel, webhooks, {} as any);
  });

  it("rings the admin's phone, then the team member's", async () => {
    prisma.user.findFirst.mockResolvedValue({ phone: '7356696324' });
    await service.callUser('user-2', admin);
    expect(prisma.user.findFirst.mock.calls[0][0].where).toEqual({ id: 'user-2', companyId: 'co-1', deletedAt: null });
    expect(exotel.connectCall).toHaveBeenCalledWith(
      expect.objectContaining({ agentNumber: '7845677386', customerNumber: '7356696324' }),
    );
  });

  it('agents cannot call team members', async () => {
    await expect(service.callUser('user-2', agent)).rejects.toBeInstanceOf(ForbiddenException);
    expect(exotel.connectCall).not.toHaveBeenCalled();
  });

  it('cannot call yourself, someone of another company, or someone without a phone', async () => {
    await expect(service.callUser('admin-1', admin)).rejects.toBeInstanceOf(BadRequestException);
    prisma.user.findFirst.mockResolvedValueOnce(null);
    await expect(service.callUser('user-x', admin)).rejects.toBeInstanceOf(NotFoundException);
    prisma.user.findFirst.mockResolvedValueOnce({ phone: null });
    await expect(service.callUser('user-3', admin)).rejects.toThrow('no phone number');
    expect(exotel.connectCall).not.toHaveBeenCalled();
  });
});

describe('Call Logs filters (CallHistoryService.listCalls)', () => {
  let prisma: any;
  let service: CallHistoryService;

  beforeEach(() => {
    prisma = {
      callLog: { count: jest.fn().mockResolvedValue(0), findMany: jest.fn().mockResolvedValue([]) },
      contact: { findMany: jest.fn().mockResolvedValue([]) },
      user: { findMany: jest.fn().mockResolvedValue([]) },
    };
    const config: any = { get: () => 'co-1' };
    service = new CallHistoryService(prisma, {} as any, {} as any, config);
  });

  const listWhere = () => prisma.callLog.findMany.mock.calls[0][0].where.AND;

  it('date range: whole days in Indian time, also applied to the tab counts', async () => {
    await service.listCalls(admin, { from: '2026-12-01', to: '2026-12-15' });
    expect(listWhere()).toContainEqual({
      createdAt: { gte: new Date('2026-11-30T18:30:00.000Z'), lte: new Date('2026-12-15T18:29:59.999Z') },
    });
    // every tab count uses the same date range
    for (const [args] of prisma.callLog.count.mock.calls) {
      expect(args.where.AND).toContainEqual(expect.objectContaining({ createdAt: expect.any(Object) }));
    }
  });

  it('ignores dates that are not real dates', async () => {
    await service.listCalls(admin, { from: 'yesterday', to: '2026-13-45' });
    expect(listWhere().some((w: any) => 'createdAt' in w)).toBe(false);
  });

  it('agent filter (only a real id), known and unknown callers, and missed calls', async () => {
    await service.listCalls(admin, {
      agentId: '11111111-1111-4111-8111-111111111111',
      caller: 'unknown',
      type: 'MISSED',
    });
    expect(listWhere()).toEqual(
      expect.arrayContaining([
        { userId: '11111111-1111-4111-8111-111111111111' },
        { contactId: null, leadId: null },
        { callType: 'INBOUND', callOutcome: 'NO_ANSWER' },
      ]),
    );

    prisma.callLog.findMany.mockClear();
    await service.listCalls(admin, { agentId: 'not-an-id', caller: 'known' });
    expect(listWhere()).toContainEqual({ OR: [{ contactId: { not: null } }, { leadId: { not: null } }] });
    expect(listWhere().some((w: any) => 'userId' in w)).toBe(false);
  });

  it('the Agent filter list: admin gets the team with phone numbers, an agent only themselves', async () => {
    await service.listCallAgents(admin);
    expect(prisma.user.findMany.mock.calls[0][0].where).toEqual({
      companyId: 'co-1',
      deletedAt: null,
      phone: { not: null },
    });
    await service.listCallAgents(agent);
    expect(prisma.user.findMany.mock.calls[1][0].where).toEqual({ id: 'agent-1', companyId: 'co-1' });
  });
});
