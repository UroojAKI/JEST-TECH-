import { RenewalSchedulerCron } from './renewal-scheduler.cron';
import { RenewalJobStatus } from '@prisma/client';

describe('RenewalSchedulerCron (R-07, R-08, R-09)', () => {
  it('uses per-product RenewalConfiguration, maintains one canonical RenewalTask, and dispatches strictly from due RenewalJob rows', async () => {
    const now = new Date('2026-12-01T02:00:00.000Z');
    const expiry = new Date('2026-12-16T02:00:00.000Z'); // 15 days out

    const prisma: any = {
      policy: {
        updateMany: jest.fn().mockResolvedValue({ count: 0 }),
        findMany: jest.fn().mockResolvedValue([
          {
            id: 'pol-1',
            policyNumber: 'POL-1',
            policyType: 'PACKAGE_COMPREHENSIVE',
            vehicleCategory: 'PRIVATE_CAR',
            expiryDate: expiry,
            contactId: 'c-1',
            createdById: 'u-1',
          },
        ]),
      },
      renewalConfiguration: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: 'cfg-motor',
            policyType: 'MOTOR',
            vehicleCategory: null,
            reminderOffsets: [30, 15, 7],
            lookAheadDays: 60,
            escalationDays: 3,
          },
        ]),
      },
      renewalTask: {
        upsert: jest.fn().mockResolvedValue({ id: 'task-1' }),
      },
      renewalJob: {
        upsert: jest.fn().mockResolvedValue({ id: 'rj-30' }),
        findMany: jest.fn().mockResolvedValue([
          {
            id: 'rj-30',
            policyId: 'pol-1',
            renewalCycle: 2026,
            offsetDays: 30,
            scheduledFor: new Date('2026-11-16T02:00:00.000Z'),
            policy: {
              id: 'pol-1',
              policyNumber: 'POL-1',
              expiryDate: expiry,
              contactId: 'c-1',
              createdById: 'u-1',
              policyType: 'PACKAGE_COMPREHENSIVE',
            },
          },
        ]),
        update: jest.fn().mockResolvedValue({ id: 'rj-30' }),
      },
    };

    const queue: any = {
      add: jest.fn().mockResolvedValue({ id: 'bull-1' }),
    };

    const cron = new RenewalSchedulerCron(prisma, queue);
    const dispatched = await cron.processCompanyRenewals('comp-1', now);

    // R-07: Only ONE canonical RenewalTask (offsetDays: 30) created/updated
    expect(prisma.renewalTask.upsert).toHaveBeenCalledTimes(1);
    expect(prisma.renewalTask.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          policyId_offsetDays: {
            policyId: 'pol-1',
            offsetDays: 30,
          },
        },
        create: expect.objectContaining({ dueDate: expiry }),
      }),
    );

    // R-08: Durable RenewalJobs created for configured MOTOR offsets [30, 15, 7]
    expect(prisma.renewalJob.upsert).toHaveBeenCalledTimes(3);

    // R-09: Dispatched strictly from due durable RenewalJob with renewalJobId + renewalCycle
    expect(dispatched).toBe(1);
    expect(queue.add).toHaveBeenCalledTimes(1);
    expect(queue.add).toHaveBeenCalledWith(
      'send-renewal-reminder',
      expect.objectContaining({
        renewalJobId: 'rj-30',
        renewalCycle: 2026,
        policyId: 'pol-1',
        offsetDays: 30,
      }),
      expect.objectContaining({
        jobId: 'renewal-pol-1-2026-30',
        attempts: 3,
        backoff: { type: 'exponential', delay: 5000 },
        removeOnComplete: false,
        removeOnFail: false,
      }),
    );
    expect(prisma.renewalJob.update).toHaveBeenCalledWith({
      where: { id: 'rj-30' },
      data: expect.objectContaining({
        status: RenewalJobStatus.PROCESSING,
        attempts: { increment: 1 },
        providerJobId: 'renewal-pol-1-2026-30',
      }),
    });
  });

  it('R-40: reports partial scheduler failure with completed, failed, and error details', async () => {
    const prisma: any = {
      company: {
        findMany: jest.fn().mockResolvedValue([
          { id: 'co-ok', name: 'Healthy Co' },
          { id: 'co-bad', name: 'Failing Co' },
        ]),
      },
    };
    const queue: any = { add: jest.fn() };
    const cron = new RenewalSchedulerCron(prisma, queue);
    const spy = jest
      .spyOn(cron, 'processCompanyRenewals')
      .mockResolvedValueOnce(4)
      .mockRejectedValueOnce(new Error('DB connection lost'));

    const res = await cron.runManually();

    expect(res.success).toBe(false);
    expect(res.totalCompanies).toBe(2);
    expect(res.completedCompanies).toBe(1);
    expect(res.failedCompanies).toBe(1);
    expect(res.skippedCompanies).toBe(0);
    expect(res.totalQueued).toBe(4);
    expect(res.errors).toEqual([
      {
        companyId: 'co-bad',
        companyName: 'Failing Co',
        error: 'DB connection lost',
      },
    ]);
    spy.mockRestore();
  });
});
