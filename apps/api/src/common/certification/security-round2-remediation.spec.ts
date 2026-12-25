import {
  BadRequestException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import {
  DocumentVerificationStatus,
  LifeCaseStatus,
  LifeDocumentType,
  LifePlanCategory,
  LifePolicyForm,
  QuotationStatus,
  RoleType,
} from '@prisma/client';
import { ProposalService } from '../../modules/proposal/services/proposal.service';
import { LifeQuotationCaseService } from '../../modules/life-insurance/services/life-quotation-case.service';
import { getRequiredLifeDocumentTypes } from '../../modules/life-insurance/services/life-quotation-document.service';
import { BackOfficeQueueService } from '../../modules/policies/services/queries/back-office-queue.service';

describe('Security Assessment Round 2 Remediation (F-10 to F-14)', () => {
  describe('F-10: Life quotation approval vs selection separation of duties', () => {
    function makeLifeService(prisma: any) {
      return new LifeQuotationCaseService(
        prisma,
        {} as any,
        {} as any,
        {} as any,
        {} as any,
        {} as any,
      );
    }

    it('blocks AGENT from selecting a PENDING_APPROVAL quotation or approving it', async () => {
      const lifeCase = {
        id: 'case-1',
        companyId: 'co-1',
        agentId: 'ag-prof-1',
        createdById: 'agent-1',
        status: LifeCaseStatus.QUOTED,
      };
      const pendingQuote = {
        id: 'q-pending',
        lifeCaseId: 'case-1',
        companyId: 'co-1',
        status: QuotationStatus.PENDING_APPROVAL,
      };
      const prisma: any = {
        lifeQuotationCase: { findFirst: jest.fn().mockResolvedValue(lifeCase) },
        quotation: {
          findFirst: jest.fn().mockResolvedValue(pendingQuote),
          update: jest.fn(),
        },
        $transaction: jest.fn(),
      };
      const service = makeLifeService(prisma);
      const agent: any = {
        id: 'agent-1',
        companyId: 'co-1',
        role: RoleType.AGENT,
        agentId: 'ag-prof-1',
      };

      await expect(service.selectQuote('case-1', 'q-pending', agent)).rejects.toThrow(
        ForbiddenException,
      );
      await expect(service.approveQuote('case-1', 'q-pending', agent)).rejects.toThrow(
        ForbiddenException,
      );
      expect(prisma.$transaction).not.toHaveBeenCalled();
    });

    it('allows BACK_OFFICE to approve a PENDING_APPROVAL quotation, and then AGENT may select the APPROVED quote', async () => {
      const lifeCase = {
        id: 'case-1',
        companyId: 'co-1',
        agentId: 'ag-prof-1',
        createdById: 'agent-1',
        status: LifeCaseStatus.QUOTED,
        selectedQuoteId: null,
      };
      const quoteRow: any = {
        id: 'q-1',
        lifeCaseId: 'case-1',
        companyId: 'co-1',
        status: QuotationStatus.PENDING_APPROVAL,
      };
      const txMock = {
        quotation: {
          updateMany: jest.fn().mockResolvedValue({ count: 0 }),
          update: jest.fn(async ({ data }: any) => {
            Object.assign(quoteRow, data);
            return quoteRow;
          }),
        },
        lifeQuotationCase: {
          update: jest.fn(async ({ data }: any) => ({
            ...lifeCase,
            ...data,
            contact: null,
            quotations: [],
            documents: [],
          })),
        },
      };
      const prisma: any = {
        lifeQuotationCase: { findFirst: jest.fn().mockResolvedValue(lifeCase) },
        quotation: {
          findFirst: jest.fn(async () => quoteRow),
          update: jest.fn(async ({ data }: any) => {
            Object.assign(quoteRow, data);
            return quoteRow;
          }),
        },
        $transaction: jest.fn(async (cb: any) => cb(txMock)),
      };

      const service = makeLifeService(prisma);
      const backOffice: any = { id: 'bo-1', companyId: 'co-1', role: RoleType.BACK_OFFICE };
      const agent: any = {
        id: 'agent-1',
        companyId: 'co-1',
        role: RoleType.AGENT,
        agentId: 'ag-prof-1',
      };

      const approved = await service.approveQuote('case-1', 'q-1', backOffice);
      expect(approved.status).toBe(QuotationStatus.APPROVED);

      const selected = await service.selectQuote('case-1', 'q-1', agent);
      expect(selected.selectedQuoteId).toBe('q-1');
      expect(quoteRow.status).toBe(QuotationStatus.ACCEPTED);
    });
  });

  describe('F-12: Direct Life case status modification blocked in updateCase()', () => {
    it('throws BadRequestException when status is supplied to updateCase()', async () => {
      const prisma: any = {
        lifeQuotationCase: {
          findFirst: jest.fn().mockResolvedValue({
            id: 'case-1',
            companyId: 'co-1',
            createdById: 'agent-1',
            agentId: 'ag-1',
            status: LifeCaseStatus.QUOTED,
          }),
          update: jest.fn(),
        },
      };
      const service = new LifeQuotationCaseService(
        prisma,
        {} as any,
        {} as any,
        {} as any,
        {} as any,
        {} as any,
      );

      await expect(
        service.updateCase(
          'case-1',
          { status: LifeCaseStatus.CANCELLED } as any,
          { id: 'agent-1', companyId: 'co-1', role: RoleType.AGENT, agentId: 'ag-1' } as any,
        ),
      ).rejects.toThrow(BadRequestException);
      expect(prisma.lifeQuotationCase.update).not.toHaveBeenCalled();
    });
  });

  describe('F-11 & F-14: Proposal ownership and document attachment checks', () => {
    const proposalInCoA = {
      id: 'prop-1',
      proposalNumber: 'PRP-001',
      submittedById: 'agent-owner',
      status: 'DRAFT',
      quotation: { companyId: 'co-a' },
      documents: [],
    };

    it('F-14: blocks same-company cross-agent attachDocument and submitProposal', async () => {
      const prisma: any = {
        proposal: { findFirst: jest.fn().mockResolvedValue(proposalInCoA) },
        document: { findUnique: jest.fn() },
        proposalDocument: { findUnique: jest.fn(), update: jest.fn() },
      };
      const service = new ProposalService(prisma, {} as any, {} as any);
      const otherAgent: any = { id: 'agent-other', companyId: 'co-a', role: RoleType.AGENT };

      await expect(
        service.attachDocument('prop-1', 'item-1', 'doc-1', 'agent-other', otherAgent),
      ).rejects.toThrow(ForbiddenException);
      await expect(
        service.submitProposal('prop-1', 'agent-other', undefined, otherAgent),
      ).rejects.toThrow(ForbiddenException);
      expect(prisma.document.findUnique).not.toHaveBeenCalled();
    });

    it('F-11: rejects cross-tenant document attachment, deleted document, and sets verified=false on valid attach', async () => {
      const prisma: any = {
        proposal: { findFirst: jest.fn().mockResolvedValue(proposalInCoA) },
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
              id: 'doc-deleted',
              uploadedById: 'agent-owner',
              status: 'DELETED',
              deletedAt: new Date(),
              uploadedBy: { companyId: 'co-a', branch: null },
            })
            .mockResolvedValueOnce({
              id: 'doc-valid',
              uploadedById: 'agent-owner',
              status: 'ACTIVE',
              deletedAt: null,
              uploadedBy: { companyId: 'co-a', branch: null },
            }),
        },
        proposalDocument: {
          findUnique: jest.fn().mockResolvedValue({ id: 'item-1', proposalId: 'prop-1' }),
          update: jest.fn(async ({ data }: any) => ({ id: 'item-1', ...data })),
        },
      };
      const service = new ProposalService(prisma, {} as any, {} as any);
      const owner: any = { id: 'agent-owner', companyId: 'co-a', role: RoleType.AGENT };

      // Cross-tenant document rejected
      await expect(
        service.attachDocument('prop-1', 'item-1', 'doc-co-b', 'agent-owner', owner),
      ).rejects.toThrow(ForbiddenException);

      // Deleted document rejected
      await expect(
        service.attachDocument('prop-1', 'item-1', 'doc-deleted', 'agent-owner', owner),
      ).rejects.toThrow(NotFoundException);

      // Valid attachment MUST leave verified: false
      const attached = await service.attachDocument(
        'prop-1',
        'item-1',
        'doc-valid',
        'agent-owner',
        owner,
      );
      expect(attached.documentId).toBe('doc-valid');
      expect(attached.verified).toBe(false);
    });
  });

  describe('F-13: Authoritative Life document checklist enforced at issuance gate', () => {
    it('computes mandatory life docs via shared evaluator', () => {
      const reqs = getRequiredLifeDocumentTypes({
        planCategory: LifePlanCategory.TERM_INSURANCE,
        policyForm: LifePolicyForm.NEW_POLICY,
        annualIncome: 2000000,
        isLifeAssuredDifferent: false,
        isNomineeMinor: true,
        smokerStatus: 'SMOKER',
        hasPreExistingIllness: false,
      });

      expect(reqs).toEqual(
        expect.arrayContaining([
          LifeDocumentType.PROPOSER_PAN,
          LifeDocumentType.PROPOSER_AADHAAR,
          LifeDocumentType.GUARDIAN_APPOINTEE_KYC,
          LifeDocumentType.INCOME_PROOF_ITR,
          LifeDocumentType.MEDICAL_REPORT,
        ]),
      );
    });

    it('blocks issuance gate when mandatory life documents are missing or unverified', async () => {
      const prisma: any = {
        document: {
          findMany: jest.fn().mockResolvedValue([]),
        },
        quotation: {
          count: jest.fn().mockResolvedValue(1),
          findMany: jest.fn().mockResolvedValue([
            {
              id: 'q-life-1',
              quotationCode: 'QL-001',
              companyId: 'co-1',
              productType: 'LIFE',
              lifeCaseId: 'lc-1',
              status: QuotationStatus.ACCEPTED,
              totalPremium: 15000,
              basePremium: 15000,
              gstAmount: 0,
              contact: {
                id: 'c-1',
                firstName: 'Asha',
                lastName: 'Rao',
                phone: '9876543210',
                email: 'a@example.com',
                address: '10 MG Road',
                city: 'Bengaluru',
                state: 'Karnataka',
                pincode: '560001',
              },
              lifeCase: {
                id: 'lc-1',
                planCategory: LifePlanCategory.TERM_INSURANCE,
                policyForm: LifePolicyForm.NEW_POLICY,
                annualIncome: 2000000,
                isNomineeMinor: false,
                isLifeAssuredDifferent: false,
                smokerStatus: 'NON_SMOKER',
                hasPreExistingIllness: false,
                customerSnapshot: {
                  firstName: 'Asha',
                  lastName: 'Rao',
                  phone: '9876543210',
                  panNumber: 'ABCDE1234F',
                },
                documents: [
                  {
                    documentType: LifeDocumentType.PROPOSER_PAN,
                    verificationStatus: DocumentVerificationStatus.VERIFIED,
                  },
                  // PROPOSER_AADHAAR and INCOME_PROOF_ITR missing!
                ],
              },
              lifeDocuments: [],
              documents: [],
              motorDocuments: [],
              healthDocuments: [],
              payments: [],
            },
          ]),
        },
      };
      const service = new BackOfficeQueueService(prisma);
      const result = await service.getBackOfficeQueue({
        userId: 'bo-1',
        companyId: 'co-1',
        role: RoleType.BACK_OFFICE,
      } as any);

      const item = result.data?.[0] || (result as any).items?.[0];
      expect(item).toBeDefined();
      expect(item.gates.documents.passed).toBe(false);
      expect(item.gates.documents.detail).toContain('PROPOSER_AADHAAR');
      expect(item.gates.documents.detail).toContain('INCOME_PROOF_ITR');
    });
  });
});
