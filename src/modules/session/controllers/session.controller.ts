import { Controller, Get, Post, Param, HttpCode, HttpStatus } from '@nestjs/common';
import { ApiTags, ApiOperation } from '@nestjs/swagger';
import { SessionRegistryService } from '../services/session-registry.service.js';
import { UseGuards } from '@nestjs/common';
import { AdminGuard, ADMIN_CLAIMS } from '#common/guards/admin.guard.js';
import { RequireAdminClaim } from '#common/guards/require-admin-claim.decorator.js';
import { PrismaProvider } from '#common/infrastructure/database/prisma.provider.js';

/**
 * Admin session surface (docs/05, docs/09 Phase 4): who's online — with IP,
 * device, clients and last activity — plus per-session and "everywhere"
 * force logout.
 */
@ApiTags('Sessions')
@UseGuards(AdminGuard)
@RequireAdminClaim(ADMIN_CLAIMS.sessions)
@Controller('sessions')
export class SessionController {
  constructor(
    private readonly registry: SessionRegistryService,
    private readonly prisma: PrismaProvider,
  ) {}

  @Get()
  @ApiOperation({ summary: 'Active sessions (optionally per user) — enriched with user + device' })
  async sessionGetActive() {
    const sessions = await this.registry.sessionGetActive();
    const users = await this.prisma.user.findMany({
      where: { id: { in: [...new Set(sessions.map((s) => s.userId))] } },
      select: { id: true, username: true, displayName: true, email: true },
    });
    const byId = new Map(users.map((u) => [u.id, u]));
    return sessions.map((s) => ({
      ...s,
      user: byId.get(s.userId) ?? null,
      device: describeDevice(s.userAgent),
    }));
  }

  @Get('online')
  @ApiOperation({ summary: "Who's online — active sessions grouped by user" })
  async online() {
    const sessions = await this.registry.sessionGetActive();
    const users = await this.prisma.user.findMany({
      where: { id: { in: [...new Set(sessions.map((s) => s.userId))] } },
      select: { id: true, username: true, displayName: true },
    });
    const byId = new Map(users.map((u) => [u.id, u]));

    const grouped = new Map<string, typeof sessions>();
    for (const s of sessions) {
      grouped.set(s.userId, [...(grouped.get(s.userId) ?? []), s]);
    }
    return [...grouped.entries()].map(([userId, userSessions]) => ({
      userId,
      username: byId.get(userId)?.username ?? null,
      displayName: byId.get(userId)?.displayName ?? null,
      sessionCount: userSessions.length,
      lastActivityAt: userSessions
        .map((s) => s.lastRefreshAt)
        .reduce((a, b) => (a > b ? a : b)),
      sessions: userSessions.map((s) => ({ ...s, device: describeDevice(s.userAgent) })),
    }));
  }

  @Post(':sessionId/revoke')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Force logout a session' })
  async sessionRevoke(@Param('sessionId') sessionId: string): Promise<void> {
    await this.registry.sessionRevoke(sessionId, 'admin-api');
  }

  @Post('users/:userId/revoke-all')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: "Force logout all of a user's sessions (everywhere)" })
  async sessionRevokeAll(@Param('userId') userId: string): Promise<void> {
    await this.registry.sessionRevokeAllForUser(userId, 'admin-api');
  }
}

/** Minimal user-agent → { browser, os } for the admin view (no UA lib). */
function describeDevice(ua?: string | null): { browser: string; os: string } | null {
  if (!ua) return null;
  const browser = /Edg\//.test(ua)
    ? 'Edge'
    : /OPR\//.test(ua)
      ? 'Opera'
      : /Chrome\//.test(ua)
        ? 'Chrome'
        : /Safari\//.test(ua)
          ? 'Safari'
          : /Firefox\//.test(ua)
            ? 'Firefox'
            : 'Unknown';
  const os = /Windows/.test(ua)
    ? 'Windows'
    : /Mac OS X/.test(ua)
      ? 'macOS'
      : /Android/.test(ua)
        ? 'Android'
        : /iPhone|iPad/.test(ua)
          ? 'iOS'
          : /Linux/.test(ua)
            ? 'Linux'
            : 'Unknown';
  return { browser, os };
}
