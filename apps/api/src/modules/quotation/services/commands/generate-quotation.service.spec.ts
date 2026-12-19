import { GenerateQuotationService } from './generate-quotation.service';
import { QuotationMapper } from '../../mappers/quotation.mapper';

describe('GenerateQuotationService Agent attribution', () => {
  it('stores the canonical Agent and resolved external-code reference on the quotation', async () => {
    const quotation = {
      id: 'quotation-1',
      quotationCode: 'QTN-000001',
      insurerName: 'Insurer A',
      productType: 'HEALTH',
      sumInsured: { toString: () => '100000' },
      basePremium: { toString: () => '2000' },
      gstAmount: { toString: () => '360' },
      totalPremium: { toString: () => '2360' },
      discountAmount: { toString: () => '0' },
      ncbPercentage: 0,
    };
    const repository = {
      generateQuotationCode: jest.fn().mockResolvedValue('QTN-000001'),
      create: jest.fn().mockResolvedValue(quotation),
      createVersion: jest.fn().mockResolvedValue({}),
      addHistoryEntry: jest.fn().mockResolvedValue({}),
      addDocument: jest.fn().mockResolvedValue({}),
      findDetail: jest.fn().mockResolvedValue(quotation),
    };
    const resolver = {
      resolveExternalCodeForAssignment: jest.fn().mockResolvedValue({
        agentId: 'agent-1',
        externalCodeId: 'external-code-1',
      }),
      validateAgentOwnership: jest.fn().mockResolvedValue({ id: 'agent-1' }),
    };
    const prisma = {
      user: { findUnique: jest.fn().mockResolvedValue({ companyId: 'company-1' }) },
      contact: {
        findUnique: jest.fn().mockResolvedValue({ id: 'contact-1', companyId: 'company-1' }),
      },
    };
    const mapper = jest.spyOn(QuotationMapper, 'toResponse').mockReturnValue({ id: 'quotation-1' } as any);
    const service = new GenerateQuotationService(
      repository as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      { generateDocumentPdf: jest.fn().mockResolvedValue({ fileKey: 'quote.pdf', fileName: 'quote.pdf', fileSize: 10 }) } as any,
      {} as any,
      {} as any,
      prisma as any,
      resolver as any,
    );

    await service.execute(
      {
        title: 'Health quote',
        contactId: 'contact-1',
        insurerName: 'Insurer A',
        productType: 'HEALTH',
        sumInsured: 100000,
        policyTenure: 1,
        expiryDate: '2027-01-01T00:00:00.000Z',
        externalAgentCode: 'IGSK001',
        agentCodeSystem: 'CLIENT_A',
      } as any,
      'creator-user-1',
      {
        id: 'ops-user-1',
        userId: 'ops-user-1',
        companyId: 'company-1',
        organizationId: 'company-1',
        role: 'BACK_OFFICE',
      } as any,
    );

    expect(repository.create).toHaveBeenCalledWith(
      expect.objectContaining({
        agent: { connect: { id: 'agent-1' } },
        agentExternalCode: { connect: { id: 'external-code-1' } },
      }),
    );
    expect(resolver.resolveExternalCodeForAssignment).toHaveBeenCalledWith(
      'IGSK001',
      'CLIENT_A',
      expect.objectContaining({ userId: 'ops-user-1', companyId: 'company-1' }),
    );
    mapper.mockRestore();
  });

  it('R-31: uploads generated PDF buffer to storage BEFORE creating QuotationDocument row and fails closed on upload error', async () => {
    const callOrder: string[] = [];
    const quotation = {
      id: 'quotation-2',
      quotationCode: 'QTN-000002',
      insurerName: 'Insurer B',
      productType: 'HEALTH',
      sumInsured: { toString: () => '200000' },
      basePremium: { toString: () => '4000' },
      gstAmount: { toString: () => '720' },
      totalPremium: { toString: () => '4720' },
      discountAmount: { toString: () => '0' },
      ncbPercentage: 0,
    };
    const repository = {
      generateQuotationCode: jest.fn().mockResolvedValue('QTN-000002'),
      create: jest.fn().mockResolvedValue(quotation),
      createVersion: jest.fn().mockResolvedValue({}),
      addHistoryEntry: jest.fn().mockResolvedValue({}),
      addDocument: jest.fn().mockImplementation(async () => {
        callOrder.push('addDocument');
        return {};
      }),
      findDetail: jest.fn().mockResolvedValue(quotation),
    };
    const storage = {
      getProviderName: jest.fn().mockReturnValue('DUAL'),
      uploadFile: jest.fn(),
      uploadWithFailover: jest.fn().mockImplementation(async () => {
        callOrder.push('uploadWithFailover');
        return { key: 'uploaded/QTN-000002.pdf', provider: 'MINIO', replicationStatus: 'SYNCED' };
      }),
      downloadFile: jest.fn(),
      deleteFile: jest.fn(),
    };
    const prisma = {
      user: { findUnique: jest.fn().mockResolvedValue({ companyId: 'company-1' }) },
      contact: {
        findUnique: jest.fn().mockResolvedValue({ id: 'contact-1', companyId: 'company-1' }),
      },
    };
    const pdfBuffer = Buffer.from('%PDF-1.7 test quotation');
    const mapper = jest.spyOn(QuotationMapper, 'toResponse').mockReturnValue({ id: 'quotation-2' } as any);

    const service = new GenerateQuotationService(
      repository as any,
      {} as any,
      {} as any,
      {} as any,
      {} as any,
      {
        generateDocumentPdf: jest.fn().mockResolvedValue({
          fileKey: 'documents/QTN-000002/quote.pdf',
          fileName: 'quote.pdf',
          fileSize: pdfBuffer.length,
          buffer: pdfBuffer,
        }),
      } as any,
      {} as any,
      {} as any,
      prisma as any,
      {} as any,
      storage as any,
    );

    await service.execute(
      {
        title: 'Health quote 2',
        contactId: 'contact-1',
        insurerName: 'Insurer B',
        productType: 'HEALTH',
        sumInsured: 200000,
        policyTenure: 1,
        expiryDate: '2027-01-01T00:00:00.000Z',
      } as any,
      'creator-user-1',
    );

    expect(callOrder).toEqual(['uploadWithFailover', 'addDocument']);
    expect(storage.uploadWithFailover).toHaveBeenCalledWith(
      pdfBuffer,
      'documents/QTN-000002/quote.pdf',
      'application/pdf',
    );
    expect(repository.addDocument).toHaveBeenCalledWith(
      'quotation-2',
      'QUOTE_PDF',
      'uploaded/QTN-000002.pdf',
      'quote.pdf',
      pdfBuffer.length,
    );

    // Fail closed when upload throws: must NOT create dangling DB record
    repository.addDocument.mockClear();
    storage.uploadWithFailover.mockRejectedValueOnce(new Error('Storage unavailable'));
    await expect(
      service.execute(
        {
          title: 'Health quote 3',
          contactId: 'contact-1',
          insurerName: 'Insurer B',
          productType: 'HEALTH',
          sumInsured: 200000,
          policyTenure: 1,
          expiryDate: '2027-01-01T00:00:00.000Z',
        } as any,
        'creator-user-1',
      ),
    ).rejects.toThrow('Storage unavailable');
    expect(repository.addDocument).not.toHaveBeenCalled();

    mapper.mockRestore();
  });
});
