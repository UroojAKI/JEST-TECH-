import { QuotationResponseDto } from '../dto/quotation-response.dto';
import { QuotationWithRelations } from '../repositories/quotation.repository';
import { EncryptionUtil } from '../../../common/utils/encryption.util';

export class QuotationMapper {
  private static maskPiiData(value: any, depth = 0): any {
    if (depth > 5 || !value) return value;
    if (Array.isArray(value)) return value.map((item) => this.maskPiiData(item, depth + 1));
    if (typeof value !== 'object' || value instanceof Date) return value;

    try {
      return Object.fromEntries(
        Object.entries(value).map(([key, item]) => {
          if (typeof item === 'string' && /pan(?:number)?$/i.test(key)) {
            return [key, EncryptionUtil.maskPan(item)];
          }
          if (typeof item === 'string' && /aadhaar/i.test(key)) {
            return [key, EncryptionUtil.maskAadhaar(item)];
          }
          return [key, this.maskPiiData(item, depth + 1)];
        }),
      );
    } catch {
      return value;
    }
  }

  static toResponse(q: QuotationWithRelations): QuotationResponseDto {
    const dto = new QuotationResponseDto();
    dto.id = q.id;
    dto.quotationCode = q.quotationCode;
    dto.title = q.title;
    dto.status = q.status;
    dto.leadId = q.leadId;
    dto.contactId = q.contactId;
    dto.accountId = q.accountId;
    const resolvedAgent =
      (q as any).agent ?? (q as any).agentExternalCode?.agent ?? null;
    dto.agentId = q.agentId ?? resolvedAgent?.id ?? null;
    dto.agent = resolvedAgent
      ? {
          id: resolvedAgent.id,
          agentCode: resolvedAgent.agentCode,
          user: resolvedAgent.user
            ? {
                id: resolvedAgent.user.id,
                employeeCode: resolvedAgent.user.employeeCode ?? null,
                firstName: resolvedAgent.user.firstName,
                lastName: resolvedAgent.user.lastName,
                email: resolvedAgent.user.email,
                phone: resolvedAgent.user.phone,
              }
            : null,
        }
      : null;
    dto.agentExternalCode = (q as any).agentExternalCode
      ? {
          id: (q as any).agentExternalCode.id,
          externalCode: (q as any).agentExternalCode.externalCode,
          codeSystem: (q as any).agentExternalCode.codeSystem,
        }
      : null;
    dto.insurerId = q.insurerId ?? null;
    dto.insurerName = q.insurerName;
    dto.productType = q.productType;
    dto.sumInsured = Number(q.sumInsured);
    dto.basePremium = Number(q.basePremium);
    dto.gstAmount = Number(q.gstAmount);
    dto.totalPremium = Number(q.totalPremium);
    dto.ncbPercentage = q.ncbPercentage;
    dto.discountAmount = Number(q.discountAmount);
    dto.expiryDate = q.expiryDate;
    dto.createdById = q.createdById;
    dto.updatedById = q.updatedById;
    dto.createdAt = q.createdAt;
    dto.updatedAt = q.updatedAt;
    dto.caseId = q.caseId;
    dto.backOfficeSubmittedAt = q.backOfficeSubmittedAt;
    dto.renewalOfPolicyId = q.renewalOfPolicyId;
    dto.vehicleCategory = q.vehicleCategory;
    dto.policyType = q.policyType;
    dto.registrationNumber = q.registrationNumber;
    dto.motorMetadata = this.maskPiiData(q.motorMetadata);

    const quoteNextActions: Record<
      string,
      { waitingFor: string; nextAction: string }
    > = {
      DRAFT: {
        waitingFor: 'Underwriting Review',
        nextAction: 'Review risk rating and approve quotation',
      },
      APPROVED: {
        waitingFor: 'Customer Acceptance',
        nextAction: 'Share quotation package with customer',
      },
      ACCEPTED: {
        waitingFor: 'Payment Collection',
        nextAction: 'Customer accepted; collect premium payment',
      },
      REJECTED: {
        waitingFor: 'None',
        nextAction: 'Quotation rejected by underwriter or customer',
      },
      EXPIRED: {
        waitingFor: 'Re-quote Action',
        nextAction: 'Quotation validity expired; generate re-quote',
      },
      CONVERTED_TO_POLICY: {
        waitingFor: 'Policy Active',
        nextAction: 'Policy issued successfully',
      },
    };
    const qAction = quoteNextActions[q.status] || {
      waitingFor: 'Review',
      nextAction: 'Assess quotation',
    };
    dto.workflowState = {
      status: q.status,
      ownerId: q.createdById,
      ownerName: null,
      waitingFor: qAction.waitingFor,
      nextAction: qAction.nextAction,
      blocker: null,
      dueAt: q.expiryDate,
      lastTransitionAt: q.updatedAt,
    };

    dto.motorWorkflowState = (q.workflowState as string | null) ?? null;
    dto.issuanceStatus = q.issuanceStatus;
    const linkedProposal = (q as any).proposal;
    dto.proposalStatus = linkedProposal?.status ?? null;
    dto.proposal = linkedProposal
      ? {
          id: linkedProposal.id,
          status: linkedProposal.status,
          proposalNumber: linkedProposal.proposalNumber ?? null,
        }
      : null;
    dto.calculationSnapshot = this.maskPiiData(q.calculationSnapshot);

    if (q.versions)
      dto.versions = q.versions.map((v) => ({
        id: v.id,
        versionNumber: v.versionNumber,
        sumInsured: Number(v.sumInsured),
        basePremium: Number(v.basePremium),
        gstAmount: Number(v.gstAmount),
        totalPremium: Number(v.totalPremium),
        discountAmount: Number(v.discountAmount),
        metadata: this.maskPiiData(v.metadata),
        createdById: v.createdById,
        createdAt: v.createdAt,
      }));

    if (q.addons)
      dto.addons = q.addons.map((a) => ({
        id: a.id,
        addonCode: a.addonCode,
        addonName: a.addonName,
        premium: Number(a.premium),
        description: a.description,
      }));
    if (q.discounts)
      dto.discounts = q.discounts.map((d) => ({
        id: d.id,
        discountType: d.discountType,
        percentage: d.percentage ? Number(d.percentage) : null,
        amount: Number(d.amount),
        description: d.description,
      }));
    if (q.histories)
      dto.histories = q.histories.map((h) => ({
        id: h.id,
        status: h.status,
        comments: h.comments,
        createdById: h.createdById,
        createdAt: h.createdAt,
      }));
    if (q.documents)
      dto.documents = q.documents.map((doc) => ({
        id: doc.id,
        documentType: doc.documentType,
        fileKey: doc.fileKey,
        fileName: doc.fileName,
        fileSize: doc.fileSize,
        createdAt: doc.createdAt,
      }));
    if ((q as any).motorDocuments)
      dto.motorDocuments = (q as any).motorDocuments.map((md: any) => ({
        id: md.id,
        documentId: md.documentId,
        documentType: md.documentType,
        verificationStatus: md.verificationStatus,
        rejectionReason: md.rejectionReason,
        fileName: md.document?.fileName,
        fileUrl: md.document?.fileUrl || md.document?.storageKey,
        fileSize: md.document?.fileSize,
        createdAt: md.createdAt,
      }));

    if (q.contact) {
      const c = q.contact as any;
      const proposer = (q.motorMetadata as any)?.proposerDetails || {};
      const customer = c.customer || {};
      const resolvedAddress =
        proposer.address ||
        proposer.communicationAddress ||
        [customer.addressLine1, customer.addressLine2, customer.city, customer.state]
          .filter(Boolean)
          .join(', ') ||
        c.address ||
        undefined;
      dto.contact = {
        id: c.id,
        firstName: c.firstName,
        lastName: c.lastName,
        email: c.email,
        phone: c.phone,
        alternatePhone:
          c.alternatePhone ??
          proposer.alternateMobileNumber ??
          proposer.alternatePhone ??
          null,
        dateOfBirth: c.dateOfBirth ?? null,
        panNumber: EncryptionUtil.maskPan(c.panNumber),
        aadhaarNumber: EncryptionUtil.maskAadhaar(c.aadhaarNumber),
        address: resolvedAddress,
        addressLine1: customer.addressLine1 ?? proposer.address ?? undefined,
        city: customer.city ?? proposer.city ?? undefined,
        state: customer.state ?? proposer.state ?? undefined,
        pincode: customer.pincode ?? proposer.pincode ?? proposer.pinCode ?? undefined,
      };
    }

    if (q.vehicle) {
      const v = q.vehicle;
      dto.vehicle = {
        id: v.id,
        vehicleCode: v.vehicleCode,
        category: v.category,
        registrationNumber: v.registrationNumber,
        engineNumber: v.engineNumber,
        chassisNumber: v.chassisNumber,
        makeModel: v.makeModel,
        manufactureYearMonth: v.manufactureYearMonth,
      };
    }

    if ((q as any).motorPaymentRecord) {
      dto.motorPaymentRecord = (q as any).motorPaymentRecord;
    }

    dto.healthCaseId = (q as any).healthCaseId ?? null;
    dto.healthCase = (q as any).healthCase ?? null;
    dto.healthMetadata = this.maskPiiData((q as any).healthMetadata);
    dto.healthPlanCategory = (q as any).healthPlanCategory ?? null;
    dto.lifeCaseId = (q as any).lifeCaseId ?? null;
    dto.lifeCase = (q as any).lifeCase ?? null;
    dto.lifeMetadata = this.maskPiiData((q as any).lifeMetadata);

    return dto;
  }

  static toResponseList(
    quotations: QuotationWithRelations[],
  ): QuotationResponseDto[] {
    return (quotations || []).map((q) => {
      try {
        return this.toResponse(q);
      } catch (err) {
        const dto = new QuotationResponseDto();
        dto.id = q.id;
        dto.quotationCode = q.quotationCode;
        dto.title = q.title;
        dto.status = q.status;
        dto.productType = q.productType;
        dto.totalPremium = Number(q.totalPremium || 0);
        dto.createdAt = q.createdAt;
        return dto;
      }
    });
  }
}
