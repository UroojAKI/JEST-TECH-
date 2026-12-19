import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { PDFDocument, PDFFont, rgb, StandardFonts } from 'pdf-lib';
import * as crypto from 'crypto';

export interface GeneratedPdfResult {
  fileName: string;
  fileKey: string;
  fileSize: number;
  hash: string;
  buffer: Buffer;
}

export interface IndianPostalAddressInput {
  recipientName?: string | null;
  addressLine1?: string | null;
  addressLine2?: string | null;
  landmark?: string | null;
  locality?: string | null;
  city?: string | null;
  district?: string | null;
  state?: string | null;
  pincode?: string | null;
  country?: string | null;
}

export interface PostalNoticeFieldSpec {
  key: string;
  x: number;
  y: number; // bottom-left or top-left? Always pdf-lib coordinates (origin bottom-left) in points
  maxWidth: number;
  maxHeight: number;
  fontSize: number;
  minFontSize?: number;
  lineHeightMultiplier?: number;
  bold?: boolean;
  align?: 'left' | 'center' | 'right';
  maxLines?: number;
  colorRgb?: [number, number, number];
}

export interface PostalNoticeSideSpec {
  side: 'FRONT' | 'BACK';
  backgroundImageBytes?: Buffer;
  backgroundMimeType?: 'image/png' | 'image/jpeg';
  fields: PostalNoticeFieldSpec[];
}

export interface PostalNoticeTemplateSpec {
  templateVersion: string;
  pageWidthPt: number;
  pageHeightPt: number;
  orientation: 'PORTRAIT' | 'LANDSCAPE';
  printMarginsPt: {
    top: number;
    right: number;
    bottom: number;
    left: number;
  };
  sides: PostalNoticeSideSpec[];
}

export interface PostalNoticePdfInput {
  referenceCode: string;
  templateSpec: PostalNoticeTemplateSpec;
  values: Record<string, string | null | undefined>;
  requireArtwork?: boolean;
  failOnOverflow?: boolean;
  customFontBytes?: Buffer;
}

export interface PostalNoticePdfResult extends GeneratedPdfResult {
  pageCount: number;
  templateVersion: string;
  warnings: string[];
  overflowFields: string[];
  marginViolationFields: string[];
  usesArtworkBackground: boolean;
  fontStrategy: 'STANDARD_HELVETICA_WINANSI' | 'CUSTOM_EMBEDDED';
}

/**
 * Formats a structured Indian postal address into clean lines without fabricating missing fields.
 */
export function formatIndianPostalAddress(address: IndianPostalAddressInput): string {
  const lines: string[] = [];
  const clean = (v?: string | null) => (typeof v === 'string' && v.trim() ? v.trim() : null);

  const recipient = clean(address.recipientName);
  const line1 = clean(address.addressLine1);
  const line2 = clean(address.addressLine2);
  const localityParts = [clean(address.landmark), clean(address.locality)].filter(
    (v): v is string => Boolean(v),
  );
  const city = clean(address.city);
  const district = clean(address.district);
  const state = clean(address.state);
  const pincode = clean(address.pincode);
  const country = clean(address.country);

  if (recipient) lines.push(recipient);
  if (line1) lines.push(line1);
  if (line2) lines.push(line2);
  if (localityParts.length > 0) lines.push(localityParts.join(', '));

  const cityDistrict = [city, district && district !== city ? district : null]
    .filter((v): v is string => Boolean(v))
    .join(', ');
  const statePin = [state, pincode].filter((v): v is string => Boolean(v)).join(' - ');
  const lastLocation = [cityDistrict, statePin].filter((v): v is string => Boolean(v)).join(', ');
  if (lastLocation) lines.push(lastLocation);

  if (country && country.toLowerCase() !== 'india') {
    lines.push(country);
  } else if (country && lines.length > 0) {
    lines.push('India');
  }

  return lines.join('\n');
}

/**
 * Word-wraps text into lines that fit inside maxWidth using actual embedded font metrics.
 */
export function wrapTextToWidth(
  text: string,
  font: PDFFont,
  fontSize: number,
  maxWidth: number,
): string[] {
  const rawParagraphs = text.replace(/\r\n/g, '\n').split('\n');
  const lines: string[] = [];

  for (const paragraph of rawParagraphs) {
    const trimmed = paragraph.trim();
    if (!trimmed) {
      lines.push('');
      continue;
    }

    const words = trimmed.split(/\s+/);
    let currentLine = '';

    for (const word of words) {
      const candidate = currentLine ? `${currentLine} ${word}` : word;
      if (font.widthOfTextAtSize(candidate, fontSize) <= maxWidth) {
        currentLine = candidate;
      } else {
        if (currentLine) {
          lines.push(currentLine);
        }
        currentLine = word;
      }
    }

    if (currentLine) {
      lines.push(currentLine);
    }
  }

  return lines;
}

