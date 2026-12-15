import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { RoleType } from '@prisma/client';
import { PrismaService } from '../../database/prisma.service';
import type { ActorContext } from '../../common/interfaces/actor-context.interface';
import { ExotelClient } from './exotel.client';
import { ExotelWebhookService } from './exotel-webhook.service';
import { CallHistoryService } from './call-history.service';

type Caller = ActorContext & { id: string };

/** Who and what a click-to-call is for */
interface CallTarget {
  customerNumber: string | null | undefined;
  leadId?: string | null;
  contactId?: string | null;
}

@Injectable()
export class ClickToCallService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly exotel: ExotelClient,
    private readonly webhooks: ExotelWebhookService,
    private readonly callHistory: CallHistoryService,
  ) {}

  /** Call button on a lead */
  async callLead(leadId: string, user: Caller) {
    // Only if this user is allowed to see the lead
    const lead = await this.callHistory.getAuthorizedLead(leadId, user);
    return this.startCall(
      {
        customerNumber: lead.contact.phone,
        leadId: lead.id,
        contactId: lead.contactId,
      },
      user,
    );
  }

  /** Call button on a contact (Contacts page) */
  async callContact(contactId: string, user: Caller) {
    const companyId = this.companyOf(user);
    const contact = await this.prisma.contact.findFirst({
      where: { id: contactId, companyId, deletedAt: null },
      select: {
        id: true,
        phone: true,
        createdById: true,
        assignedAgentId: true,
      },
    });
    if (!contact) {
      throw new NotFoundException('Contact not found');
    }

    // Same rule as the Contacts page: admin / back office see all,
    // others only contacts they created or that are assigned to them
    if (!this.seesWholeCompany(user) && contact.createdById !== user.userId) {
      const agentId = await this.agentIdOf(user);
      if (!agentId || contact.assignedAgentId !== agentId) {
        throw new ForbiddenException('You cannot call this contact');
      }
    }

    return this.startCall(
      { customerNumber: contact.phone, contactId: contact.id },
      user,
    );
  }

  /** Call button on a customer (Customers page) */
  async callCustomer(customerId: string, user: Caller) {
    const companyId = this.companyOf(user);
    const customer = await this.prisma.customer.findFirst({
      where: { id: customerId, companyId, deletedAt: null },
      select: {
        id: true,
        mobile: true,
        contactId: true,
        createdById: true,
        primaryAgentId: true,
      },
    });
    if (!customer) {
      throw new NotFoundException('Customer not found');
    }

    // Same rule as the Customers page: admin / back office see all,
    // agents only customers they created or have a lead for
    if (!this.seesWholeCompany(user) && customer.createdById !== user.userId) {
      const agentId = await this.agentIdOf(user);
      const hasLead =
        Boolean(agentId) &&
        (customer.primaryAgentId === agentId ||
          (await this.prisma.lead.count({
            where: {
              companyId,
              customerId: customer.id,
              agentId,
              deletedAt: null,
            },
          })) > 0);
      if (!hasLead) {
        throw new ForbiddenException('You cannot call this customer');
      }
    }

    return this.startCall(
      { customerNumber: customer.mobile, contactId: customer.contactId },
      user,
    );
  }

  /** Call button on a quotation: supports calling either Customer (with primary/alternate choice) or Assigned Agent */
  async callQuotation(
    quotationId: string,
    dto: { target?: 'CUSTOMER' | 'AGENT'; phoneNumber?: string },
    user: Caller,
  ) {
    const companyId = this.companyOf(user);
    const quotation = await this.prisma.quotation.findFirst({
      where: { id: quotationId, companyId, deletedAt: null },
      select: {
        id: true,
        leadId: true,
        contactId: true,
        agentId: true,
        createdById: true,
        motorMetadata: true,
        contact: {
          select: { id: true, phone: true, alternatePhone: true },
        },
        agent: {
          select: {
            id: true,
            user: { select: { phone: true } },
          },
        },
        agentExternalCode: {
          select: {
            agent: {
              select: {
                id: true,
                user: { select: { phone: true } },
              },
            },
          },
        },
        healthCase: {
          select: {
            leadId: true,
            contactId: true,
            customerSnapshot: true,
            contact: { select: { id: true, phone: true, alternatePhone: true } },
            agent: { select: { id: true, user: { select: { phone: true } } } },
          },
        },
        lifeCase: {
          select: {
            leadId: true,
            contactId: true,
            customerSnapshot: true,
            contact: { select: { id: true, phone: true, alternatePhone: true } },
            agent: { select: { id: true, user: { select: { phone: true } } } },
          },
        },
      },
    });
    if (!quotation) {
      throw new NotFoundException('Quotation not found');
    }

    const motorMeta = (quotation.motorMetadata as Record<string, any>) || {};
    const proposer = motorMeta.proposerDetails || {};
    const manualAgent = motorMeta.manualAgent || {};
    const hcSnap = ((quotation as any).healthCase?.customerSnapshot as Record<string, any>) || {};
    const lcSnap = ((quotation as any).lifeCase?.customerSnapshot as Record<string, any>) || {};

    return this.dispatchEntityCall({
      dto,
      user,
      createdById: quotation.createdById,
      agentId: quotation.agentId,
      leadId:
        quotation.leadId ||
        (quotation as any).healthCase?.leadId ||
        (quotation as any).lifeCase?.leadId ||
        null,
      contactId:
        quotation.contactId ||
        (quotation as any).healthCase?.contactId ||
        (quotation as any).lifeCase?.contactId ||
        null,
      forbiddenMessage: 'You cannot initiate calls for this quotation',
      invalidPhoneMessage: 'Selected phone number is not associated with this quotation',
      agentPhones: [
        quotation.agent?.user?.phone,
        (quotation as any).agentExternalCode?.agent?.user?.phone,
        (quotation as any).healthCase?.agent?.user?.phone,
        (quotation as any).lifeCase?.agent?.user?.phone,
        manualAgent.contact,
        manualAgent.phone,
      ],
      customerPhones: [
        proposer.mobileNumber,
        hcSnap.phone,
        hcSnap.mobileNumber,
        lcSnap.phone,
        lcSnap.mobileNumber,
        quotation.contact?.phone,
        (quotation as any).healthCase?.contact?.phone,
        (quotation as any).lifeCase?.contact?.phone,
        proposer.alternateMobileNumber,
        proposer.alternatePhone,
        hcSnap.alternatePhone,
        hcSnap.alternateMobileNumber,
        lcSnap.alternatePhone,
        lcSnap.alternateMobileNumber,
        quotation.contact?.alternatePhone,
        (quotation as any).healthCase?.contact?.alternatePhone,
        (quotation as any).lifeCase?.contact?.alternatePhone,
      ],
    });
  }

  /** Call button on Health / Life / Loan cases */
  async callModuleCase(
    moduleType: 'HEALTH' | 'LIFE' | 'LOAN',
    caseId: string,
    dto: { target?: 'CUSTOMER' | 'AGENT'; phoneNumber?: string },
    user: Caller,
  ) {
    const companyId = this.companyOf(user);
    const select = {
      id: true,
      leadId: true,
      contactId: true,
      agentId: true,
      createdById: true,
      customerSnapshot: true,
      contact: {
        select: { id: true, phone: true, alternatePhone: true },
      },
      agent: {
        select: {
          id: true,
          user: { select: { phone: true } },
        },
      },
      agentExternalCode: {
        select: {
          agent: {
            select: {
              id: true,
              user: { select: { phone: true } },
            },
          },
        },
      },
    };

    const delegate =
      moduleType === 'HEALTH'
        ? this.prisma.healthQuotationCase
        : moduleType === 'LIFE'
          ? this.prisma.lifeQuotationCase
          : this.prisma.loanApplicationCase;

    const record = await (delegate as any).findFirst({
      where: { id: caseId, companyId, deletedAt: null },
      select,
    });
    if (!record) {
      throw new NotFoundException(`${moduleType.toLowerCase()} case not found`);
    }

    const snap = (record.customerSnapshot as Record<string, any>) || {};
    return this.dispatchEntityCall({
      dto,
      user,
      createdById: record.createdById,
      agentId: record.agentId,
      leadId: record.leadId,
      contactId: record.contactId,
      forbiddenMessage: 'You cannot initiate calls for this case',
      invalidPhoneMessage: 'Selected phone number is not associated with this case',
      agentPhones: [
        record.agent?.user?.phone,
        record.agentExternalCode?.agent?.user?.phone,
      ],
      customerPhones: [
        snap.phone,
        snap.mobileNumber,
        record.contact?.phone,
        snap.alternatePhone,
        snap.alternateMobileNumber,
        record.contact?.alternatePhone,
      ],
    });
  }

  /** Call customer (primary/alternate) or assigned agent directly from a renewal/issued Policy */
  async callPolicy(
    policyId: string,
    dto: { target?: 'CUSTOMER' | 'AGENT'; phoneNumber?: string },
    user: Caller,
  ) {
    const companyId = this.companyOf(user);
    const policy = await this.prisma.policy.findFirst({
      where: { id: policyId, companyId, deletedAt: null },
      select: {
        id: true,
        contactId: true,
        agentId: true,
        createdById: true,
        motorMetadata: true,
        contact: { select: { id: true, phone: true, alternatePhone: true } },
        agent: { select: { id: true, user: { select: { phone: true } } } },
        quotation: {
          select: {
            leadId: true,
            motorMetadata: true,
            healthCase: { select: { leadId: true, customerSnapshot: true } },
            lifeCase: { select: { leadId: true, customerSnapshot: true } },
          },
        },
      },
    });
    if (!policy) {
      throw new NotFoundException('Policy not found');
    }

    const policyMeta = (policy.motorMetadata as Record<string, any>) || {};
    const quoteMeta = (policy.quotation?.motorMetadata as Record<string, any>) || {};
    const policyProposer = policyMeta.proposerDetails || {};
    const quoteProposer = quoteMeta.proposerDetails || {};
    const hcSnap = ((policy.quotation as any)?.healthCase?.customerSnapshot as Record<string, any>) || {};
    const lcSnap = ((policy.quotation as any)?.lifeCase?.customerSnapshot as Record<string, any>) || {};
    const manualAgent = policyMeta.manualAgent || quoteMeta.manualAgent || {};

    return this.dispatchEntityCall({
      dto,
      user,
      createdById: policy.createdById,
      agentId: policy.agentId,
      leadId:
        policy.quotation?.leadId ||
        (policy.quotation as any)?.healthCase?.leadId ||
        (policy.quotation as any)?.lifeCase?.leadId ||
        null,
      contactId: policy.contactId,
      forbiddenMessage: 'You cannot initiate calls for this policy',
      invalidPhoneMessage: 'Selected phone number is not associated with this policy',
      agentPhones: [
        policy.agent?.user?.phone,
        manualAgent.contact,
        manualAgent.phone,
      ],
      customerPhones: [
        policyProposer.mobileNumber,
        quoteProposer.mobileNumber,
        hcSnap.phone,
        hcSnap.mobileNumber,
        lcSnap.phone,
        lcSnap.mobileNumber,
        policy.contact?.phone,
        policyProposer.alternateMobileNumber,
        policyProposer.alternatePhone,
        quoteProposer.alternateMobileNumber,
        quoteProposer.alternatePhone,
        hcSnap.alternatePhone,
        hcSnap.alternateMobileNumber,
        lcSnap.alternatePhone,
        lcSnap.alternateMobileNumber,
        policy.contact?.alternatePhone,
      ],
    });
  }

  private async dispatchEntityCall(params: {
    dto: { target?: 'CUSTOMER' | 'AGENT'; phoneNumber?: string };
    user: Caller;
    createdById?: string | null;
    agentId?: string | null;
    leadId?: string | null;
    contactId?: string | null;
    forbiddenMessage: string;
    invalidPhoneMessage: string;
    agentPhones: Array<string | null | undefined>;
    customerPhones: Array<string | null | undefined>;
  }) {
    const { dto, user } = params;
    if (!this.seesWholeCompany(user) && params.createdById !== user.userId) {
      const myAgentId = await this.agentIdOf(user);
      if (!myAgentId || myAgentId !== params.agentId) {
        throw new ForbiddenException(params.forbiddenMessage);
      }
    }

    const normalizeKey = (val?: string | null) =>
      String(val || '').replace(/\D/g, '').slice(-10);

    const resolveSelected = (candidates: Array<string | null | undefined>) => {
      const cleanList = candidates
        .map((n) => (typeof n === 'string' ? n.trim() : ''))
        .filter(Boolean);
      if (dto?.phoneNumber?.trim()) {
        const requestedKey = normalizeKey(dto.phoneNumber);
        const matched = cleanList.find((c) => normalizeKey(c) === requestedKey);
        if (!matched) {
          throw new BadRequestException(params.invalidPhoneMessage);
        }
        return matched;
      }
      return cleanList[0];
    };

    const target = dto?.target === 'AGENT' ? 'AGENT' : 'CUSTOMER';
    if (target === 'AGENT') {
      const agentPhone = resolveSelected(params.agentPhones);
      if (!agentPhone) {
        throw new BadRequestException('Assigned agent has no phone number on file');
      }
      return this.startCall(
        {
          customerNumber: agentPhone,
          leadId: params.leadId,
          contactId: null,
        },
        user,
      );
    }

    const customerPhone = resolveSelected(params.customerPhones);
    if (!customerPhone) {
      throw new BadRequestException('This customer has no phone number');
    }
    return this.startCall(
      {
        customerNumber: customerPhone,
        leadId: params.leadId,
        contactId: params.contactId,
      },
      user,
    );
  }

  /** Call button on Back Office / Admin Agent Directory */
  async callAgent(agentId: string, user: Caller) {
    if (!this.seesWholeCompany(user)) {
      throw new ForbiddenException('Only Admin or Back Office can call agents from User Management');
    }
    const companyId = this.companyOf(user);
    const agent = await this.prisma.agent.findFirst({
      where: { id: agentId, companyId, deletedAt: null },
      select: {
        id: true,
        user: { select: { id: true, phone: true } },
      },
    });
    if (!agent) {
      throw new NotFoundException('Agent not found');
    }
    const agentPhone = agent.user?.phone?.trim();
    if (!agentPhone) {
      throw new BadRequestException('This agent has no phone number on file');
    }
    return this.startCall(
      { customerNumber: agentPhone, leadId: null, contactId: null },
      user,
    );
  }

  /**
   * Call button on a team member (Team & Users page): rings the caller's own
   * phone, then the team member's. Admin and back office only, same company.
   */
  async callUser(targetUserId: string, user: Caller) {
    if (!this.seesWholeCompany(user)) {
      throw new ForbiddenException('Only admin or back office can call team members');
    }
    if (targetUserId === user.id) {
      throw new BadRequestException('You cannot call yourself');
    }
    const companyId = this.companyOf(user);
    const target = await this.prisma.user.findFirst({
      where: { id: targetUserId, companyId, deletedAt: null },
      select: { phone: true },
    });
    if (!target) {
      throw new NotFoundException('User not found');
    }
    if (!target.phone?.trim()) {
      throw new BadRequestException('This team member has no phone number yet');
    }
    return this.startCall({ customerNumber: target.phone }, user);
  }

  /** Rings the agent's phone, then connects the customer, and logs the call */
  private async startCall(target: CallTarget, user: Caller) {
    const customerNumber = target.customerNumber?.trim();
    if (!customerNumber) {
      throw new BadRequestException('This customer has no phone number');
    }

    // 1. Find the agent's own phone number
    const agent = await this.prisma.user.findUnique({
      where: { id: user.id },
      select: { phone: true },
    });
    if (!agent?.phone) {
      throw new BadRequestException(
        'Please add your mobile number to your profile before calling',
      );
    }

    // 2. Save "call started" in CallLog
    const callLog = await this.prisma.callLog.create({
      data: {
        leadId: target.leadId ?? null,
        contactId: target.contactId ?? null,
        userId: user.id,
        callType: 'OUTBOUND',
        callOutcome: 'INITIATED',
        provider: 'EXOTEL',
        fromNumber: agent.phone,
        toNumber: customerNumber,
        startedAt: new Date(),
      },
    });

    // 3. Ask Exotel to connect the call
    try {
      const result = await this.exotel.connectCall({
        agentNumber: agent.phone,
        customerNumber,
        customField: callLog.id,
        statusCallbackUrl: this.webhooks.statusCallbackUrl(),
      });

      // 4. Save Exotel's call ID
      return await this.prisma.callLog.update({
        where: { id: callLog.id },
        data: {
          providerCallSid: result.callSid,
          callStatus: result.status,
        },
        select: { id: true, providerCallSid: true, callStatus: true },
      });
    } catch (err) {
      await this.prisma.callLog.update({
        where: { id: callLog.id },
        data: { callOutcome: 'FAILED', callStatus: 'failed' },
      });
      throw err;
    }
  }

  private companyOf(user: Caller): string {
    const companyId = user.companyId || user.organizationId;
    if (!companyId) {
      throw new ForbiddenException('Tenant context is required');
    }
    return companyId;
  }

  private seesWholeCompany(user: Caller): boolean {
    const roles = user.roles?.length ? user.roles : [user.role];
    return (
      roles.includes(RoleType.ADMIN) || roles.includes(RoleType.BACK_OFFICE)
    );
  }

  private async agentIdOf(user: Caller): Promise<string | undefined> {
    if (user.agentId) return user.agentId;
    const agent = await this.prisma.agent.findFirst({
      where: {
        userId: user.userId,
        companyId: this.companyOf(user),
        deletedAt: null,
      },
      select: { id: true },
    });
    return agent?.id;
  }
}
