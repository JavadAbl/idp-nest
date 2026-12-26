import { Injectable, Logger } from '@nestjs/common';
import { PrismaProvider } from '#common/infrastructure/database/prisma.provider.js';
import { AlertDispatcherService } from './alert-dispatcher.service.js';

export type SecurityEventType =
  | 'login_failed'
  | 'login_locked'
  | 'login_succeeded'
  | 'session_revoked'
  | 'backchannel_logout'
  | 'group_rules_applied'
  | 'token_family_revoked'
  | 'ad_sync_completed'
  | 'ad_sync_failed'
  | 'token_settings_updated'
  | 'token_settings_reset'
  | 'logout_settings_updated';

export interface RecordSecurityEventInput {
  type: SecurityEventType;
  userId?: string;
  username?: string;
  ip?: string;
  detail?: Record<string, unknown>;
}

/**
 * Append-only security audit trail (docs/09 Phase 4): login failures and
 * lockouts, session revocations, back-channel logout deliveries, group-rule
 * syncs. Read surface: GET /api/security/events (AdminGuard).
 * "The audit trail shows the whole story."
 */
@Injectable()
export class SecurityEventService {
  private readonly logger = new Logger(SecurityEventService.name);

  constructor(
    private readonly prisma: PrismaProvider,
    private readonly alerts: AlertDispatcherService,
  ) {}

  async record(input: RecordSecurityEventInput): Promise<void> {
    try {
      await this.prisma.securityEvent.create({
        data: {
          type: input.type,
          userId: input.userId,
          username: input.username,
          ip: input.ip,
          detail: JSON.stringify(input.detail ?? {}),
        },
      });
      // Alert-worthy types page ops (docs/09) — outside the try: an alert
      // failure must not matter either.
      this.alerts.onSecurityEvent(input);
    } catch (err) {
      // Auditing must never break the request it observes.
      this.logger.error(`failed to record security event: ${String(err)}`);
    }
  }

  async list(filter: { type?: string; userId?: string; limit?: number }) {
    const limit = Math.min(Math.max(filter.limit ?? 100, 1), 500);
    return this.prisma.securityEvent.findMany({
      where: {
        ...(filter.type ? { type: filter.type } : {}),
        ...(filter.userId ? { userId: filter.userId } : {}),
      },
      orderBy: { createdAt: 'desc' },
      take: limit,
    });
  }
}
