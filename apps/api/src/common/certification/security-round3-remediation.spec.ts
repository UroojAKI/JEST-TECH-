import { ForbiddenException, NotFoundException } from '@nestjs/common';
import { RoleType } from '@prisma/client';
import { ContactsService } from '../../modules/contacts/services/contacts.service';
import { EndorsementService } from '../../modules/endorsements/services/endorsement.service';
import { PortalController } from '../../modules/platform/portal/controllers/portal.controller';

describe('Security Deeper Pass Remediation (Contacts, Endorsements, Portal)', () => {
  describe('ContactsService.findById() authorization-before-mutation', () => {
    it('rejects unauthorized cross-tenant customerId without creating a Contact or updating the Customer', async () => {
      const contactRepo: any = {
        findById: jest.fn().mockResolvedValue(null),
        generateContactCode: jest.fn(),
      };
      const prisma: any = {
        customer: {
          findUnique: jest.fn().mockResolvedValue({
            id: 'cust-co-b',
            companyId: 'co-b',
            contactId: null,
            contact: null,
            firstName: 'Secret',
            lastName: 'Customer',
          }),
          update: jest.fn(),
        },
        contact: {
          create: jest.fn(),
        },
      };
      const service = new ContactsService(
        contactRepo,
        prisma,
        {} as any,
        {} as any,
      );

      await expect(
        service.findById('cust-co-b', {
          userId: 'agent-a',
          companyId: 'co-a',
          role: RoleType.AGENT,
        } as any),
      ).rejects.toThrow(NotFoundException);

      expect(contactRepo.generateContactCode).not.toHaveBeenCalled();
      expect(prisma.contact.create).not.toHaveBeenCalled();
      expect(prisma.customer.update).not.toHaveBeenCalled();
    });
  });

  describe('EndorsementService.attachDocument() tenant & agent ownership', () => {
    it('blocks attaching a cross-tenant or other-agent document to an endorsement', async () => {
      const prisma: any = {
        endorsement: {
          findUnique: jest.fn().mockResolvedValue({
            id: 'end-1',
            policy: { companyId: 'co-a' },
          }),
        },
        document: {
          findUnique: jest
            .fn()
            .mockResolvedValueOnce({
              id: 'doc-co-b',
              uploadedById: 'user-b',
              status: 'ACTIVE',
              deletedAt: null,
              uploadedBy: { companyId: 'co-b', branch: null },
            })
            .mockResolvedValueOnce({
              id: 'doc-other-agent',
              uploadedById: 'agent-other',
              status: 'ACTIVE',
              deletedAt: null,
              uploadedBy: { companyId: 'co-a', branch: null },
            }),
        },
        endorsementDocument: {
          create: jest.fn(),
        },
      };
      const service = new EndorsementService(prisma, {} as any);
      const agentA: any = { id: 'agent-a', companyId: 'co-a', role: RoleType.AGENT };

      await expect(
        service.attachDocument('end-1', 'doc-co-b', agentA),
      ).rejects.toThrow(ForbiddenException);
      await expect(
        service.attachDocument('end-1', 'doc-other-agent', agentA),
      ).rejects.toThrow(ForbiddenException);
      expect(prisma.endorsementDocument.create).not.toHaveBeenCalled();
    });
  });

  describe('PortalController authoritative commissions (no hardcoded 10% PAID)', () => {
    it('returns real Commission records with honest status and null commissionRate', async () => {
      const prisma: any = {
        agent: { findFirst: jest.fn().mockResolvedValue({ id: 'ag-1', agentCode: 'A1' }) },
        commission: {
          findMany: jest.fn().mockResolvedValue([
            {
              id: 'comm-1',
              policyId: 'pol-1',
              amount: 1250,
              status: 'ACCRUED',
              roleTier: 'AGENT',
              createdAt: new Date('2026-12-01T00:00:00.000Z'),
            },
            {
              id: 'comm-2',
              policyId: 'pol-2',
              amount: 3400,
              status: 'PAID',
              roleTier: 'AGENT',
              createdAt: new Date('2026-12-10T00:00:00.000Z'),
            },
          ]),
        },
        policy: {
          findMany: jest.fn().mockResolvedValue([
            {
              id: 'pol-1',
              policyNumber: 'POL-001',
              premiumAmount: 20000,
              contact: { firstName: 'Rohan', lastName: 'Kulkarni' },
            },
            {
              id: 'pol-2',
              policyNumber: 'POL-002',
              premiumAmount: 30000,
              contact: { firstName: 'Meera', lastName: 'Joshi' },
            },
          ]),
        },
      };
      const controller = new PortalController(prisma);
      const user: any = {
        id: 'agent-user-1',
        companyId: 'co-1',
        role: RoleType.AGENT,
        agentId: 'ag-1',
      };

      const rows = await controller.getAgentCommissions(user);
      expect(rows).toHaveLength(2);
      expect(rows[0]).toMatchObject({
        id: 'comm-1',
        commissionRate: null,
        amount: 1250,
        earnedAmount: 0,
        payoutStatus: 'ACCRUED',
      });
      expect(rows[1]).toMatchObject({
        id: 'comm-2',
        commissionRate: null,
        amount: 3400,
        earnedAmount: 3400,
        payoutStatus: 'PAID',
      });
    });
  });
});