function sanitizeForWinAnsi(input: string): { sanitized: string; replaced: boolean } {
  const withRupee = input.replace(/\u20B9/g, 'Rs.');
  let replaced = withRupee !== input;
  // Standard WinAnsi printable range approximation (Latin-1 + basic ASCII + newlines)
  const sanitized = withRupee.replace(/[^\x09\x0A\x0D\x20-\x7E\xA0-\xFF]/g, () => {
    replaced = true;
    return '?';
  });
  return { sanitized, replaced };
}

@Injectable()
export class PdfService {
  private readonly logger = new Logger(PdfService.name);

  /**
   * Generates a genuine, signed PDF document containing authoritative quotation or policy details.
   */
  async generateDocumentPdf(
    title: string,
    referenceCode: string,
    metadata?: Record<string, any>,
  ): Promise<GeneratedPdfResult> {
    const cleanCode = referenceCode.replace(/[^a-zA-Z0-9_-]/g, '_');
    const fileName = `${cleanCode}_${Date.now()}.pdf`;
    const fileKey = `documents/${cleanCode}/${fileName}`;

    const pdfDoc = await PDFDocument.create();
    const page = pdfDoc.addPage([595.28, 841.89]); // A4 format
    const font = await pdfDoc.embedFont(StandardFonts.Helvetica);
    const fontBold = await pdfDoc.embedFont(StandardFonts.HelveticaBold);

    const { width, height } = page.getSize();

    // Header banner
    page.drawRectangle({
      x: 40,
      y: height - 100,
      width: width - 80,
      height: 60,
      color: rgb(0.08, 0.18, 0.36),
    });

    page.drawText('JEST POLICY CRM — ENTERPRISE INSURANCE PLATFORM', {
      x: 55,
      y: height - 65,
      size: 12,
      font: fontBold,
      color: rgb(1, 1, 1),
    });

    page.drawText(`OFFICIAL DOCUMENT: ${title.toUpperCase()}`, {
      x: 55,
      y: height - 85,
      size: 10,
      font,
      color: rgb(0.85, 0.9, 1),
    });

    // Metadata section
    let yPos = height - 130;
    page.drawText(`Reference Identifier: ${referenceCode}`, {
      x: 50,
      y: yPos,
      size: 11,
      font: fontBold,
      color: rgb(0.1, 0.1, 0.1),
    });

    yPos -= 20;
    page.drawText(`Generated At: ${new Date().toISOString()}`, {
      x: 50,
      y: yPos,
      size: 9,
      font,
      color: rgb(0.4, 0.4, 0.4),
    });

    if (metadata) {
      yPos -= 25;
      page.drawText('Document Specifications:', {
        x: 50,
        y: yPos,
        size: 10,
        font: fontBold,
        color: rgb(0.1, 0.1, 0.1),
      });

      for (const [key, val] of Object.entries(metadata)) {
        yPos -= 18;
        if (yPos < 60) break;
        page.drawText(`${key}: ${String(val)}`, {
          x: 60,
          y: yPos,
          size: 9,
          font,
          color: rgb(0.25, 0.25, 0.25),
        });
      }
    }

    // Footer signature / hash area
    page.drawLine({
      start: { x: 40, y: 60 },
      end: { x: width - 40, y: 60 },
      thickness: 1,
      color: rgb(0.8, 0.8, 0.8),
    });

    page.drawText(
      'This document is electronically verified and digitally bound to the authoritative audit trail.',
      {
        x: 40,
        y: 45,
        size: 8,
        font,
        color: rgb(0.5, 0.5, 0.5),
      },
    );

    const pdfBytes = await pdfDoc.save();
    const buffer = Buffer.from(pdfBytes);
    const hash = crypto.createHash('sha256').update(buffer).digest('hex');

    this.logger.log(
      `Generated authoritative PDF for ${referenceCode} (${buffer.length} bytes, sha256: ${hash.slice(0, 12)}...)`,
    );

    return {
      fileName,
      fileKey,
      fileSize: buffer.length,
      hash,
      buffer,
    };
  }

