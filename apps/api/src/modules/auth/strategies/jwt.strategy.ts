import { Inject, Injectable, Optional, UnauthorizedException } from '@nestjs/common';
import { PassportStrategy } from '@nestjs/passport';
import { ConfigurationService } from '../../platform/configuration/configuration.service';
import {
  CACHE_PROVIDER_TOKEN,
  ICacheProvider,
} from '../../platform/cache/cache.provider';
import { ExtractJwt, Strategy } from 'passport-jwt';
import { Request } from 'express';
import { ActorContext } from '../../../common/interfaces/actor-context.interface';
import { RoleType, UserStatus } from '@prisma/client';
import { resolvePermittedWorkspaces } from '../../../common/guards/workspace-access.guard';
import { PrismaService } from '../../../database/prisma.service';

const cookieExtractor = (req: Request) => {
  let token = null;
  if (req && req.cookies) {
    token = req.cookies['access_token'];
  }
  return token;
};

@Injectable()
export class JwtStrategy extends PassportStrategy(Strategy) {
  constructor(
    config: ConfigurationService,
    private readonly prisma: PrismaService,
    @Optional()
    @Inject(CACHE_PROVIDER_TOKEN)
    private readonly cache?: ICacheProvider,
  ) {
    super({
      jwtFromRequest: ExtractJwt.fromExtractors([
        cookieExtractor,
        ExtractJwt.fromAuthHeaderAsBearerToken(),
      ]),
      ignoreExpiration: false,
      secretOrKey: config.jwtSecret,
    });
  }

  async validate(payload: {
    sub: string;
    email: string;
    role: string;
    roles?: string[];
    permissions?: string[];
    organizationId?: string;
    companyId?: string;
    branchId?: string;
    branchCode?: string;
    departmentId?: string;
    teamId?: string;
    firstName?: string;
    lastName?: string;
    status?: UserStatus;
    authVersion?: number;
  }): Promise<ActorContext> {
    if (!payload.sub) {
      throw new UnauthorizedException('Invalid token claims');
    }

    const actorCacheKey =
      payload.authVersion !== undefined
        ? `auth:actor:${payload.sub}:${payload.authVersion}`
        : null;

    if (actorCacheKey && this.cache) {
      const cachedActor = await this.cache.get<ActorContext>(actorCacheKey);
      if (cachedActor && cachedActor.status === UserStatus.ACTIVE) {
        return cachedActor;
      }
    }

    // JWT proves possession of session token; current authorization state
    // is loaded from the database so role/status/tenant changes take effect immediately.
    const user = await this.prisma.user.findUnique({
      where: { id: payload.sub },
      select: {
        id: true,
        email: true,
        firstName: true,
        lastName: true,
        status: true,
        authVersion: true,
        companyId: true,
        updatedAt: true,
        teamId: true,
        departmentId: true,
        branchId: true,
        workspacePreference: {
          select: {
            favoriteWidgets: true,
          },
        },
        role: {
          select: {
            type: true,
            code: true,
            permissions: {
              select: {
                permission: { select: { code: true } },
              },
            },
          },
        },
        agentProfile: {
          select: {
            id: true,
            externalCodes: {
              where: { status: 'ACTIVE', verificationStatus: 'VERIFIED' },
              orderBy: [{ isPrimary: 'desc' }, { codeSystem: 'asc' }],
              select: { externalCode: true },
            },
          },
        },
        branch: {
          select: {
            code: true,
            zone: {
              select: {
                region: {
                  select: {
                    company: { select: { id: true } },
                  },
                },
              },
            },
          },
        },
      },
    });

    if (!user) {
      throw new UnauthorizedException('User account no longer exists');
    }

    if (user.status !== UserStatus.ACTIVE) {
      throw new UnauthorizedException(
        `User account is ${user.status.toLowerCase()}`,
      );
    }

    // Strict authVersion exact matching
    if (
      payload.authVersion === undefined ||
      payload.authVersion !== user.authVersion
    ) {
      throw new UnauthorizedException(
        'Session invalidated: credentials, roles, or permissions modified',
      );
    }

    if (!user.role?.type) {
      throw new UnauthorizedException('User role is not configured');
    }

    const primaryRole = user.role.type;

    const companyId =
      user.companyId ||
      user.branch?.zone?.region?.company?.id ||
      payload.companyId ||
      payload.organizationId;

    if (!companyId) {
      throw new UnauthorizedException(
        'Missing organization context — access denied.',
      );
    }

    const rawWidgets = (user.workspacePreference?.favoriteWidgets as any) || {};
    const overrides = rawWidgets.permissionOverrides;
    const granted: string[] = Array.isArray(overrides?.granted) ? overrides.granted : [];
    const revoked: string[] = Array.isArray(overrides?.revoked) ? overrides.revoked : [];

    const basePermissions =
      user.role?.permissions
        ?.map((entry) => entry.permission.code)
        .filter(Boolean) || [];

    const permissions = Array.from(new Set([...basePermissions, ...granted]))
      .filter((p) => !revoked.includes(p));

    const isPlatformAdmin =
      permissions.includes('*') ||
      permissions.includes('PLATFORM_SUPER_ADMIN') ||
      permissions.includes('platform:super-admin') ||
      user.role?.code === 'PLATFORM_SUPER_ADMIN' ||
      user.role?.code === 'SUPER_ADMIN';

    const actor: ActorContext = {
      userId: user.id,
      email: user.email,
      firstName: user.firstName,
      lastName: user.lastName,
      organizationId: companyId,
      companyId,
      agentId: user.agentProfile?.id || undefined,
      agentCode: user.agentProfile?.externalCodes[0]?.externalCode || undefined,
      branchId: user.branchId || undefined,
      branchCode: user.branch?.code || undefined,
      departmentId: user.departmentId || undefined,
      teamId: user.teamId || undefined,
      role: primaryRole,
      roles: [primaryRole],
      permissions,
      workspaces: [],
      status: user.status,
      isPlatformAdmin,
    };

    actor.workspaces = resolvePermittedWorkspaces(actor);
    if (actorCacheKey && this.cache) {
      await this.cache.set(actorCacheKey, actor, 30);
    }
    return actor;
  }
}
