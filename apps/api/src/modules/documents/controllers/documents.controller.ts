import {
  Controller,
  Get,
  Post,
  Delete,
  Param,
  Body,
  UseGuards,
  UseInterceptors,
  UploadedFile,
  Res,
  Ip,
  HttpStatus,
  BadRequestException,
  PayloadTooLargeException,
  ParseUUIDPipe,
  Query,
} from '@nestjs/common';
import { ApiBearerAuth, ApiConsumes, ApiTags } from '@nestjs/swagger';
import { PaginationDto } from '../../../common/pagination/pagination.dto';
import { FileInterceptor } from '@nestjs/platform-express';
import * as path from 'path';
import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard';
import { CurrentUser } from '../../auth/decorators/current-user.decorator';
import type { RequestUser } from '../../auth/decorators/current-user.decorator';
import { RolesGuard } from '../../auth/guards/roles.guard';
import { Roles } from '../../auth/decorators/roles.decorator';
import { RoleType } from '@prisma/client';
import { DocumentService } from '../services/document.service';
import { validateFileSignature } from '../storage/file-signature.util';
import {
  DocumentVerificationService,
  VerifyDocumentDto,
} from '../services/document-verification.service';
import type { Response } from 'express';

const MAX_DOWNLOAD_BYTES = 25 * 1024 * 1024; // 25 MB memory safety cap (F-09)

const ALLOWED_MIME_TYPES = [
  'application/pdf',
  'image/jpeg',
  'image/jpg',
  'image/png',
  'image/gif',
  'application/msword',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.ms-excel',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
];
const fileInterceptorOptions = {
  limits: { fileSize: 10 * 1024 * 1024 },
  fileFilter: (
    _req: any,
    file: Express.Multer.File,
    cb: (error: Error | null, acceptFile: boolean) => void,
  ) => {
    if (!ALLOWED_MIME_TYPES.includes(file.mimetype))
      return cb(
        new BadRequestException(`File type ${file.mimetype} is not allowed`),
        false,
      );
    cb(null, true);
  },
};

