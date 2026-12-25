import { GetPolicyService } from './get-policy.service';
import { PolicyMapper } from '../../mappers/policy.mapper';

describe('GetPolicyService', () => {
  let service: GetPolicyService;
  let policyRepository: { findPaginated: jest.Mock; findDetail: jest.Mock };
  let authzService: { authorize: jest.Mock };
  let scopeResolver: { resolveScopeFilter: jest.Mock };

  beforeEach(() => {
    policyRepository = {
      findPaginated: jest.fn().mockResolvedValue({
        data: [],
        meta: { page: 1, limit: 20, total: 0 },
      }),
      findDetail: jest.fn(),
    };
    authzService = { authorize: jest.fn() };
    scopeResolver = {
      resolveScopeFilter: jest.fn().mockReturnValue({ companyId: 'org-1', deletedAt: null }),
    };

    service = new GetPolicyService(
      policyRepository as any,
      authzService as any,
      scopeResolver as any,
    );
  });

  it('forwards single-term search filters to policyRepository.findPaginated', async () => {
    await service.executeAll({ page: 1, limit: 20, search: 'N5124386' }, { userId: 'u-1' } as any);

    expect(policyRepository.findPaginated).toHaveBeenCalledWith(
      { page: 1, limit: 20, search: 'N5124386' },
      expect.objectContaining({
        companyId: 'org-1',
        deletedAt: null,
        AND: [
          expect.objectContaining({
            OR: expect.arrayContaining([
              { policyNumber: { contains: 'N5124386', mode: 'insensitive' } },
              { vehicle: { registrationNumber: { contains: 'N5124386', mode: 'insensitive' } } },
            ]),
          }),
        ],
      }),
    );
  });

  it('adds multi-word name token matching for queries like "PRATIK MIRJE"', async () => {
    await service.executeAll(
      { page: 1, limit: 20, search: 'PRATIK MIRJE' },
      { userId: 'u-1' } as any,
    );

    const [, whereArg] = policyRepository.findPaginated.mock.calls[0];
    const orList = whereArg.AND[0].OR;
    expect(orList).toEqual(
      expect.arrayContaining([
        {
          AND: [
            {
              OR: [
                { contact: { firstName: { contains: 'PRATIK', mode: 'insensitive' } } },
                { contact: { lastName: { contains: 'PRATIK', mode: 'insensitive' } } },
              ],
            },
            {
              OR: [
                { contact: { firstName: { contains: 'MIRJE', mode: 'insensitive' } } },
                { contact: { lastName: { contains: 'MIRJE', mode: 'insensitive' } } },
              ],
            },
          ],
        },
      ]),
    );
  });

  it('does not attach search AND clause when search is empty', async () => {
    await service.executeAll({ page: 1, limit: 20, search: '   ' }, { userId: 'u-1' } as any);

    expect(policyRepository.findPaginated).toHaveBeenCalledWith(
      { page: 1, limit: 20, search: '   ' },
      { companyId: 'org-1', deletedAt: null },
    );
  });

  it('prefers live Customer name over stale motorMetadata proposerDetails snapshot while preserving shared-contact proposer fallback', () => {
    const mapped = PolicyMapper.toResponse({
      id: 'pol-kuber',
      policyNumber: 'KUBER-POL',
      status: 'ACTIVE',
      premiumAmount: 10000,
      customer: {
        id: 'cust-1',
        firstName: 'Kuber',
        lastName: 'Dash',
        mobile: '9876543210',
        email: 'kuber@example.com',
      },
      contact: {
        id: 'cont-1',
        firstName: 'Test',
        lastName: 'bike',
        phone: '9000000000',
      },
      motorMetadata: {
        proposerDetails: {
          customerName: 'Test bike',
          mobileNumber: '9000000000',
        },
      },
    } as any);

    expect(mapped.customerName).toBe('Kuber Dash');
    expect(mapped.contactName).toBe('Kuber Dash');
    expect(mapped.contactPhone).toBe('9876543210');

    const sharedContactPolicy = PolicyMapper.toResponse({
      id: 'pol-family',
      policyNumber: 'FAM-POL',
      status: 'ACTIVE',
      premiumAmount: 8000,
      customer: null,
      contact: {
        id: 'cont-shared',
        firstName: 'Primary',
        lastName: 'Holder',
      },
      motorMetadata: {
        proposerDetails: {
          customerName: 'Family Member',
        },
      },
    } as any);

    expect(sharedContactPolicy.contactName).toBe('Family Member');
    expect(sharedContactPolicy.customerName).toBe('Family Member');
  });
});
