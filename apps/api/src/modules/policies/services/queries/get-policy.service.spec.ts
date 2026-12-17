import { GetPolicyService } from './get-policy.service';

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
});
