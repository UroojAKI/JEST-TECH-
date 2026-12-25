export interface CustomerSnapshotSyncInput {
  id: string;
  contactId?: string | null;
  firstName?: string | null;
  lastName?: string | null;
  mobile?: string | null;
  alternatePhone?: string | null;
  email?: string | null;
  panNumber?: string | null;
  addressLine1?: string | null;
  addressLine2?: string | null;
  city?: string | null;
  state?: string | null;
  pincode?: string | null;
}

/**
 * Propagates updated canonical Customer details into linked Policy, Quotation,
 * and Quotation Case snapshots so every CRM view reflects profile edits.
 */
export async function syncCustomerProfileSnapshots(
  db: any,
  companyId: string | undefined,
  customer: CustomerSnapshotSyncInput,
): Promise<void> {
  if (!db || !customer?.id || typeof db.policy?.findMany !== 'function') {
    return;
  }

  const fullName = `${customer.firstName || ''} ${customer.lastName || ''}`.trim();
  const buildProposerPatch = (existing: Record<string, any> = {}) => {
    const patch: Record<string, any> = { ...existing };
    if (fullName) patch.customerName = fullName;
    if (customer.mobile !== undefined && customer.mobile !== null) {
      patch.mobileNumber = customer.mobile;
    }
    if (customer.alternatePhone !== undefined) {
      patch.alternateMobileNumber = customer.alternatePhone || null;
      patch.alternatePhone = customer.alternatePhone || null;
    }
    if (customer.email !== undefined) {
      patch.emailId = customer.email || null;
      patch.email = customer.email || null;
    }
    if (customer.panNumber !== undefined) patch.panNumber = customer.panNumber;
    if (customer.addressLine1 !== undefined) {
      patch.addressLine1 = customer.addressLine1;
      patch.address = customer.addressLine1;
      patch.communicationAddress = customer.addressLine1;
    }
    if (customer.addressLine2 !== undefined) patch.addressLine2 = customer.addressLine2;
    if (customer.city !== undefined) patch.city = customer.city;
    if (customer.state !== undefined) patch.state = customer.state;
    if (customer.pincode !== undefined) patch.pincode = customer.pincode;
    return patch;
  };

  // Only include contactId fallback policies when no other Customer shares that contactId
  let unsharedContactId: string | null = null;
  if (customer.contactId && typeof db.customer?.count === 'function') {
    const siblingCount = await db.customer.count({
      where: {
        contactId: customer.contactId,
        id: { not: customer.id },
        deletedAt: null,
      },
    });
    if (siblingCount === 0) {
      unsharedContactId = customer.contactId;
    }
  } else if (customer.contactId) {
    unsharedContactId = customer.contactId;
  }

  const rawPolicies = await db.policy.findMany({
    where: {
      ...(companyId ? { companyId } : {}),
      deletedAt: null,
      OR: [
        { customerId: customer.id },
        ...(unsharedContactId
          ? [{ contactId: unsharedContactId, customerId: null }]
          : []),
      ],
    },
    select: {
      id: true,
      quotationId: true,
      motorMetadata: true,
    },
  });
  const policies = Array.isArray(rawPolicies) ? rawPolicies : [];

  const quotationIds = new Set<string>();

  for (const pol of policies) {
    if (pol.quotationId) quotationIds.add(pol.quotationId);

    const prevMeta = (pol.motorMetadata as Record<string, any>) || {};
    const prevProposer = (prevMeta.proposerDetails as Record<string, any>) || {};
    const nextMeta = {
      ...prevMeta,
      proposerDetails: buildProposerPatch(prevProposer),
    };

    const policyUpdate: Record<string, any> = { motorMetadata: nextMeta };
    if (customer.addressLine1 !== undefined) policyUpdate.addressLine1 = customer.addressLine1;
    if (customer.addressLine2 !== undefined) policyUpdate.addressLine2 = customer.addressLine2;
    if (customer.city !== undefined) policyUpdate.city = customer.city;
    if (customer.state !== undefined) policyUpdate.state = customer.state;
    if (customer.pincode !== undefined) policyUpdate.pincode = customer.pincode;

    if (typeof db.policy?.update === 'function') {
      await db.policy.update({
        where: { id: pol.id },
        data: policyUpdate,
      });
    }
  }

  if (typeof db.quotation?.findMany === 'function') {
    const rawQuotations = await db.quotation.findMany({
      where: {
        ...(companyId ? { companyId } : {}),
        deletedAt: null,
        OR: [
          ...(quotationIds.size > 0 ? [{ id: { in: [...quotationIds] } }] : []),
          ...(unsharedContactId ? [{ contactId: unsharedContactId }] : []),
        ],
      },
      select: {
        id: true,
        caseId: true,
        healthCaseId: true,
        lifeCaseId: true,
        motorMetadata: true,
        healthMetadata: true,
      },
    });
    const quotations = Array.isArray(rawQuotations) ? rawQuotations : [];

    const motorCaseIds = new Set<string>();
    const healthCaseIds = new Set<string>();
    const lifeCaseIds = new Set<string>();

    for (const q of quotations) {
      if (q.caseId) motorCaseIds.add(q.caseId);
      if (q.healthCaseId) healthCaseIds.add(q.healthCaseId);
      if (q.lifeCaseId) lifeCaseIds.add(q.lifeCaseId);

      const qMeta = (q.motorMetadata as Record<string, any>) || {};
      const qProposer = (qMeta.proposerDetails as Record<string, any>) || {};
      const nextQMeta = {
        ...qMeta,
        proposerDetails: buildProposerPatch(qProposer),
      };

      const qUpdate: Record<string, any> = { motorMetadata: nextQMeta };
      if (q.healthMetadata && typeof q.healthMetadata === 'object') {
        const hMeta = q.healthMetadata as Record<string, any>;
        qUpdate.healthMetadata = {
          ...hMeta,
          ...(fullName ? { proposerName: fullName } : {}),
          ...(customer.panNumber !== undefined ? { proposerPan: customer.panNumber } : {}),
          ...(customer.addressLine1 !== undefined
            ? { address: customer.addressLine1, communicationAddress: customer.addressLine1 }
            : {}),
          ...(customer.city !== undefined ? { city: customer.city } : {}),
          ...(customer.state !== undefined ? { state: customer.state } : {}),
          ...(customer.pincode !== undefined ? { pincode: customer.pincode } : {}),
        };
      }

      if (typeof db.quotation?.update === 'function') {
        await db.quotation.update({
          where: { id: q.id },
          data: qUpdate,
        });
      }
    }

    if (
      motorCaseIds.size > 0 &&
      typeof db.motorQuotationCase?.findMany === 'function' &&
      typeof db.motorQuotationCase?.update === 'function'
    ) {
      const rawMCases = await db.motorQuotationCase.findMany({
        where: { id: { in: [...motorCaseIds] } },
        select: { id: true, customerSnapshot: true },
      });
      const mCases = Array.isArray(rawMCases) ? rawMCases : [];
      for (const mc of mCases) {
        const prevSnap = (mc.customerSnapshot as Record<string, any>) || {};
        await db.motorQuotationCase.update({
          where: { id: mc.id },
          data: { customerSnapshot: buildProposerPatch(prevSnap) },
        });
      }
    }

    if (
      healthCaseIds.size > 0 &&
      typeof db.healthQuotationCase?.findMany === 'function' &&
      typeof db.healthQuotationCase?.update === 'function'
    ) {
      const rawHCases = await db.healthQuotationCase.findMany({
        where: { id: { in: [...healthCaseIds] } },
        select: { id: true, customerSnapshot: true },
      });
      const hCases = Array.isArray(rawHCases) ? rawHCases : [];
      for (const hc of hCases) {
        const prevSnap = (hc.customerSnapshot as Record<string, any>) || {};
        await db.healthQuotationCase.update({
          where: { id: hc.id },
          data: {
            customerSnapshot: {
              ...prevSnap,
              ...(fullName ? { customerName: fullName } : {}),
              ...(customer.firstName ? { firstName: customer.firstName } : {}),
              ...(customer.lastName !== undefined ? { lastName: customer.lastName } : {}),
              ...(customer.mobile !== undefined ? { mobileNumber: customer.mobile, phone: customer.mobile } : {}),
              ...(customer.email !== undefined ? { email: customer.email, emailId: customer.email } : {}),
            },
          },
        });
      }
    }

    if (
      lifeCaseIds.size > 0 &&
      typeof db.lifeQuotationCase?.findMany === 'function' &&
      typeof db.lifeQuotationCase?.update === 'function'
    ) {
      const rawLCases = await db.lifeQuotationCase.findMany({
        where: { id: { in: [...lifeCaseIds] } },
        select: { id: true, customerSnapshot: true },
      });
      const lCases = Array.isArray(rawLCases) ? rawLCases : [];
      for (const lc of lCases) {
        const prevSnap = (lc.customerSnapshot as Record<string, any>) || {};
        await db.lifeQuotationCase.update({
          where: { id: lc.id },
          data: {
            ...(fullName ? { proposerName: fullName } : {}),
            customerSnapshot: {
              ...prevSnap,
              ...(fullName ? { customerName: fullName, proposerName: fullName } : {}),
              ...(customer.firstName ? { firstName: customer.firstName } : {}),
              ...(customer.lastName !== undefined ? { lastName: customer.lastName } : {}),
            },
          },
        });
      }
    }
  }
}
