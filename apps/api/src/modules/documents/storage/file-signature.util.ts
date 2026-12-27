import { BadRequestException } from '@nestjs/common';

const PDF_MAGIC = Buffer.from([0x25, 0x50, 0x44, 0x46, 0x2d]); // %PDF-
const JPEG_MAGIC = Buffer.from([0xff, 0xd8, 0xff]);
const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const GIF87_MAGIC = Buffer.from('GIF87a', 'ascii');
const GIF89_MAGIC = Buffer.from('GIF89a', 'ascii');
const OLE2_MAGIC = Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);
const ZIP_MAGICS = [
  Buffer.from([0x50, 0x4b, 0x03, 0x04]),
  Buffer.from([0x50, 0x4b, 0x05, 0x06]),
  Buffer.from([0x50, 0x4b, 0x07, 0x08]),
];

function startsWith(buf: Buffer, prefix: Buffer): boolean {
  if (buf.length < prefix.length) return false;
  return buf.subarray(0, prefix.length).equals(prefix);
}

/**
 * Verifies actual file magic bytes against the client-declared MIME type (F-08).
 * Throws BadRequestException when content does not match the claimed type.
 */
export function validateFileSignature(buffer: Buffer | undefined, mimeType: string): void {
  if (!buffer || buffer.length === 0) {
    throw new BadRequestException('Uploaded file is empty');
  }

  let valid = false;
  switch (mimeType) {
    case 'application/pdf':
      valid = startsWith(buffer, PDF_MAGIC);
      break;
    case 'image/jpeg':
    case 'image/jpg':
      valid = startsWith(buffer, JPEG_MAGIC);
      break;
    case 'image/png':
      valid = startsWith(buffer, PNG_MAGIC);
      break;
    case 'image/gif':
      valid = startsWith(buffer, GIF87_MAGIC) || startsWith(buffer, GIF89_MAGIC);
      break;
    case 'application/msword':
    case 'application/vnd.ms-excel':
      valid = startsWith(buffer, OLE2_MAGIC);
      break;
    case 'application/vnd.openxmlformats-officedocument.wordprocessingml.document':
    case 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet':
      valid = ZIP_MAGICS.some((sig) => startsWith(buffer, sig));
      break;
    default:
      valid = false;
  }

  if (!valid) {
    throw new BadRequestException(
      `File content signature does not match declared MIME type (${mimeType}).`,
    );
  }
}
