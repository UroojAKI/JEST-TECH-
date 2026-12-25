import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { EndorsementStatus, RoleType } from '@prisma/client';
import { ReportsController } from '../../modules/platform/reporting/controllers/reports.controller';
import { ReportCommandsService } from '../../modules/platform/reporting/commands/report-commands.service';
import { ReportsRepository } from '../../modules/platform/reporting/repositories/reports.repository';
import { CreateScheduleCommand } from '../../modules/platform/reporting/commands/report.commands';
import { ExportService, sanitizeCsvCell } from '../../modules/platform/reporting/services/export.service';
import { EndorsementService } from '../../modules/endorsements/services/endorsement.service';

describe('Consolidated Audit Remediation (RPT-01 to RPT-04, END-02)', () => {
  describe('RPT-01: Tenant admins cannot modify or delete shared system reports', () => {
    it('blocks tenant ADMIN update/delete on isSystem=true or companyId=null report in controller and repository', async () => {
      const systemReport = {
        id: 'rep-sys-1',
        isSystem: true,
        companyId: null,
        deletedAt: null,
      };
      const prisma: any = {
        report: {
          findFirst: jest.fn().mockResolvedValue(systemReport),
          findUnique: jest.fn().mockResolvedValue(systemReport),
          update: jest.fn(),
        },
        $transaction: jest.fn(async (cb: any) => cb(prisma)),
      };
      const controller = new ReportsController(
        {} as any,
        {} as any,
        {} as any,
        {} as any,
        prisma,
      );
      const tenantAdmin: any = {
        id: 'admin-a',
        companyId: 'co-a',
        role: RoleType.ADMIN,
        isPlatformAdmin: false,
      };

      await expect(
        controller.updateReport('rep-sys-1', { name: 'Hacked' } as any, tenantAdmin),
      ).rejects.toThrow(ForbiddenException);
      await expect(
        controller.deleteReport('rep-sys-1', tenantAdmin),
      ).rejects.toThrow(ForbiddenException);

      const repo = new ReportsRepository(prisma);
      await expect(
        repo.update('rep-sys-1', { name: 'Hacked' }, 'co-a'),
      ).rejects.toThrow(ForbiddenException);
      expect(prisma.report.update).not.toHaveBeenCalled();
    });
  });

  describe('RPT-02: Report schedule creation validates report ownership', () => {
    it('blocks scheduling another tenant report and allows approved shared system report', async () => {
      const repo: any = {
        findById: jest
          .fn()
          .mockResolvedValueOnce({ id: 'rep-b', companyId: 'co-b', isSystem: false })
          .mockResolvedValueOnce({ id: 'rep-sys', companyId: null, isSystem: true }),
        createSchedule: jest.fn(async (data: any) => ({ id: 'sch-1', ...data })),
      };
      const service = new ReportCommandsService(
        repo,
        {} as any,
        {} as any,
        {} as any,
      );

      await expect(
        service.handleCreateSchedule(
          new CreateScheduleCommand(
            'rep-b',
            { cronExpression: '0 0 * * *', frequency: 'DAILY' } as any,
            'co-a',
          ),
        ),
      ).rejects.toThrow(ForbiddenException);
      expect(repo.createSchedule).not.toHaveBeenCalled();

      const allowed = await service.handleCreateSchedule(
        new CreateScheduleCommand(
          'rep-sys',
          { cronExpression: '0 0 * * *', frequency: 'DAILY' } as any,
          'co-a',
        ),
      );
      expect(allowed.companyId).toBe('co-a');
    });
  });

  describe('RPT-03: Schedule update/delete fail closed for null companyId', () => {
    it('blocks tenant ADMIN from updating or deleting null-companyId schedule in controller and repo', async () => {
      const sharedSchedule = { id: 'sch-null', companyId: null };
      const prisma: any = {
        reportSchedule: {
          findUnique: jest.fn().mockResolvedValue(sharedSchedule),
          updateMany: jest.fn().mockResolvedValue({ count: 0 }),
          delete: jest.fn(),
        },
      };
      const controller = new ReportsController(
        {} as any,
        {} as any,
        {} as any,
        {} as any,
        prisma,
      );
      const tenantAdmin: any = {
        id: 'admin-a',
        companyId: 'co-a',
        role: RoleType.ADMIN,
        isPlatformAdmin: false,
      };

      await expect(
        controller.updateSchedule('sch-null', { active: false } as any, tenantAdmin),
      ).rejects.toThrow(ForbiddenException);
      await expect(
        controller.deleteSchedule('sch-null', tenantAdmin),
      ).rejects.toThrow(ForbiddenException);

      const repo = new ReportsRepository(prisma);
      await expect(
        repo.updateSchedule('sch-null', { active: false }, 'co-a'),
      ).rejects.toThrow(ForbiddenException);
      await expect(
        repo.deleteSchedule('sch-null', 'co-a'),
      ).rejects.toThrow(ForbiddenException);
      expect(prisma.reportSchedule.delete).not.toHaveBeenCalled();
    });
  });

  describe('RPT-04: CSV formula injection neutralization', () => {
    it('neutralizes formula prefixes including leading whitespace and tabs in both export and stream modes', async () => {
      expect(sanitizeCsvCell('=SUM(A1:A2)')).toBe(`"'=SUM(A1:A2)"`);
      expect(sanitizeCsvCell('+cmd|"/C calc"!A0')).toBe(`"'+cmd|""/C calc""!A0"`);
      expect(sanitizeCsvCell('-2+3')).toBe(`"'-2+3"`);
      expect(sanitizeCsvCell('@HYPERLINK("x")')).toBe(`"'@HYPERLINK(""x"")"`);
      expect(sanitizeCsvCell('\t=1+1')).toBe(`"'\t=1+1"`);
      expect(sanitizeCsvCell('   =1+1')).toBe(`"'   =1+1"`);
      expect(sanitizeCsvCell('Normal Value')).toBe('"Normal Value"');

      const exporter = new ExportService();
      const result = await exporter.export(
        [{ name: '=1+1', note: '  @RISK' }],
        [
          { field: 'name', label: 'Name' },
          { field: 'note', label: '+Header' },
        ],
        'Test Report',
        'csv',
      );
      const csvText = result.buffer.toString('utf-8');
      expect(csvText).toContain(`"'+Header"`);
      expect(csvText).toContain(`"'=1+1"`);
      expect(csvText).toContain(`"'  @RISK"`);

      async function* rowGen() {
        yield { name: '-FORMULA' };
      }
      const stream = exporter.streamCsv(rowGen(), [{ field: 'name', label: 'Name' }]);
      let streamed = '';
      for await (const chunk of stream) {
        streamed += String(chunk);
      }
      expect(streamed).toContain(`"'-FORMULA"`);
    });
  });

  describe('END-02: Endorsement rejection state restriction', () => {
    it.each([EndorsementStatus.APPROVED, EndorsementStatus.REJECTED])(
      'rejects rejecting an endorsement already in %s status',
      async (status) => {
        const prisma: any = {
          endorsement: {
            findUnique: jest.fn().mockResolvedValue({
              id: 'end-1',
              policyId: 'pol-1',
              requestedById: 'requester-1',
              status,
              policy: { companyId: 'co-a' },
            }),
          },
          $transaction: jest.fn(),
        };
        const service = new EndorsementService(prisma, {} as any);

        await expect(
          service.rejectEndorsement('end-1', 'reason', 'reviewer-2', {
            id: 'reviewer-2',
            companyId: 'co-a',
            role: RoleType.BACK_OFFICE,
          }),
        ).rejects.toThrow(BadRequestException);
        expect(prisma.$transaction).not.toHaveBeenCalled();
      },
    );
  });
});