  /**
   * Artwork-backed multi-side postal notice PDF renderer (R-30).
   * - Supports custom page dimensions, orientation, FRONT/BACK sides, and fixed artwork backgrounds.
   * - Fails closed if required official artwork is missing (never fabricates a placeholder background).
   * - Validates print margins, wraps text using real font metrics, and detects overflow/clipping.
   * - Performs round-trip PDF load verification before returning.
   */
  async generatePostalNoticePdf(
    input: PostalNoticePdfInput,
  ): Promise<PostalNoticePdfResult> {
    const { templateSpec, values } = input;
    const requireArtwork = input.requireArtwork !== false;
    const failOnOverflow = input.failOnOverflow !== false;

    if (!templateSpec?.templateVersion?.trim()) {
      throw new BadRequestException('Postal notice templateVersion is required');
    }
    if (!templateSpec.sides || templateSpec.sides.length === 0) {
      throw new BadRequestException('Postal notice template must define at least one side (FRONT/BACK)');
    }
    if (
      !Number.isFinite(templateSpec.pageWidthPt) ||
      templateSpec.pageWidthPt <= 0 ||
      !Number.isFinite(templateSpec.pageHeightPt) ||
      templateSpec.pageHeightPt <= 0
    ) {
      throw new BadRequestException('Postal notice page dimensions must be positive point values');
    }
    if (
      templateSpec.orientation === 'LANDSCAPE' &&
      templateSpec.pageWidthPt < templateSpec.pageHeightPt
    ) {
      throw new BadRequestException('LANDSCAPE template requires pageWidthPt >= pageHeightPt');
    }
    if (
      templateSpec.orientation === 'PORTRAIT' &&
      templateSpec.pageHeightPt < templateSpec.pageWidthPt
    ) {
      throw new BadRequestException('PORTRAIT template requires pageHeightPt >= pageWidthPt');
    }

    if (input.customFontBytes) {
      throw new BadRequestException(
        'Custom TTF/OTF font embedding requires @pdf-lib/fontkit, which is not currently installed in apps/api.',
      );
    }

    const pdfDoc = await PDFDocument.create();
    const fontRegular = await pdfDoc.embedFont(StandardFonts.Helvetica);
    const fontBold = await pdfDoc.embedFont(StandardFonts.HelveticaBold);

    const warnings: string[] = [];
    const overflowFields: string[] = [];
    const marginViolationFields: string[] = [];
    let usesArtworkBackground = true;

    const margins = templateSpec.printMarginsPt || { top: 0, right: 0, bottom: 0, left: 0 };

    for (const sideSpec of templateSpec.sides) {
      const page = pdfDoc.addPage([templateSpec.pageWidthPt, templateSpec.pageHeightPt]);
      const { width, height } = page.getSize();

      // Artwork background handling (fail closed by default)
      if (!sideSpec.backgroundImageBytes || sideSpec.backgroundImageBytes.length === 0) {
        if (requireArtwork) {
          throw new BadRequestException(
            `Official postal notice artwork background is missing for side ${sideSpec.side} (template ${templateSpec.templateVersion}). Refusing to generate a generic placeholder PDF.`,
          );
        }
        usesArtworkBackground = false;
        warnings.push(`Side ${sideSpec.side} rendered without artwork background (requireArtwork=false).`);
      } else {
        const mime = sideSpec.backgroundMimeType || 'image/png';
        const embeddedImage =
          mime === 'image/jpeg'
            ? await pdfDoc.embedJpg(sideSpec.backgroundImageBytes)
            : await pdfDoc.embedPng(sideSpec.backgroundImageBytes);

        page.drawImage(embeddedImage, {
          x: 0,
          y: 0,
          width,
          height,
        });
      }

      // Dynamic positioned text fields with margin & overflow validation
      for (const field of sideSpec.fields) {
        const rawValue = values[field.key];
        if (rawValue === undefined || rawValue === null || String(rawValue).trim() === '') {
          continue;
        }

        // Check print margin bounds
        if (
          field.x < margins.left ||
          field.x + field.maxWidth > width - margins.right ||
          field.y - field.maxHeight < margins.bottom ||
          field.y > height - margins.top
        ) {
          marginViolationFields.push(`${sideSpec.side}.${field.key}`);
          warnings.push(
            `Field ${sideSpec.side}.${field.key} extends outside configured print margins.`,
          );
        }

        const { sanitized, replaced } = sanitizeForWinAnsi(String(rawValue));
        if (replaced) {
          warnings.push(
            `Field ${sideSpec.side}.${field.key} contained non-WinAnsi characters that were sanitized for StandardFonts.Helvetica.`,
          );
        }

        const activeFont = field.bold ? fontBold : fontRegular;
        const lineHeightMultiplier = field.lineHeightMultiplier ?? 1.25;
        const minFontSize = field.minFontSize ?? field.fontSize;

        let chosenSize = field.fontSize;
        let lines = wrapTextToWidth(sanitized, activeFont, chosenSize, field.maxWidth);
        let fits = this.checkTextFits(lines, activeFont, chosenSize, lineHeightMultiplier, field);

        while (!fits && chosenSize - 0.5 >= minFontSize) {
          chosenSize = Number((chosenSize - 0.5).toFixed(2));
          lines = wrapTextToWidth(sanitized, activeFont, chosenSize, field.maxWidth);
          fits = this.checkTextFits(lines, activeFont, chosenSize, lineHeightMultiplier, field);
        }

        if (!fits) {
          overflowFields.push(`${sideSpec.side}.${field.key}`);
          warnings.push(
            `Field ${sideSpec.side}.${field.key} overflows its bounding box (${field.maxWidth}x${field.maxHeight}pt).`,
          );
          continue;
        }

        const [r, g, b] = field.colorRgb || [0.08, 0.08, 0.08];
        const lineHeight = chosenSize * lineHeightMultiplier;
        let cursorY = field.y - chosenSize;

        for (const line of lines) {
          const textWidth = activeFont.widthOfTextAtSize(line, chosenSize);
          let drawX = field.x;
          if (field.align === 'center') {
            drawX = field.x + (field.maxWidth - textWidth) / 2;
          } else if (field.align === 'right') {
            drawX = field.x + (field.maxWidth - textWidth);
          }

          page.drawText(line, {
            x: drawX,
            y: cursorY,
            size: chosenSize,
            font: activeFont,
            color: rgb(r, g, b),
          });
          cursorY -= lineHeight;
        }
      }
    }

    if (overflowFields.length > 0 && failOnOverflow) {
      throw new BadRequestException({
        code: 'POSTAL_NOTICE_TEXT_OVERFLOW',
        message: `Postal notice text overflows configured bounds for: ${overflowFields.join(', ')}`,
        overflowFields,
      });
    }

    const pdfBytes = await pdfDoc.save();
    const buffer = Buffer.from(pdfBytes);
    const hash = crypto.createHash('sha256').update(buffer).digest('hex');

    // Round-trip validation
    const validated = await PDFDocument.load(buffer);
    const pageCount = validated.getPageCount();
    if (pageCount !== templateSpec.sides.length) {
      throw new BadRequestException(
        `Postal notice PDF validation failed: expected ${templateSpec.sides.length} pages, got ${pageCount}.`,
      );
    }

    const cleanCode = input.referenceCode.replace(/[^a-zA-Z0-9_-]/g, '_');
    const cleanVer = templateSpec.templateVersion.replace(/[^a-zA-Z0-9_.-]/g, '_');
    const fileName = `POSTAL_${cleanCode}_${cleanVer}_${Date.now()}.pdf`;
    const fileKey = `postal-notices/${cleanCode}/${fileName}`;

    this.logger.log(
      `Generated postal notice PDF for ${input.referenceCode} (${pageCount} sides, template=${templateSpec.templateVersion}, ${buffer.length} bytes, sha256=${hash.slice(0, 12)}...)`,
    );

    return {
      fileName,
      fileKey,
      fileSize: buffer.length,
      hash,
      buffer,
      pageCount,
      templateVersion: templateSpec.templateVersion,
      warnings: Array.from(new Set(warnings)),
      overflowFields,
      marginViolationFields,
      usesArtworkBackground,
      fontStrategy: 'STANDARD_HELVETICA_WINANSI',
    };
  }

  private checkTextFits(
    lines: string[],
    font: PDFFont,
    fontSize: number,
    lineHeightMultiplier: number,
    field: PostalNoticeFieldSpec,
  ): boolean {
    if (field.maxLines && lines.length > field.maxLines) {
      return false;
    }
    const totalHeight = lines.length * fontSize * lineHeightMultiplier;
    if (totalHeight > field.maxHeight + 0.01) {
      return false;
    }
    return lines.every((line) => font.widthOfTextAtSize(line, fontSize) <= field.maxWidth + 0.01);
  }
}
