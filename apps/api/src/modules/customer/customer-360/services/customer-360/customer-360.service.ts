import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  Inject,
} from '@nestjs/common';
import { ClaimStatus, PolicyStatus, RoleType } from '@prisma/client';
import { PrismaService } from '../../../../../database/prisma.service';
import { CACHE_PROVIDER_TOKEN } from '../../../../platform/cache/cache.provider';
import { RedisCacheService } from '../../../../platform/cache/redis-cache.service';
import { ActorContext } from '../../../../../common/interfaces/actor-context.interface';
import { ResourceAuthorizationService } from '../../../../../common/services/resource-authorization.service';
import { EncryptionUtil } from '../../../../../common/utils/encryption.util';

@Injectable()
export class Customer360Service {
  constructor(
    private readonly prisma: PrismaService,
    @Inject(CACHE_PROVIDER_TOKEN) private readonly cache: RedisCacheService,
    private readonly authzService: ResourceAuthorizationService,
  ) {}

  async getCustomer360(contactId: string, actor?: ActorContext) {
    const result = await this.buildCustomer360Profile(contactId, actor);
    return result;
  }

  async clearCustomer360Cache(contactId: string, companyId?: string) {
    const tenantKey = companyId ? `:${companyId}` : '';
    await this.cache.clear(`customer360${tenantKey}:${contactId}`);
  }

  async addCustomerNote(
    contactId: string,
    content: string,
    actor: ActorContext,
  ) {
    const text = typeof content === 'string' ? content.trim() : '';
    if (!text || text.length > 5000) {
      throw new BadRequestException('Note must contain 1 to 5000 characters');
    }

    const companyId = actor.companyId || actor.organizationId;
    if (!companyId) {
      throw new ForbiddenException('Customer organization context is required');
    }
    const contact = await this.prisma.contact.findFirst({
      where: { id: contactId, companyId, deletedAt: null },
    });
    if (!contact) throw new NotFoundException('Customer not found');

    this.authzService.authorize(actor, 'CUSTOMER_360', 'UPDATE', contact);

    return this.prisma.communicationLog.create({
      data: {
        contactId,
        channel: 'INTERNAL_NOTE',
        direction: 'INTERNAL',
        status: 'LOGGED',
        entityType: 'CUSTOMER_NOTE',
        entityId: contactId,
        messageBody: text,
        messagePreview: text.slice(0, 280),
      },
    });
  }

