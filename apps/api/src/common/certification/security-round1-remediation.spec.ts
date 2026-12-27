import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  InternalServerErrorException,
  NotFoundException,
  PayloadTooLargeException,
  UnauthorizedException,
} from '@nestjs/common';
import * as crypto from 'crypto';
import { ClaimStatus, RoleType, UserStatus } from '@prisma/client';
import { isSensitivePiiKey } from '../../database/middleware/pii-encryption.middleware';
import {
  ALLOWED_PERMISSION_CODES,
  isPlatformOnlyPermission,
} from '../../modules/auth/constants/permission-catalog';
import { JwtStrategy } from '../../modules/auth/strategies/jwt.strategy';
import { UsersService } from '../../modules/users/services/users.service';
import { WebhookGatewayController } from '../../modules/platform/integrations/webhooks/controllers/webhook-gateway/webhook-gateway.controller';
import { ClaimsController } from '../../modules/claims/controllers/claims.controller';
import { LeadsController } from '../../modules/leads/controllers/leads.controller';
import { validateFileSignature } from '../../modules/documents/storage/file-signature.util';
import { DocumentsController } from '../../modules/documents/controllers/documents.controller';
import { AuthService } from '../../modules/auth/services/auth.service';

describe('Security Assessment Round 1 Remediation (F-02 to F-09)', () => {
  describe('F-02: Centralized PII key classification', () => {
    it('matches canonical and alias PAN/Aadhaar keys without matching hash/boolean fields', () => {
      expect(isSensitivePiiKey('panNumber')).toBe(true);
      expect(isSensitivePiiKey('pan')).toBe(true);
      expect(isSensitivePiiKey('proposerPan')).toBe(true);
      expect(isSensitivePiiKey('proposer_pan_number')).toBe(true);
      expect(isSensitivePiiKey('insuredPan')).toBe(true);
      expect(isSensitivePiiKey('nominee_pan')).toBe(true);
      expect(isSensitivePiiKey('aadhaarNumber')).toBe(true);
      expect(isSensitivePiiKey('aadharNumber')).toBe(true);
      expect(isSensitivePiiKey('proposerAadhaar')).toBe(true);
      expect(isSensitivePiiKey('insured_aadhar_no')).toBe(true);

      // Must NOT match hash/status/verification columns
      expect(isSensitivePiiKey('panNumberHash')).toBe(false);
      expect(isSensitivePiiKey('panVerified')).toBe(false);
      expect(isSensitivePiiKey('companyName')).toBe(false);
    });
  });

  describe('F-03: Refresh-token concurrent rotation race', () => {
    it('allows only one of two concurrent refresh requests with the same token to succeed', async () => {
      const token = 'refresh-token-123';
      const tokenHash = crypto.createHash('sha256').update(token).digest('hex');
      const tokenRow = {
        id: 'rt-1',
        userId: 'user-1',
        tokenHash,
        revokedAt: null as Date | null,
        expiresAt: new Date(Date.now() + 86400000),
      };

      const prisma: any = {
        $transaction: jest.fn(async (cb: any) => {
          const tx = {
            refreshToken: {
              updateMany: jest.fn(async ({ where, data }: any) => {
                if (tokenRow.revokedAt !== null && where.revokedAt === null) {
                  return { count: 0 };
                }
                tokenRow.revokedAt = data.revokedAt;
                return { count: 1 };
              }),
              create: jest.fn().mockResolvedValue({}),
            },
          };
          return cb(tx);
        }),
      };

      const usersService: any = {
        findByEmailForAuth: jest.fn().mockResolvedValue({
          id: 'user-1',
          email: 'a@example.com',
          status: 'ACTIVE',
          companyId: 'co-1',
          role: { type: RoleType.AGENT, code: 'AGENT', permissions: [] },
        }),
        findUserRefreshTokens: jest.fn().mockResolvedValue([{ ...tokenRow }]),
      };
      const tokenService: any = {
        verifyRefreshToken: jest.fn().mockResolvedValue({ email: 'a@example.com' }),
        generateAccessToken: jest.fn().mockResolvedValue('new-access'),
        generateRefreshToken: jest.fn().mockResolvedValue('new-refresh'),
      };
      const config: any = { get: jest.fn().mockReturnValue('30d') };

      const authService = new AuthService(
        usersService,
        tokenService,
        config,
        prisma,
      );

      const results = await Promise.allSettled([
        authService.refresh(token),
        authService.refresh(token),
      ]);

      const fulfilled = results.filter((r) => r.status === 'fulfilled');
      const rejected = results.filter((r) => r.status === 'rejected');
      expect(fulfilled).toHaveLength(1);
      expect(rejected).toHaveLength(1);
      expect((rejected[0] as PromiseRejectedResult).reason).toBeInstanceOf(
        UnauthorizedException,
      );
    });
  });

  describe('F-04: Tenant-admin platform privilege escalation prevention', () => {
    it('classifies wildcard and platform-admin permission codes as platform-only', () => {
      expect(isPlatformOnlyPermission('*')).toBe(true);
      expect(isPlatformOnlyPermission('PLATFORM_SUPER_ADMIN')).toBe(true);
      expect(isPlatformOnlyPermission('platform:super-admin')).toBe(true);
      expect(isPlatformOnlyPermission('system:platform-admin')).toBe(true);
      expect(isPlatformOnlyPermission('policy:read')).toBe(false);
      expect(ALLOWED_PERMISSION_CODES.has('policy:read')).toBe(true);
    });

    it('blocks tenant admin from granting wildcard/platform-only or unknown/contradictory permissions and audits valid changes', async () => {
      const targetUser = {
        id: 'agent-1',
        companyId: 'co-1',
        role: { id: 'r-1', code: 'AGENT', type: RoleType.AGENT, permissions: [] },
      };
      let savedPref: any = null;
      const prisma: any = {
        workspacePreference: {
          findUnique: jest.fn(async () => savedPref),
          create: jest.fn(async ({ data }: any) => {
            savedPref = { id: 'pref-1', ...data };
            return savedPref;
          }),
          update: jest.fn(async ({ data }: any) => {
            savedPref = { ...savedPref, ...data };
            return savedPref;
          }),
        },
        user: { update: jest.fn().mockResolvedValue({}) },
        auditLog: { create: jest.fn().mockResolvedValue({}) },
      };
      const userRepo: any = { findById: jest.fn().mockResolvedValue(targetUser) };
      const usersService = new UsersService(
        userRepo,
        prisma,
        {} as any,
      );

      const tenantAdmin = {
        id: 'admin-1',
        userId: 'admin-1',
        companyId: 'co-1',
        role: RoleType.ADMIN,
        isPlatformAdmin: false,
      };

      // Platform-only grant must throw ForbiddenException
      await expect(
        usersService.updateUserPermissions(
          'agent-1',
          { granted: ['PLATFORM_SUPER_ADMIN'] },
          tenantAdmin,
        ),
      ).rejects.toThrow(ForbiddenException);

      // Wildcard grant must throw ForbiddenException
      await expect(
        usersService.updateUserPermissions('agent-1', { granted: ['*'] }, tenantAdmin),
      ).rejects.toThrow(ForbiddenException);

      // Unknown permission must throw BadRequestException
      await expect(
        usersService.updateUserPermissions(
          'agent-1',
          { granted: ['fake:nonexistent'] },
          tenantAdmin,
        ),
      ).rejects.toThrow(BadRequestException);

      // Contradictory grant + revoke must throw BadRequestException
      await expect(
        usersService.updateUserPermissions(
          'agent-1',
          { granted: ['policy:read'], revoked: ['policy:read'] },
          tenantAdmin,
        ),
      ).rejects.toThrow(BadRequestException);

      // Invalid scope must throw BadRequestException
      await expect(
        usersService.updateUserPermissions(
          'agent-1',
          { granted: ['policy:read'], scopes: { 'policy:read': 'GALAXY' } },
          tenantAdmin,
        ),
      ).rejects.toThrow(BadRequestException);

      // Valid tenant-level override succeeds and writes audit trail
      const res = await usersService.updateUserPermissions(
        'agent-1',
        { granted: ['policy:read'], scopes: { 'policy:read': 'OWN' } },
        tenantAdmin,
      );
      expect(res.effectivePermissions).toContain('policy:read');
      expect(prisma.auditLog.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            entity: 'UserPermissionOverrides',
            entityId: 'agent-1',
            module: 'SECURITY',
          }),
        }),
      );
    });

    it('JwtStrategy strips platform-only/wildcard overrides and never derives isPlatformAdmin from permissionOverrides', async () => {
      const prisma: any = {
        user: {
          findUnique: jest.fn().mockResolvedValue({
            id: 'agent-1',
            email: 'agent@co1.test',
            firstName: 'A',
            lastName: 'B',
            status: UserStatus.ACTIVE,
            authVersion: 2,
            companyId: 'co-1',
            role: {
              type: RoleType.AGENT,
              code: 'AGENT',
              permissions: [{ permission: { code: 'lead:read' } }],
            },
            workspacePreference: {
              favoriteWidgets: {
                permissionOverrides: {
                  granted: ['*', 'PLATFORM_SUPER_ADMIN', 'platform:super-admin', 'policy:read'],
                  revoked: [],
                },
              },
            },
            agentProfile: null,
            branch: null,
          }),
        },
      };
      const strategy = new JwtStrategy(
        { jwtSecret: 'test-secret-value-at-least-32-chars-long' } as any,
        prisma,
      );

      const actor = await strategy.validate({
        sub: 'agent-1',
        email: 'agent@co1.test',
        role: 'AGENT',
        authVersion: 2,
      });

      expect(actor.isPlatformAdmin).toBe(false);
      expect(actor.permissions).toContain('lead:read');
      expect(actor.permissions).toContain('policy:read');
      expect(actor.permissions).not.toContain('*');
      expect(actor.permissions).not.toContain('PLATFORM_SUPER_ADMIN');
      expect(actor.permissions).not.toContain('platform:super-admin');
    });
  });

  describe('F-05: Atomic claim-first webhook idempotency', () => {
    const secret = 'whsec_test_123';
    const prevSecret = process.env.RAZORPAY_WEBHOOK_SECRET;

    beforeAll(() => {
      process.env.RAZORPAY_WEBHOOK_SECRET = secret;
    });

    afterAll(() => {
      if (prevSecret === undefined) delete process.env.RAZORPAY_WEBHOOK_SECRET;
      else process.env.RAZORPAY_WEBHOOK_SECRET = prevSecret;
    });

    function sign(body: string): string {
      return crypto.createHmac('sha256', secret).update(body).digest('hex');
    }

    it('dispatches business event exactly once under concurrent duplicate Razorpay delivery', async () => {
      const stored = new Map<string, any>();
      const eventEmitter: any = {
        emitAsync: jest.fn(async () => {
          await new Promise((r) => setTimeout(r, 20));
          return [{ reconciled: true }];
        }),
      };
      const prisma: any = {
        webhookAuditLog: {
          create: jest.fn(async ({ data }: any) => {
            if (stored.has(data.providerEventId)) {
              const err: any = new Error('Unique constraint failed');
              err.code = 'P2002';
              throw err;
            }
            const row = { ...data };
            stored.set(data.providerEventId, row);
            return row;
          }),
          findUnique: jest.fn(async ({ where }: any) => stored.get(where.providerEventId) || null),
          update: jest.fn(async ({ where, data }: any) => {
            const row = stored.get(where.providerEventId);
            if (row) Object.assign(row, data);
            return row;
          }),
          updateMany: jest.fn(async () => ({ count: 0 })),
        },
        auditLog: { create: jest.fn().mockResolvedValue({}) },
      };

      const controller = new WebhookGatewayController(eventEmitter, prisma);
      const payload = { id: 'evt_concurrent_1', event: 'payment.captured' };
      const raw = JSON.stringify(payload);
      const headers = {
        'x-razorpay-event-id': 'evt_concurrent_1',
        'x-razorpay-signature': sign(raw),
      };

      const [r1, r2] = await Promise.all([
        controller.handleWebhook('razorpay', payload, headers, { rawBody: Buffer.from(raw) }),
        controller.handleWebhook('razorpay', payload, headers, { rawBody: Buffer.from(raw) }),
      ]);

      expect(eventEmitter.emitAsync).toHaveBeenCalledTimes(1);
      expect([r1.status, r2.status].sort()).toEqual(['ignored', 'success']);
      expect(stored.get('evt_concurrent_1').status).toBe('PROCESSED');
    });

    it('marks webhook FAILED on handler error and rejects conflicting payload hash with 409', async () => {
      const stored = new Map<string, any>();
      const eventEmitter: any = {
        emitAsync: jest.fn().mockResolvedValue([{ reconciled: false, error: 'DB timeout' }]),
      };
      const prisma: any = {
        webhookAuditLog: {
          create: jest.fn(async ({ data }: any) => {
            if (stored.has(data.providerEventId)) {
              const err: any = new Error('Unique constraint');
              err.code = 'P2002';
              throw err;
            }
            stored.set(data.providerEventId, { ...data });
            return data;
          }),
          findUnique: jest.fn(async ({ where }: any) => stored.get(where.providerEventId) || null),
          update: jest.fn(async ({ where, data }: any) => {
            Object.assign(stored.get(where.providerEventId), data);
          }),
          updateMany: jest.fn().mockResolvedValue({ count: 0 }),
        },
        auditLog: { create: jest.fn().mockResolvedValue({}) },
      };

      const controller = new WebhookGatewayController(eventEmitter, prisma);
      const payload = { id: 'evt_fail_1', event: 'payment.captured' };
      const raw = JSON.stringify(payload);

      await expect(
        controller.handleWebhook(
          'razorpay',
          payload,
          { 'x-razorpay-event-id': 'evt_fail_1', 'x-razorpay-signature': sign(raw) },
          { rawBody: Buffer.from(raw) },
        ),
      ).rejects.toThrow(InternalServerErrorException);
      expect(stored.get('evt_fail_1').status).toBe('FAILED');

      const tampered = { id: 'evt_fail_1', event: 'payment.captured', amount: 999999 };
      const tamperedRaw = JSON.stringify(tampered);
      await expect(
        controller.handleWebhook(
          'razorpay',
          tampered,
          { 'x-razorpay-event-id': 'evt_fail_1', 'x-razorpay-signature': sign(tamperedRaw) },
          { rawBody: Buffer.from(tamperedRaw) },
        ),
      ).rejects.toThrow(ConflictException);
    });
  });

  describe('F-06: Settled / payment-pending / rejected claim immutability', () => {
    it.each([
      ClaimStatus.CLOSED,
      ClaimStatus.SETTLED,
      ClaimStatus.PAYMENT_PENDING,
      ClaimStatus.REJECTED,
    ])('rejects generic PATCH update for %s claims', async (status) => {
      const claimRepo: any = {
        findById: jest.fn().mockResolvedValue({ id: 'cl-1', companyId: 'co-1', status }),
        updateIfNotInStatuses: jest.fn(),
        update: jest.fn(),
      };
      const authz: any = { authorize: jest.fn() };
      const controller = new ClaimsController(
        {} as any,
        {} as any,
        {} as any,
        {} as any,
        {} as any,
        {} as any,
        {} as any,
        {} as any,
        claimRepo,
        authz,
      );

      await expect(
        controller.update(
          'cl-1',
          { approvedAmount: 99999 },
          { id: 'bo-1', companyId: 'co-1', role: RoleType.BACK_OFFICE } as any,
        ),
      ).rejects.toThrow(BadRequestException);
      expect(claimRepo.updateIfNotInStatuses).not.toHaveBeenCalled();
    });

    it('returns ConflictException when claim transitions concurrently before conditional update', async () => {
      const claimRepo: any = {
        findById: jest.fn().mockResolvedValue({
          id: 'cl-2',
          companyId: 'co-1',
          status: ClaimStatus.APPROVED,
        }),
        updateIfNotInStatuses: jest.fn().mockResolvedValue(null),
      };
      const controller = new ClaimsController(
        {} as any,
        {} as any,
        {} as any,
        {} as any,
        {} as any,
        {} as any,
        {} as any,
        {} as any,
        claimRepo,
        { authorize: jest.fn() } as any,
      );

      await expect(
        controller.update(
          'cl-2',
          { approvedAmount: 5000 },
          { id: 'bo-1', companyId: 'co-1', role: RoleType.BACK_OFFICE } as any,
        ),
      ).rejects.toThrow(ConflictException);
    });
  });

  describe('F-07: Cross-tenant scoping on GET /leads/:id/allowed-transitions', () => {
    it('routes lookup through scoped leadsService.findById instead of unscoped prisma.lead.findUnique', async () => {
      const leadsService: any = {
        findById: jest.fn().mockRejectedValue(new NotFoundException('Lead not found')),
      };
      const prisma: any = { lead: { findUnique: jest.fn() } };
      const lifecycle: any = { getAllowedTransitions: jest.fn() };
      const controller = new LeadsController(
        leadsService,
        {} as any,
        prisma,
        {} as any,
        {} as any,
        lifecycle,
      );
      const user: any = { id: 'agent-a', companyId: 'co-a', role: RoleType.AGENT };

      await expect(controller.getAllowedTransitions('lead-in-co-b', user)).rejects.toThrow(
        NotFoundException,
      );
      expect(leadsService.findById).toHaveBeenCalledWith('lead-in-co-b', user);
      expect(prisma.lead.findUnique).not.toHaveBeenCalled();
    });
  });

  describe('F-08 & F-09: Magic-byte validation and bounded download headers', () => {
    it('accepts matching PDF/PNG magic bytes and rejects spoofed MIME types', () => {
      expect(() =>
        validateFileSignature(Buffer.from('%PDF-1.7 body'), 'application/pdf'),
      ).not.toThrow();
      expect(() =>
        validateFileSignature(
          Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00]),
          'image/png',
        ),
      ).not.toThrow();
      expect(() =>
        validateFileSignature(Buffer.from('MZ executable'), 'application/pdf'),
      ).toThrow(BadRequestException);
      expect(() =>
        validateFileSignature(Buffer.from('<script>alert(1)</script>'), 'image/jpeg'),
      ).toThrow(BadRequestException);
    });

    it('rejects oversized downloads with PayloadTooLargeException and sets nosniff headers otherwise', async () => {
      const docService: any = {
        downloadDocument: jest
          .fn()
          .mockResolvedValueOnce({
            fileBuffer: Buffer.alloc(26 * 1024 * 1024),
            originalFileName: 'huge.pdf',
            mimeType: 'application/pdf',
          })
          .mockResolvedValueOnce({
            fileBuffer: Buffer.from('%PDF-1.7 ok'),
            originalFileName: 'ok.pdf',
            mimeType: 'application/pdf',
          }),
      };
      const controller = new DocumentsController(docService, {} as any);
      const res: any = {
        setHeader: jest.fn(),
        status: jest.fn().mockReturnThis(),
        send: jest.fn(),
      };

      await expect(
        controller.downloadDocument('doc-huge', { id: 'u1' } as any, '127.0.0.1', res),
      ).rejects.toThrow(PayloadTooLargeException);

      await controller.downloadDocument('doc-ok', { id: 'u1' } as any, '127.0.0.1', res);
      expect(res.setHeader).toHaveBeenCalledWith('X-Content-Type-Options', 'nosniff');
      expect(res.setHeader).toHaveBeenCalledWith('Cache-Control', 'private, no-store');
      expect(res.send).toHaveBeenCalled();
    });
  });
});
