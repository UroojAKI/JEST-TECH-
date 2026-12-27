import { NotificationPriority, NotificationType, RoleType } from '@prisma/client';
import { IncomingCallService } from './incoming-call.service';

describe('IncomingCallService (Global Active Calls & Missed Call Notifications)', () => {
  let service: IncomingCallService;
  let prisma: any;
  let config: any;
  let recordings: any;

  beforeEach(() => {
    prisma = {
      callLog: {
        findMany: jest.fn().mockResolvedValue([]),
        findUnique: jest.fn().mockResolvedValue(null),
        create: jest.fn(),
        update: jest.fn(),
      },
      contact: {
        findFirst: jest.fn().mockResolvedValue(null),
        findUnique: jest.fn().mockResolvedValue(null),
      },
      customer: {
        findFirst: jest.fn().mockResolvedValue(null),
      },
      lead: {
        findFirst: jest.fn().mockResolvedValue(null),
        findUnique: jest.fn().mockResolvedValue(null),
      },
      user: {
        findFirst: jest.fn().mockResolvedValue(null),
        findMany: jest.fn().mockResolvedValue([]),
      },
      notification: {
        findFirst: jest.fn().mockResolvedValue(null),
        create: jest.fn().mockResolvedValue({ id: 'notif-1' }),
        update: jest.fn().mockResolvedValue({ id: 'notif-1' }),
      },
    };
    config = {
      get: jest.fn((key: string) =>
        key === 'EXOTEL_COMPANY_ID' ? 'comp-1' : undefined,
      ),
    };
    recordings = {
      expiryFor: jest.fn(),
      archiveInBackground: jest.fn(),
    };
    service = new IncomingCallService(prisma, config, recordings);
  });

  it('returns both active incoming ringing and outgoing connecting calls for BACK_OFFICE (including unassigned inbound)', async () => {
    const now = new Date();
    prisma.callLog.findMany.mockResolvedValueOnce([
      {
        id: 'call-in-1',
        createdAt: now,
        startedAt: now,
        callType: 'INBOUND',
        callStatus: 'ringing',
        fromNumber: '+919876543210',
        toNumber: null,
        ivrOption: '1',
        contactId: 'cont-1',
        lead: null,
      },
      {
        id: 'call-out-1',
        createdAt: now,
        startedAt: now,
        callType: 'OUTBOUND',
        callStatus: 'in-progress',
        fromNumber: '09000000011',
        toNumber: '9123456789',
        ivrOption: null,
        contactId: null,
        lead: {
          id: 'lead-9',
          leadCode: 'LD-009',
          title: 'Motor Renewal',
          contact: { firstName: 'Ramesh', lastName: 'Kulkarni' },
        },
      },
    ]);
    prisma.contact.findUnique.mockResolvedValueOnce({
      firstName: 'Kuber',
      lastName: 'Dash',
    });

    const active = await service.activeCallsForUser({
      id: 'bo-user-1',
      companyId: 'comp-1',
      role: RoleType.BACK_OFFICE,
      roles: [RoleType.BACK_OFFICE],
    });

    expect(active).toHaveLength(2);
    expect(active[0]).toMatchObject({
      id: 'call-in-1',
      callType: 'INBOUND',
      phoneNumber: '+919876543210',
      counterpartyName: 'Kuber Dash',
      ivrOption: '1',
    });
    expect(active[1]).toMatchObject({
      id: 'call-out-1',
      callType: 'OUTBOUND',
      phoneNumber: '9123456789',
      counterpartyName: 'Ramesh Kulkarni',
    });
    expect(prisma.callLog.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          endedAt: null,
          OR: expect.arrayContaining([
            expect.objectContaining({
              callType: 'INBOUND',
              OR: expect.arrayContaining([
                { userId: 'bo-user-1' },
                expect.objectContaining({ userId: null }),
              ]),
            }),
            expect.objectContaining({
              callType: 'OUTBOUND',
              userId: 'bo-user-1',
              callOutcome: 'INITIATED',
            }),
          ]),
        }),
      }),
    );
  });

  it('notifies active BACK_OFFICE & ADMIN on unassigned missed call and increments grouped unread count per caller', async () => {
    prisma.customer.findFirst.mockResolvedValue({
      firstName: 'Sneha',
      lastName: 'Patil',
    });
    prisma.user.findMany.mockResolvedValue([
      { id: 'bo-1' },
      { id: 'admin-1' },
    ]);

    // First missed call from 9876543210
    prisma.notification.findFirst.mockResolvedValue(null);
    await service.notifyMissedCall({
      callLogId: 'call-missed-1',
      providerCallSid: 'SID-1',
      callerNumber: '+91 9876543210',
    });

    expect(prisma.notification.create).toHaveBeenCalledTimes(2);
    expect(prisma.notification.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        userId: 'bo-1',
        title: 'Missed call from Sneha Patil',
        type: NotificationType.SYSTEM,
        priority: NotificationPriority.MEDIUM,
        entityType: 'MISSED_CALL',
        entityId: '9876543210',
        actionUrl: '/calls?type=MISSED&phone=9876543210',
        color: 'rose',
      }),
    });

    // Duplicate callSid is ignored
    await service.notifyMissedCall({
      callLogId: 'call-missed-1',
      providerCallSid: 'SID-1',
      callerNumber: '+91 9876543210',
    });
    expect(prisma.notification.create).toHaveBeenCalledTimes(2);

    // Second missed call from same caller increments unread notification count
    prisma.notification.findFirst.mockResolvedValue({
      id: 'notif-existing',
      title: 'Missed call from Sneha Patil',
    });
    await service.notifyMissedCall({
      callLogId: 'call-missed-2',
      providerCallSid: 'SID-2',
      callerNumber: '9876543210',
    });

    expect(prisma.notification.update).toHaveBeenCalledWith({
      where: { id: 'notif-existing' },
      data: expect.objectContaining({
        title: '2 missed calls from Sneha Patil',
        priority: NotificationPriority.HIGH,
      }),
    });
  });

  it('triggers missed call notification on handle("missed") even when no lead exists', async () => {
    prisma.callLog.findUnique.mockResolvedValueOnce(null);
    prisma.callLog.create.mockResolvedValueOnce({
      id: 'call-missed-anon',
      leadId: null,
    });
    prisma.user.findMany.mockResolvedValueOnce([{ id: 'bo-1' }]);

    await service.handle('missed', {
      CallSid: 'EXO-MISSED-ANON-1',
      CallFrom: '09988776655',
    });

    expect(prisma.notification.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        userId: 'bo-1',
        title: 'Missed call from 09988776655',
        entityType: 'MISSED_CALL',
        entityId: '9988776655',
      }),
    });
  });
});
