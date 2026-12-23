import { Injectable } from '@nestjs/common';
import { UserStatus } from '@prisma/client';
import { PrismaService } from '../../../database/prisma.service';

@Injectable()
export class AuthorizationVersionService {
  constructor(private readonly prisma: PrismaService) {}

  async checkVersion(userId: string, tokenVersion: number): Promise<boolean> {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { authVersion: true, status: true },
    });

    if (!user || user.status !== UserStatus.ACTIVE) {
      return false;
    }

    return tokenVersion === user.authVersion;
  }
}
