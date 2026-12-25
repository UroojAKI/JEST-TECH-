import {
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { QuotationStatus, RoleType } from '@prisma/client';
import * as fs from 'fs';
import * as path from 'path';
import { PDFDocument, PDFFont, PDFPage, rgb, StandardFonts } from 'pdf-lib';
import { PrismaService } from '../../../database/prisma.service';

export interface RenewalNoticeActor {
  userId?: string;
  id?: string;
  companyId?: string;
  organizationId?: string;
  role: RoleType;
  roles?: RoleType[];
}

export interface RenewalNoticeData {
  policyNumber: string;
  customerName: string;
  vehicleNumber: string;
  policyType: string;
  policyExpiryDate: string;
  renewalPremium: string;
  relationshipManager: string;
  postalAddress: {
    customerName: string;
    addressLine1: string;
    addressLine2: string;
    cityAndState: string;
    pincode: string;
    mobileNumber: string;
  };
}

export interface GeneratedRenewalNoticePdf {
  fileName: string;
  buffer: Buffer;
  data: RenewalNoticeData;
}

const TEMPLATE_WIDTH_PX = 1536;
const TEMPLATE_HEIGHT_PX = 1024;
// Preserve exact 3:2 aspect ratio at A4-landscape width (841.89 x 561.26 pt)
const PDF_PAGE_WIDTH = 841.89;
const PDF_SCALE = PDF_PAGE_WIDTH / TEMPLATE_WIDTH_PX;
const PDF_PAGE_HEIGHT = TEMPLATE_HEIGHT_PX * PDF_SCALE;

const POLICY_TYPE_LABELS: Record<string, string> = {
  PACKAGE_COMPREHENSIVE: 'Comprehensive (OD + TP)',
  PACKAGE: 'Package (OD + TP)',
  COMPREHENSIVE: 'Comprehensive',
  TP_ONLY: 'Third Party (TP) Only',
  THIRD_PARTY_ONLY: 'Third Party (TP) Only',
  STANDALONE_OD: 'Standalone OD',
  SAOD: 'Standalone OD',
  HEALTH: 'Health Insurance',
  LIFE: 'Life Insurance',
};

const PIN_BOX_CENTERS_PX = [963, 993.5, 1024, 1054, 1084.5, 1115];

@Injectable()
export class RenewalNoticePdfService {
  private cachedTemplateBytes: Buffer | null = null;

  constructor(private readonly prisma: PrismaService) {}

  private loadTemplateBytes(): Buffer {
    if (this.cachedTemplateBytes) {
      return this.cachedTemplateBytes;
    }

    const candidates = [
      path.resolve(__dirname, '../../../assets/renewal-notice-template.jpg'),
      path.resolve(process.cwd(), 'src/assets/renewal-notice-template.jpg'),
      path.resolve(
        process.cwd(),
        'apps/api/src/assets/renewal-notice-template.jpg',
      ),
    ];

    for (const candidate of candidates) {
      if (fs.existsSync(candidate)) {
        this.cachedTemplateBytes = fs.readFileSync(candidate);
        return this.cachedTemplateBytes;
      }
    }

    throw new Error(
      'Renewal notice template image (renewal-notice-template.jpg) could not be located.',
    );
  }

  private cleanText(val: unknown): string {
    if (val === null || val === undefined) return '';
    // Keep WinAnsi-safe printable ASCII/Latin-1 range so StandardFonts never throw
    return String(val)
      .replace(/[^\x20-\x7E\xA0-\xFF]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  private formatUserFullName(user?: {
    firstName?: string | null;
    lastName?: string | null;
  } | null): string {
    if (!user) return '';
    return this.cleanText(`${user.firstName || ''} ${user.lastName || ''}`);
  }

  private formatPolicyType(rawType?: string | null, productType?: string | null): string {
    const key = this.cleanText(rawType || productType).toUpperCase();
    if (!key) return '';
    if (POLICY_TYPE_LABELS[key]) return POLICY_TYPE_LABELS[key];
    return key
      .replace(/_/g, ' ')
      .toLowerCase()
      .replace(/\b\w/g, (ch) => ch.toUpperCase());
  }

  private formatDateDmy(dateVal?: Date | string | null): string {
    if (!dateVal) return '';
    const d = dateVal instanceof Date ? dateVal : new Date(dateVal);
    if (Number.isNaN(d.getTime())) return '';
    const day = String(d.getDate()).padStart(2, '0');
    const month = String(d.getMonth() + 1).padStart(2, '0');
    const year = d.getFullYear();
    return `${day}/${month}/${year}`;
  }

  private resolveCustomerMobileNumbers(
    policy: any,
    proposer: Record<string, any>,
  ): string {
    const candidates = [
      policy.customer?.mobile,
      policy.contact?.phone,
      proposer.mobileNumber,
      proposer.phone,
      policy.contact?.alternatePhone,
      proposer.alternateMobileNumber,
      proposer.alternatePhone,
    ];

    const seenKeys = new Set<string>();
    const uniqueNumbers: string[] = [];

    for (const candidate of candidates) {
      const cleaned = this.cleanText(candidate);
      if (!cleaned) continue;
      const digits = cleaned.replace(/\D/g, '');
      const dedupeKey =
        digits.length >= 10 ? digits.slice(-10) : digits || cleaned.toLowerCase();
      if (seenKeys.has(dedupeKey)) continue;
      seenKeys.add(dedupeKey);
      uniqueNumbers.push(cleaned);
      if (uniqueNumbers.length >= 2) break;
    }

    return uniqueNumbers.join(' / ');
  }

  private getEffectiveExpiry(policy: {
    odExpiryDate?: Date | string | null;
    expiryDate?: Date | string | null;
  }): Date | null {
    const od = policy.odExpiryDate ? new Date(policy.odExpiryDate) : null;
    const exp = policy.expiryDate ? new Date(policy.expiryDate) : null;
    const odValid = od && !Number.isNaN(od.getTime());
    const expValid = exp && !Number.isNaN(exp.getTime());
    if (odValid && expValid) {
      return od.getTime() < exp.getTime() ? od : exp;
    }
    if (odValid) return od;
    if (expValid) return exp;
    return null;
  }

  private resolveNoticeData(policy: any): RenewalNoticeData {
    const motorMeta = (policy.motorMetadata as Record<string, any>) || {};
    const quoteMeta = (policy.quotation?.motorMetadata as Record<string, any>) || {};
    const proposer =
      (motorMeta.proposerDetails as Record<string, any>) ||
      (quoteMeta.proposerDetails as Record<string, any>) ||
      {};
    const vehicleDetails =
      (motorMeta.vehicleDetails as Record<string, any>) ||
      (quoteMeta.vehicleDetails as Record<string, any>) ||
      {};

    const customerName =
      this.formatUserFullName(policy.customer) ||
      this.cleanText(proposer.customerName) ||
      this.formatUserFullName(policy.contact) ||
      this.cleanText(policy.contact?.companyName);

    const rawVehicleNumber = this.cleanText(
      policy.vehicle?.registrationNumber ||
        policy.quotation?.registrationNumber ||
        motorMeta.registrationNumber ||
        vehicleDetails.registrationNumber,
    ).toUpperCase();
    const vehicleNumber =
      !rawVehicleNumber ||
      ['N/A', 'NA', 'NEW', 'UNREGISTERED', 'UNREGISTERED/NEW'].includes(
        rawVehicleNumber,
      )
        ? ''
        : rawVehicleNumber;

    const policyType = this.formatPolicyType(
      policy.policyType || policy.quotation?.policyType,
      policy.quotation?.productType,
    );

    const effectiveExpiry = this.getEffectiveExpiry(policy);
    const policyExpiryDate = this.formatDateDmy(effectiveExpiry);

    // Strictly use an actual generated renewal quotation's totalPremium;
    // NEVER fall back to previous policy premiumAmount / actualPremium.
    const validRenewalQuote = Array.isArray(policy.renewalQuotes)
      ? policy.renewalQuotes.find(
          (q: any) =>
            q &&
            !['REJECTED', 'EXPIRED'].includes(
              String(q.status || '').toUpperCase(),
            ) &&
            Number(q.totalPremium || 0) > 0,
        )
      : undefined;
    const renewalPremiumNum = validRenewalQuote
      ? Number(validRenewalQuote.totalPremium)
      : 0;
    const renewalPremium =
      renewalPremiumNum > 0
        ? renewalPremiumNum.toLocaleString('en-IN', {
            maximumFractionDigits: 2,
          })
        : '';

    const relationshipManager =
      this.cleanText(proposer.relationshipManager) ||
      this.formatUserFullName(policy.agent?.user) ||
      this.formatUserFullName(policy.quotation?.agent?.user) ||
      this.formatUserFullName(policy.customer?.primaryAgent?.user) ||
      this.formatUserFullName(policy.renewalTasks?.[0]?.agent);

    const addressLine1 =
      this.cleanText(policy.addressLine1) ||
      this.cleanText(policy.customer?.addressLine1) ||
      this.cleanText(proposer.addressLine1) ||
      this.cleanText(proposer.address) ||
      this.cleanText(proposer.communicationAddress) ||
      this.cleanText((policy.contact as any)?.address);

    const addressLine2 =
      this.cleanText(policy.addressLine2) ||
      this.cleanText(policy.customer?.addressLine2) ||
      this.cleanText(proposer.addressLine2) ||
      this.cleanText(policy.landmark) ||
      this.cleanText(policy.locality);

    const city =
      this.cleanText(policy.city) ||
      this.cleanText(policy.customer?.city) ||
      this.cleanText(proposer.city);
    const state =
      this.cleanText(policy.state) ||
      this.cleanText(policy.customer?.state) ||
      this.cleanText(proposer.state);
    const cityAndState = [city, state].filter(Boolean).join(', ');

    const rawPincode = this.cleanText(
      policy.pincode ||
        policy.customer?.pincode ||
        proposer.pincode ||
        proposer.pinCode,
    );
    const pincode = rawPincode.replace(/\D/g, '').slice(0, 6);
    const mobileNumber = this.resolveCustomerMobileNumbers(policy, proposer);

    return {
      policyNumber:
        this.cleanText(policy.actualPolicyNumber || policy.policyNumber) ||
        policy.id,
      customerName,
      vehicleNumber,
      policyType,
      policyExpiryDate,
      renewalPremium,
      relationshipManager,
      postalAddress: {
        customerName,
        addressLine1,
        addressLine2,
        cityAndState,
        pincode,
        mobileNumber,
      },
    };
  }

  private toPdfX(px: number): number {
    return px * PDF_SCALE;
  }

  private toPdfY(pxFromTop: number): number {
    return (TEMPLATE_HEIGHT_PX - pxFromTop) * PDF_SCALE;
  }

  private drawFittedText(
    page: PDFPage,
    font: PDFFont,
    rawText: string,
    xPx: number,
    yPx: number,
    maxWidthPx: number,
    baseFontSizePt: number,
    minFontSizePt: number,
    color = rgb(0.08, 0.14, 0.28),
  ): void {
    const text = this.cleanText(rawText);
    if (!text) return;

    const maxWidthPt = maxWidthPx * PDF_SCALE;
    let fontSize = baseFontSizePt;

    while (
      fontSize > minFontSizePt &&
      font.widthOfTextAtSize(text, fontSize) > maxWidthPt
    ) {
      fontSize -= 0.3;
    }

    let rendered = text;
    if (font.widthOfTextAtSize(rendered, fontSize) > maxWidthPt) {
      while (
        rendered.length > 1 &&
        font.widthOfTextAtSize(`${rendered}...`, fontSize) > maxWidthPt
      ) {
        rendered = rendered.slice(0, -1).trimEnd();
      }
      rendered = `${rendered}...`;
    }

    page.drawText(rendered, {
      x: this.toPdfX(xPx),
      y: this.toPdfY(yPx),
      size: fontSize,
      font,
      color,
    });
  }

  private wrapAddressIfNeeded(
    font: PDFFont,
    line1: string,
    line2: string,
    fontSizePt: number,
    maxWidthPx: number,
  ): { line1: string; line2: string } {
    if (!line1 || line2) return { line1, line2 };
    const maxWidthPt = maxWidthPx * PDF_SCALE;
    if (font.widthOfTextAtSize(line1, fontSizePt) <= maxWidthPt) {
      return { line1, line2 };
    }

    const words = line1.split(' ');
    let firstPart = '';
    let splitIdx = 0;
    for (let i = 0; i < words.length; i++) {
      const candidate = firstPart ? `${firstPart} ${words[i]}` : words[i];
      if (font.widthOfTextAtSize(candidate, fontSizePt) <= maxWidthPt) {
        firstPart = candidate;
        splitIdx = i + 1;
      } else {
        break;
      }
    }

    if (splitIdx === 0) return { line1, line2 };
    const remainder = words.slice(splitIdx).join(' ');
    return { line1: firstPart, line2: remainder };
  }

  async generateRenewalNoticePdf(
    policyId: string,
    actor: RenewalNoticeActor,
  ): Promise<GeneratedRenewalNoticePdf> {
    const companyId = actor?.companyId || (actor as any)?.organizationId;
    if (!companyId || companyId === 'system') {
      throw new ForbiddenException(
        'Tenant context is required to download renewal notice.',
      );
    }

    const policy = await this.prisma.policy.findFirst({
      where: {
        id: policyId,
        companyId,
        deletedAt: null,
      },
      include: {
        contact: true,
        customer: {
          include: {
            primaryAgent: {
              include: {
                user: { select: { firstName: true, lastName: true } },
              },
            },
          },
        },
        vehicle: true,
        agent: {
          include: {
            user: { select: { firstName: true, lastName: true } },
          },
        },
        quotation: {
          include: {
            agent: {
              include: {
                user: { select: { firstName: true, lastName: true } },
              },
            },
          },
        },
        renewalQuotes: {
          where: {
            deletedAt: null,
            status: { notIn: [QuotationStatus.REJECTED, QuotationStatus.EXPIRED] },
          },
          orderBy: { createdAt: 'desc' },
          take: 5,
        },
        renewalTasks: {
          orderBy: { createdAt: 'desc' },
          take: 1,
          include: {
            agent: { select: { firstName: true, lastName: true } },
          },
        },
      },
    });

    if (!policy) {
      throw new NotFoundException(`Policy '${policyId}' not found`);
    }

    const roles = actor.roles?.length ? actor.roles : [actor.role];
    const isAdminOrBackOffice =
      roles.includes(RoleType.ADMIN) || roles.includes(RoleType.BACK_OFFICE);

    if (!isAdminOrBackOffice) {
      const actorUserId = actor.userId || (actor as any).id;
      const isCreator = policy.createdById === actorUserId;
      const isPolicyAgent = policy.agent?.userId === actorUserId;
      const hasTask =
        Array.isArray(policy.renewalTasks) &&
        policy.renewalTasks.some((t: any) => t.agentId === actorUserId);

      if (!isCreator && !isPolicyAgent && !hasTask) {
        throw new ForbiddenException(
          'You do not have access to download this renewal notice.',
        );
      }
    }

    const data = this.resolveNoticeData(policy);
    const pdfDoc = await PDFDocument.create();
    const page = pdfDoc.addPage([PDF_PAGE_WIDTH, PDF_PAGE_HEIGHT]);

    const templateBytes = this.loadTemplateBytes();
    const templateImage = await pdfDoc.embedJpg(templateBytes);
    page.drawImage(templateImage, {
      x: 0,
      y: 0,
      width: PDF_PAGE_WIDTH,
      height: PDF_PAGE_HEIGHT,
    });

    const fontRegular = await pdfDoc.embedFont(StandardFonts.Helvetica);
    const fontBold = await pdfDoc.embedFont(StandardFonts.HelveticaBold);

    // ── Left Card: CUSTOMER DETAILS ──────────────────────────────────────────
    const detailMaxWidthPx = 122;
    this.drawFittedText(page, fontBold, data.customerName, 665, 220, detailMaxWidthPx, 7.2, 5.2);
    this.drawFittedText(page, fontBold, data.vehicleNumber, 665, 244, detailMaxWidthPx, 7.2, 5.5);
    this.drawFittedText(page, fontRegular, data.policyType, 665, 268, detailMaxWidthPx, 7.0, 5.0);
    this.drawFittedText(page, fontBold, data.policyExpiryDate, 665, 292, detailMaxWidthPx, 7.2, 5.5);
    this.drawFittedText(page, fontBold, data.renewalPremium, 675, 316, 112, 7.2, 5.5);
    this.drawFittedText(page, fontRegular, data.relationshipManager, 665, 340, detailMaxWidthPx, 7.0, 5.0);

    // ── Right Card: Postal Address ("To,") ───────────────────────────────────
    const toMaxWidthPx = 480;
    const wrappedAddress = this.wrapAddressIfNeeded(
      fontRegular,
      data.postalAddress.addressLine1,
      data.postalAddress.addressLine2,
      10,
      toMaxWidthPx,
    );

    this.drawFittedText(page, fontBold, data.postalAddress.customerName, 900, 238, toMaxWidthPx, 10.5, 7.5);
    this.drawFittedText(page, fontRegular, wrappedAddress.line1, 900, 281, toMaxWidthPx, 10.0, 7.0);
    this.drawFittedText(page, fontRegular, wrappedAddress.line2, 900, 326, toMaxWidthPx, 10.0, 7.0);
    this.drawFittedText(page, fontRegular, data.postalAddress.cityAndState, 900, 372, toMaxWidthPx, 10.0, 7.0);

    // 6-Digit PIN Boxes
    const pin = data.postalAddress.pincode;
    for (let i = 0; i < PIN_BOX_CENTERS_PX.length; i++) {
      const digit = pin[i];
      if (!digit) break;
      const pinFontSize = 10.5;
      const digitWidthPt = fontBold.widthOfTextAtSize(digit, pinFontSize);
      page.drawText(digit, {
        x: this.toPdfX(PIN_BOX_CENTERS_PX[i]) - digitWidthPt / 2,
        y: this.toPdfY(421),
        size: pinFontSize,
        font: fontBold,
        color: rgb(0.08, 0.14, 0.28),
      });
    }

    // Customer Mobile Number(s) positioned inside the To box to the right of PIN boxes
    if (data.postalAddress.mobileNumber) {
      this.drawFittedText(
        page,
        fontBold,
        `Mob: ${data.postalAddress.mobileNumber}`,
        1146,
        421,
        228,
        8.2,
        5.5,
      );
    }

    const pdfBytes = await pdfDoc.save();
    const safePolicyNo = data.policyNumber.replace(/[^a-zA-Z0-9_-]/g, '_');

    return {
      fileName: `Renewal-Notice-${safePolicyNo}.pdf`,
      buffer: Buffer.from(pdfBytes),
      data,
    };
  }
}