  private async buildCustomer360Profile(
    contactId: string,
    actor?: ActorContext,
  ) {
    const companyId = actor?.companyId || actor?.organizationId;

    let contact = await this.prisma.contact.findFirst({
      where: {
        id: contactId,
        ...(companyId ? { companyId } : {}),
        deletedAt: null,
      },
      include: {
        analytics: true,
        familyMembers: true,
        createdBy: true,
        assignedAgent: { include: { user: { select: { firstName: true, lastName: true } } } },
        assignedExternalCode: { select: { externalCode: true } },
        branch: true,
        customer: { select: { id: true, companyId: true } },
      },
    });

    if (!contact && this.prisma.customer?.findFirst) {
      const customerRecord = await this.prisma.customer.findFirst({
        where: {
          id: contactId,
          ...(companyId ? { companyId } : {}),
          deletedAt: null,
        },
      });
      if (customerRecord?.contactId) {
        contact = await this.prisma.contact.findFirst({
          where: {
            id: customerRecord.contactId,
            ...(companyId ? { companyId } : {}),
            deletedAt: null,
          },
          include: {
            analytics: true,
            familyMembers: true,
            createdBy: true,
            assignedAgent: { include: { user: { select: { firstName: true, lastName: true } } } },
            assignedExternalCode: { select: { externalCode: true } },
            branch: true,
            customer: { select: { id: true, companyId: true } },
          },
        });
      }
    }

    if (!contact) {
      throw new NotFoundException('Customer not found');
    }
    if (companyId && contact.companyId && contact.companyId !== companyId) {
      throw new NotFoundException('Customer not found');
    }

    if (actor) {
      this.authzService.authorize(actor, 'CUSTOMER_360', 'READ', contact);
    }

    let agentId: string | undefined;
    if (actor?.role === RoleType.AGENT && actor.userId) {
      const agent = await this.prisma.agent.findUnique({
        where: { userId: actor.userId },
      });
      agentId = agent?.id;
    }

    // 1. Fetch Real Operational Data Concurrently Across All 4 Proposal Modules
    const [policies, quotations, claims, comms, leads, documents, healthCases, lifeCases, loanCases] =
      await Promise.all([
        this.prisma.policy.findMany({
          where: {
            deletedAt: null,
            ...(companyId ? { companyId } : {}),
            AND: [
              {
                OR: [
                  { contactId: contact.id },
                  ...(contact.customer?.id ? [{ customerId: contact.customer.id }] : []),
                  { quotation: { is: { contactId: contact.id } } },
                  { quotation: { is: { lead: { is: { contactId: contact.id } } } } },
                  ...(contact.customer?.id ? [{ quotation: { is: { lead: { is: { customerId: contact.customer.id } } } } }] : []),
                ],
              },
              ...(agentId && actor?.userId
                ? [
                    {
                      OR: [
                        { agentId },
                        { createdById: actor.userId },
                        { contactId: contact.id },
                        ...(contact.customer?.id ? [{ customerId: contact.customer.id }] : []),
                        {
                          quotation: {
                            is: {
                              OR: [
                                { agentId },
                                { createdById: actor.userId },
                                {
                                  lead: {
                                    is: {
                                      OR: [
                                        { agentId },
                                        { assignedToId: actor.userId },
                                        { createdById: actor.userId },
                                      ],
                                    },
                                  },
                                },
                              ],
                            },
                          },
                        },
                      ],
                    },
                  ]
                : []),
            ],
          },
          include: {
            documents: true,
            claims: true,
            payments: true,
            renewals: true,
          },
          orderBy: { createdAt: 'desc' },
          take: 50,
        }),
        this.prisma.quotation.findMany({
          where: {
            deletedAt: null,
            ...(companyId ? { companyId } : {}),
            AND: [
              {
                OR: [
                  { contactId: contact.id },
                  { lead: { is: { contactId: contact.id } } },
                  ...(contact.customer?.id ? [{ lead: { is: { customerId: contact.customer.id } } }] : []),
                ],
              },
              ...(agentId && actor?.userId
                ? [
                    {
                      OR: [
                        { agentId },
                        { createdById: actor.userId },
                        { contactId: contact.id },
                        {
                          lead: {
                            is: {
                              OR: [
                                { agentId },
                                { assignedToId: actor.userId },
                                { createdById: actor.userId },
                              ],
                            },
                          },
                        },
                      ],
                    },
                  ]
                : []),
            ],
          },
          include: {
            case: { select: { id: true, caseCode: true, status: true, selectedQuoteId: true } },
            motorInspection: {
              select: { id: true, inspectionCode: true, status: true, completedAt: true, updatedAt: true },
            },
            motorPaymentRecord: {
              select: { id: true, status: true, amount: true, paymentMethod: true, referenceNumber: true, paidAt: true, updatedAt: true },
            },
            policy: { select: { id: true, policyNumber: true, actualPolicyNumber: true, status: true } },
          },
          orderBy: { createdAt: 'desc' },
          take: 50,
        }),
        this.prisma.claim.findMany({
          where: {
            deletedAt: null,
            ...(companyId ? { companyId } : {}),
            AND: [
              {
                OR: [
                  { contactId: contact.id },
                  ...(contact.customer?.id ? [{ customerId: contact.customer.id }] : []),
                  { policy: { is: { contactId: contact.id } } },
                  ...(contact.customer?.id ? [{ policy: { is: { customerId: contact.customer.id } } }] : []),
                ],
              },
              ...(agentId && actor?.userId
                ? [
                    {
                      OR: [
                        { agentId },
                        { createdById: actor.userId },
                        { contactId: contact.id },
                        {
                          policy: {
                            is: {
                              OR: [
                                { agentId },
                                { createdById: actor.userId },
                                { contactId: contact.id },
                                {
                                  quotation: {
                                    is: {
                                      lead: {
                                        is: {
                                          OR: [
                                            { agentId },
                                            { assignedToId: actor.userId },
                                            { createdById: actor.userId },
                                          ],
                                        },
                                      },
                                    },
                                  },
                                },
                              ],
                            },
                          },
                        },
                      ],
                    },
                  ]
                : []),
            ],
          },
          include: { policy: true },
          orderBy: { createdAt: 'desc' },
          take: 50,
        }),
        this.prisma.communicationLog.findMany({
          where: { contactId: contact.id },
          orderBy: { createdAt: 'desc' },
          take: 50,
        }),
        this.prisma.lead.findMany({
          where: {
            deletedAt: null,
            ...(companyId ? { companyId } : {}),
            AND: [
              {
                OR: [
                  { contactId: contact.id },
                  ...(contact.customer?.id ? [{ customerId: contact.customer.id }] : []),
                ],
              },
              ...(agentId && actor?.userId
                ? [
                    {
                      OR: [
                        { agentId },
                        { assignedToId: actor.userId },
                        { createdById: actor.userId },
                        { contactId: contact.id },
                      ],
                    },
                  ]
                : []),
            ],
          },
          include: { stageHistory: { orderBy: { createdAt: 'desc' } } },
          orderBy: { createdAt: 'desc' },
          take: 20,
        }),
        this.prisma.document.findMany({
          where: {
            deletedAt: null,
            ...(companyId ? { uploadedBy: { is: { companyId } } } : {}),
            OR: [
              { entityId: contact.id },
              ...(contact.customer?.id ? [{ entityId: contact.customer.id }] : []),
            ],
          },
          orderBy: { createdAt: 'desc' },
          take: 50,
        }),
        this.prisma.healthQuotationCase?.findMany
          ? this.prisma.healthQuotationCase.findMany({
              where: {
                contactId: contact.id,
                deletedAt: null,
                ...(companyId ? { companyId } : {}),
              },
              include: {
                selectedQuote: {
                  select: { id: true, quotationCode: true, totalPremium: true, status: true, insurerName: true },
                },
              },
              orderBy: { createdAt: 'desc' },
              take: 50,
            })
          : Promise.resolve([]),
        this.prisma.lifeQuotationCase?.findMany
          ? this.prisma.lifeQuotationCase.findMany({
              where: {
                contactId: contact.id,
                deletedAt: null,
                ...(companyId ? { companyId } : {}),
              },
              include: {
                selectedQuote: {
                  select: { id: true, quotationCode: true, totalPremium: true, status: true, insurerName: true },
                },
              },
              orderBy: { createdAt: 'desc' },
              take: 50,
            })
          : Promise.resolve([]),
        this.prisma.loanApplicationCase?.findMany
          ? this.prisma.loanApplicationCase.findMany({
              where: {
                contactId: contact.id,
                deletedAt: null,
                ...(companyId ? { companyId } : {}),
              },
              include: {
                facilities: {
                  include: {
                    lenderOffers: true,
                  },
                },
              },
              orderBy: { createdAt: 'desc' },
              take: 50,
            })
          : Promise.resolve([]),
      ]);

    // 2. Fetch Authoritative Customer Vehicles
    const rawVehicles = this.prisma.vehicle?.findMany
      ? await this.prisma.vehicle.findMany({
          where: {
            ...(companyId ? { companyId } : {}),
            deletedAt: null,
            OR: [
              { contactId: contact.id },
              ...(contact.customer ? [{ customerId: contact.customer.id }] : []),
            ],
          },
          include: {
            policies: {
              where: { ...(companyId ? { companyId } : {}), deletedAt: null },
              select: {
                id: true,
                policyNumber: true,
                actualPolicyNumber: true,
                quotation: { select: { insurerName: true } },
                status: true,
                expiryDate: true,
                premiumAmount: true,
              },
              orderBy: { expiryDate: 'desc' },
            },
            quotations: {
              where: { ...(companyId ? { companyId } : {}), deletedAt: null },
              select: {
                id: true,
                quotationCode: true,
                status: true,
                totalPremium: true,
                createdAt: true,
              },
              orderBy: { createdAt: 'desc' },
            },
          },
          orderBy: { createdAt: 'desc' },
        })
      : [];
    const realVehicles = (rawVehicles || []) as any[];

    const formattedVehicles = realVehicles.map((v) => {
      const activePolicy =
        v.policies.find((p) => p.status === PolicyStatus.ACTIVE || p.status === PolicyStatus.ISSUED) ||
        v.policies[0];
      return {
        id: v.id,
        vehicleCode: v.vehicleCode,
        category: v.category,
        registrationNumber: v.registrationNumber || 'Unregistered / New',
        makeModel: v.makeModel || '—',
        make: v.makeModel ? v.makeModel.split(' ')[0] : '—',
        model: v.makeModel ? v.makeModel.split(' ').slice(1).join(' ') || v.category : v.category,
        fuelType: v.fuelType || '—',
        manufactureYearMonth: v.manufactureYearMonth || '—',
        dateOfRegistration: v.dateOfRegistration,
        engineNumber: v.engineNumber,
        chassisNumber: v.chassisNumber,
        rtoLocation: v.rtoLocation,
        rto: v.rtoLocation,
        categorySpecificData: v.categorySpecificData,
        status: v.status,
        policyNumber: activePolicy?.actualPolicyNumber || activePolicy?.policyNumber || null,
        policyStatus: activePolicy?.status || null,
        insurerName: (activePolicy as any)?.quotation?.insurerName || null,
        expiryDate: activePolicy?.expiryDate || null,
        quotationsCount: v.quotations.length,
        policiesCount: v.policies.length,
        quotations: v.quotations,
        policies: v.policies,
      };
    });


    let vehiclesResult = formattedVehicles;
    if (vehiclesResult.length === 0) {
      const vehicleMap = new Map<string, any>();
      for (const p of policies) {
        if (p.vehicleId || p.policyNumber) {
          const meta = (p.motorMetadata as any) || {};
          const vDetails = meta.vehicleDetails || {};
          const reg = meta.registrationNumber || vDetails.registrationNumber || p.policyNumber;
          if (!vehicleMap.has(reg)) {
            const rto = vDetails.rtoLocation || vDetails.rtoCode || meta.rtoLocation || null;
            vehicleMap.set(reg, {
              registrationNumber: reg,
              make: meta.make || vDetails.make || 'Vehicle',
              model: meta.model || vDetails.model || p.policyType || 'Motor Policy',
              policyNumber: p.policyNumber,
              status: p.status,
              expiryDate: p.expiryDate,
              rtoLocation: rto,
              rto: rto,
            });
          }
        }
      }
      for (const q of quotations) {
        const meta = (q.motorMetadata as any) || {};
        const vDetails = meta.vehicleDetails || {};
        const reg = q.registrationNumber || vDetails.registrationNumber;
        if (reg && !vehicleMap.has(reg)) {
          const rto = vDetails.rtoLocation || vDetails.rtoCode || meta.rtoLocation || null;
          vehicleMap.set(reg, {
            registrationNumber: reg,
            make: vDetails.make || 'Prospect Vehicle',
            model: vDetails.model || q.title || 'Motor Quotation',
            quotationCode: q.quotationCode,
            status: 'PROSPECT',
            expiryDate: q.expiryDate,
            rtoLocation: rto,
            rto: rto,
          });
        }
      }
      vehiclesResult = Array.from(vehicleMap.values());
    }
    // 3. Compute Real Financial Metrics
    const policyQuotationIds = new Set(policies.map((p) => p.quotationId).filter(Boolean));
    const inIssuanceQuotes = quotations.filter(
      (q) =>
        !policyQuotationIds.has(q.id) &&
        (q.workflowState === 'PAYMENT_DONE' ||
          q.issuanceStatus === 'ISSUANCE_PENDING' ||
          q.motorPaymentRecord?.status === 'PAID'),
    );

    const activePolicies = policies.filter(
      (p) =>
        p.status === PolicyStatus.ACTIVE ||
        p.status === PolicyStatus.ISSUED ||
        p.status === PolicyStatus.PENDING_RENEWAL,
    );
    const activePoliciesCount = activePolicies.length + inIssuanceQuotes.length;

    const policyPremiumPaid = policies
      .filter(
        (p) =>
          p.status === PolicyStatus.ACTIVE ||
          p.status === PolicyStatus.ISSUED ||
          p.status === PolicyStatus.RENEWED ||
          p.status === PolicyStatus.LAPSED ||
          p.status === PolicyStatus.PENDING_RENEWAL,
      )
      .reduce(
        (sum, p) => sum + Number((p as any).actualPremium || p.premiumAmount || 0),
        0,
      );

    const quotationPremiumPaid = inIssuanceQuotes.reduce(
      (sum, q) =>
        sum +
        Number(
          q.motorPaymentRecord?.amount ||
            (q.motorPaymentRecord?.status === 'PAID' ? q.totalPremium : 0) ||
            (q.workflowState === 'PAYMENT_DONE' ? q.totalPremium : 0) ||
            0,
        ),
      0,
    );

    const totalPremiumPaid = policyPremiumPaid + quotationPremiumPaid;

    const openClaims = claims.filter(
      (c) =>
        c.status !== ClaimStatus.SETTLED &&
        c.status !== ClaimStatus.CLOSED &&
        c.status !== ClaimStatus.REJECTED,
    );

    const totalClaimsSettled = claims
      .filter((c) => c.status === ClaimStatus.SETTLED)
      .reduce(
        (sum, c) => sum + Number(c.approvedAmount || c.claimAmount || 0),
        0,
      );

    // 4. Assemble Unified Chronological Timeline
    const timeline: Array<{
      date: Date;
      type: string;
      title: string;
      description?: string;
      meta?: any;
    }> = [];

    for (const c of comms) {
      timeline.push({
        date: c.createdAt,
        type: 'COMMUNICATION',
        title: `${c.channel} - ${c.direction}`,
        description:
          c.messageBody ||
          c.messagePreview ||
          c.subject ||
          'Logged communication',
      });
    }

    for (const lead of leads) {
      for (const stage of lead.stageHistory) {
        timeline.push({
          date: stage.createdAt,
          type: 'LEAD_STAGE',
          title: `${lead.leadCode} · ${stage.toStage}`,
          description: stage.remarks || `Moved from ${stage.fromStage}`,
          meta: { leadId: lead.id, fromStage: stage.fromStage, toStage: stage.toStage },
        });
      }
    }

    for (const p of policies) {
      timeline.push({
        date: p.issueDate || p.createdAt,
        type: 'POLICY_ISSUANCE',
        title: `Policy ${p.policyNumber} Issued`,
        description: `Premium ₹${Number(p.premiumAmount).toLocaleString('en-IN')}`,
        meta: { policyId: p.id, status: p.status },
      });
    }

    for (const q of quotations) {
      timeline.push({
        date: q.createdAt,
        type: 'QUOTATION_CREATED',
        title: `Quotation ${q.quotationCode} Generated`,
        description: `Total Payable: ₹${Number(q.totalPremium).toLocaleString('en-IN')}`,
        meta: { quotationId: q.id, status: q.status },
      });
      if (q.motorInspection) {
        timeline.push({
          date: q.motorInspection.completedAt || q.motorInspection.updatedAt,
          type: 'MOTOR_INSPECTION',
          title: `Inspection ${q.motorInspection.inspectionCode}`,
          description: `${q.quotationCode} · ${q.motorInspection.status}`,
          meta: { quotationId: q.id, inspectionId: q.motorInspection.id, status: q.motorInspection.status },
        });
      }
      if (q.motorPaymentRecord) {
        timeline.push({
          date: q.motorPaymentRecord.paidAt || q.motorPaymentRecord.updatedAt,
          type: 'MOTOR_PAYMENT',
          title: `Payment ${q.motorPaymentRecord.status}`,
          description: `${q.quotationCode} · ₹${Number(q.motorPaymentRecord.amount || 0).toLocaleString('en-IN')} · ${q.motorPaymentRecord.referenceNumber || 'Reference pending'}`,
          meta: { quotationId: q.id, paymentId: q.motorPaymentRecord.id, status: q.motorPaymentRecord.status },
        });
      }
    }

    for (const cl of claims) {
      timeline.push({
        date: cl.incidentDate || cl.createdAt,
        type: 'CLAIM_FILED',
        title: `Claim ${cl.claimNumber} Filed`,
        description: `Amount: ₹${Number(cl.claimAmount).toLocaleString('en-IN')} - Status: ${cl.status}`,
        meta: { claimId: cl.id, status: cl.status },
      });
    }

    for (const hc of healthCases) {
      timeline.push({
        date: hc.createdAt,
        type: 'HEALTH_PROPOSAL_CREATED',
        title: `Health Proposal ${hc.caseCode} Generated`,
        description: `Plan: ${hc.planCategory} · Form: ${hc.policyForm} · Status: ${hc.status}`,
        meta: { caseId: hc.id, status: hc.status, lineOfBusiness: 'HEALTH' },
      });
    }

    for (const lc of lifeCases) {
      timeline.push({
        date: lc.createdAt,
        type: 'LIFE_PROPOSAL_CREATED',
        title: `Life Proposal ${lc.caseCode} Generated`,
        description: `Plan: ${lc.planCategory} · Form: ${lc.policyForm} · Status: ${lc.status}`,
        meta: { caseId: lc.id, status: lc.status, lineOfBusiness: 'LIFE' },
      });
    }

    for (const loan of loanCases) {
      timeline.push({
        date: loan.createdAt,
        type: 'LOAN_APPLICATION_CREATED',
        title: `Loan Application ${loan.caseCode} Created`,
        description: `Category: ${loan.category} · Status: ${loan.status}`,
        meta: { caseId: loan.id, status: loan.status, lineOfBusiness: 'LOANS' },
      });
    }

    timeline.sort(
      (a, b) => new Date(b.date).getTime() - new Date(a.date).getTime(),
    );

    const isPrivileged =
      actor?.role === RoleType.ADMIN ||
      actor?.role === RoleType.BACK_OFFICE ||
      actor?.permissions?.includes('CONTACT_UNMASK') ||
      actor?.permissions?.includes('CUSTOMER_UNMASK') ||
      actor?.permissions?.includes('*');
    const displayAgentCode =
      contact.assignedExternalCode?.externalCode ||
      (contact.agentCode && !/^AGT-/i.test(contact.agentCode) ? contact.agentCode : null);

    const policyIds = policies.map((p) => p.id).filter(Boolean);
    const quotationIds = quotations.map((q) => q.id).filter(Boolean);
    const leadIds = (leads || []).map((l: any) => l.id).filter(Boolean);
    const claimIds = (claims || []).map((c: any) => c.id).filter(Boolean);
    const healthCaseIds = Array.from(
      new Set([
        ...(healthCases || []).map((hc: any) => hc.id),
        ...quotations.map((q: any) => q.healthCaseId),
      ]),
    ).filter(Boolean);
    const lifeCaseIds = Array.from(
      new Set([
        ...(lifeCases || []).map((lc: any) => lc.id),
        ...quotations.map((q: any) => q.lifeCaseId),
      ]),
    ).filter(Boolean);
    const loanCaseIds = (loanCases || []).map((ln: any) => ln.id).filter(Boolean);

    const relatedOrClauses: any[] = [];
    if (policyIds.length > 0) relatedOrClauses.push({ entityType: 'POLICY', entityId: { in: policyIds } });
    if (quotationIds.length > 0) relatedOrClauses.push({ entityType: 'QUOTATION', entityId: { in: quotationIds } });
    if (leadIds.length > 0) relatedOrClauses.push({ entityType: 'LEAD', entityId: { in: leadIds } });
    if (claimIds.length > 0) relatedOrClauses.push({ entityType: 'CLAIM', entityId: { in: claimIds } });
    if (healthCaseIds.length > 0) relatedOrClauses.push({ entityType: 'HEALTH_QUOTATION_CASE', entityId: { in: healthCaseIds } });
    if (lifeCaseIds.length > 0) relatedOrClauses.push({ entityType: 'LIFE_QUOTATION_CASE', entityId: { in: lifeCaseIds } });
    if (loanCaseIds.length > 0) relatedOrClauses.push({ entityType: 'LOAN_CASE', entityId: { in: loanCaseIds } });

    let relatedDocuments: any[] = [];
    if (this.prisma.document?.findMany && relatedOrClauses.length > 0) {
      relatedDocuments = await this.prisma.document.findMany({
        where: {
          deletedAt: null,
          ...(companyId ? { uploadedBy: { is: { companyId } } } : {}),
          OR: relatedOrClauses,
        },
        orderBy: { createdAt: 'desc' },
        take: 100,
      });
    }

    // Include PolicyDocument records (official policy schedules / tax certificates)
    const policyDocRecords = policies.flatMap((p: any) =>
      (p.documents || []).map((doc: any) => ({
        id: doc.id,
        documentNumber: doc.documentType || 'POLICY_SCHEDULE',
        name: doc.fileName || `${p.actualPolicyNumber || p.policyNumber} Policy Schedule`,
        originalFileName: doc.fileName || `Policy_${p.policyNumber}.pdf`,
        mimeType: 'application/pdf',
        size: doc.fileSize || 1024,
        storageKey: doc.fileKey,
        storageProvider: 'LOCAL',
        entityType: 'POLICY',
        entityId: p.id,
        policyNumber: p.actualPolicyNumber || p.policyNumber,
        status: 'ACTIVE',
        verificationStatus: 'VERIFIED',
        category: doc.documentType === 'TAX_CERTIFICATE' ? 'Tax Certificate' : 'Policy Schedule',
        createdAt: doc.createdAt,
        updatedAt: doc.createdAt,
      }))
    );

    const allDocuments = [...(documents || []), ...(relatedDocuments || []), ...policyDocRecords].filter(
      (doc, idx, arr) => arr.findIndex((d) => d.id === doc.id) === idx,
    );

    return {
      profile: {
        id: contact.id,
        customerId:
          contact.customer?.companyId === contact.companyId
            ? contact.customer.id
            : null,
        contactCode: contact.contactCode,
        name: `${contact.firstName} ${contact.lastName}`,
        firstName: contact.firstName,
        lastName: contact.lastName,
        email: contact.email,
        phone: contact.phone,
        alternatePhone: contact.alternatePhone ?? null,
        type: contact.type,
        panNumber: contact.panNumber
          ? isPrivileged
            ? contact.panNumber
            : EncryptionUtil.maskPan(contact.panNumber)
          : 'NOT_PROVIDED',
        aadhaarNumber: contact.aadhaarNumber
          ? isPrivileged
            ? contact.aadhaarNumber
            : EncryptionUtil.maskAadhaar(contact.aadhaarNumber)
          : 'NOT_PROVIDED',
        agentCode: displayAgentCode,
        agent: contact.assignedAgent
          ? `${contact.assignedAgent.user?.firstName || ''} ${contact.assignedAgent.user?.lastName || ''}`.trim() +
            (displayAgentCode ? ` (${displayAgentCode})` : '')
          : contact.createdBy
            ? `${contact.createdBy.firstName || ''} ${contact.createdBy.lastName || ''}`.trim()
            : 'Unassigned',
        branch: contact.branch?.name || 'Unassigned Branch',
        createdAt: contact.createdAt,
      },
      analytics: {
        totalPremiumPaid,
        activePoliciesCount,
        totalPoliciesCount: policies.length + inIssuanceQuotes.length,
        openClaimsCount: openClaims.length,
        totalClaimsSettled,
        healthScore: contact.analytics?.healthScore || 100,
        renewalProbability: contact.analytics?.renewalProbability || 95,
      },
      vehicles: vehiclesResult,
      policies,
      quotations,
      healthCases,
      lifeCases,
      loanCases,
      claims,
      openClaims,
      leads,
      documents: allDocuments,
      payments: [
        ...policies.flatMap((p) => p.payments || []),
        ...quotations.flatMap((q) => q.motorPaymentRecord ? [{
          ...q.motorPaymentRecord,
          quotationId: q.id,
          transactionId: q.motorPaymentRecord.referenceNumber,
          paymentDate: q.motorPaymentRecord.paidAt || q.motorPaymentRecord.updatedAt,
          quotationCode: q.quotationCode,
        }] : []),
      ],
      renewals: policies.flatMap((p) => p.renewals || []),
      timeline,
      familyMembers: contact.familyMembers,
    };
  }
}