@ApiTags('Documents')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(RoleType.ADMIN, RoleType.BACK_OFFICE, RoleType.AGENT)
@Controller('documents')
export class DocumentsController {
  constructor(
    private readonly documentService: DocumentService,
    private readonly documentVerificationService: DocumentVerificationService,
  ) {}
  @Get() async getAllDocuments(
    @Query() pagination: PaginationDto,
    @CurrentUser() user: RequestUser,
  ) {
    return this.documentService.findAll(pagination, user);
  }
  @Post('upload')
  @ApiConsumes('multipart/form-data')
  @UseInterceptors(FileInterceptor('file', fileInterceptorOptions))
  async uploadDocument(
    @UploadedFile() file: Express.Multer.File,
    @Body('name') name: string | undefined,
    @Body('entityType') entityType: string,
    @Body('entityId', ParseUUIDPipe) entityId: string,
    @Body('category') category: string,
    @Body('expiryDate') expiryDate: string,
    @Body('tags') tags: string,
    @CurrentUser() user: RequestUser,
    @Ip() ipAddress: string,
  ) {
    if (!file) throw new BadRequestException('No file provided');
    validateFileSignature(file.buffer, file.mimetype);
    const validEntityTypes = [
      'ACCOUNT',
      'LEAD',
      'POLICY',
      'QUOTATION',
      'CLAIM',
      'ENDORSEMENT',
      'CONTACT',
      'CUSTOMER',
      'INSPECTION',
      'LIFE_QUOTATION_CASE',
      'HEALTH_QUOTATION_CASE',
      'LOAN_CASE',
      'LOAN_OFFER',
    ];
    if (!entityType || !validEntityTypes.includes(entityType))
      throw new BadRequestException(
        `Invalid entityType. Must be one of: ${validEntityTypes.join(', ')}`,
      );
    const parsedTags = tags
      ? tags
          .split(',')
          .map((t) => t.trim())
          .filter(Boolean)
      : [];
    const parsedExpiry = expiryDate ? new Date(expiryDate) : undefined;
    if (parsedExpiry && Number.isNaN(parsedExpiry.getTime()))
      throw new BadRequestException('Invalid expiryDate');
    return this.documentService.uploadDocument({
      file,
      name: name?.trim() || file.originalname || 'Document',
      entityType,
      entityId,
      uploadedById: user!.id,
      category,
      expiryDate: parsedExpiry,
      tags: parsedTags,
      ipAddress,
      actor: user,
    });
  }
  @Post(':id/replace')
  @ApiConsumes('multipart/form-data')
  @UseInterceptors(FileInterceptor('file', fileInterceptorOptions))
  async replaceDocument(
    @Param('id', ParseUUIDPipe) id: string,
    @UploadedFile() file: Express.Multer.File,
    @CurrentUser() user: RequestUser,
    @Ip() ipAddress: string,
  ) {
    if (!file) throw new BadRequestException('No file provided');
    validateFileSignature(file.buffer, file.mimetype);
    return this.documentService.replaceDocument(
      id,
      file,
      user.id,
      ipAddress,
      user,
    );
  }
  @Get('entity/:entityType/:entityId')
  async getEntityDocuments(
    @Param('entityType') entityType: string,
    @Param('entityId', ParseUUIDPipe) entityId: string,
    @Query() pagination: PaginationDto,
    @CurrentUser() user: RequestUser,
  ) {
    const validEntityTypes = [
      'ACCOUNT',
      'LEAD',
      'POLICY',
      'QUOTATION',
      'CLAIM',
      'ENDORSEMENT',
      'CONTACT',
      'CUSTOMER',
      'LIFE_QUOTATION_CASE',
      'HEALTH_QUOTATION_CASE',
      'LOAN_CASE',
      'LOAN_OFFER',
    ];
    if (!validEntityTypes.includes(entityType))
      throw new BadRequestException(
        `Invalid entityType. Must be one of: ${validEntityTypes.join(', ')}`,
      );
    return this.documentService.getEntityDocuments(
      entityType,
      entityId,
      pagination,
      user,
    );
  }
  @Get(':id') async getDocumentDetails(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: RequestUser,
  ) {
    return this.documentService.getDocumentDetails(id, user);
  }
  @Delete(':id') async deleteDocument(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: RequestUser,
    @Ip() ipAddress: string,
  ) {
    await this.documentService.softDeleteDocument(id, user.id, ipAddress, user);
    return { success: true, message: 'Document soft-deleted' };
  }
  @Post(':id/restore') async restoreDocument(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: RequestUser,
    @Ip() ipAddress: string,
  ) {
    await this.documentService.restoreDocument(id, user.id, ipAddress, user);
    return { success: true, message: 'Document restored' };
  }
  @Get(':id/history') async getDocumentHistory(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: RequestUser,
  ) {
    return this.documentService.getAccessLogs(id, user);
  }
  @Get(':id/download') async downloadDocument(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: RequestUser,
    @Ip() ipAddress: string,
    @Res() res: Response,
  ) {
    const { fileBuffer, originalFileName, mimeType } =
      await this.documentService.downloadDocument(id, user.id, ipAddress, user);
    // F-09 FIX: Bound buffered downloads and prevent MIME sniffing / shared caching.
    if (fileBuffer.length > MAX_DOWNLOAD_BYTES) {
      throw new PayloadTooLargeException(
        `Document exceeds maximum inline download size (${MAX_DOWNLOAD_BYTES} bytes).`,
      );
    }
    const safe = path
      .basename(originalFileName)
      .replace(/[^\w\s.\-]/g, '_')
      .substring(0, 255);
    res.setHeader('Content-Type', mimeType);
    res.setHeader('Content-Length', String(fileBuffer.length));
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('Content-Disposition', `attachment; filename="${safe}"`);
    res.status(HttpStatus.OK).send(fileBuffer);
  }
  @Post(':id/review')
  @Roles(RoleType.ADMIN, RoleType.BACK_OFFICE)
  async startReview(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: RequestUser,
    @Ip() ipAddress: string,
  ) {
    return this.documentVerificationService.startReview(
      id,
      user.id,
      ipAddress,
      user,
    );
  }

  @Post(':id/verify')
  @Roles(RoleType.ADMIN, RoleType.BACK_OFFICE)
  async verifyDocument(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: VerifyDocumentDto,
    @CurrentUser() user: RequestUser,
    @Ip() ipAddress: string,
  ) {
    return this.documentVerificationService.submitVerification(
      id,
      dto,
      user.id,
      ipAddress,
      user,
    );
  }
  @Get(':id/verification') async getVerificationStatus(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: RequestUser,
  ) {
    await this.documentService.getDocumentDetails(id, user);
    return this.documentVerificationService.getVerificationStatus(id);
  }
}
