import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { SecurityEventType, RecordSecurityEventInput } from './security-event.service.js';
import { Configs } from '#common/config/config.type.js';

/**
 * Alert dispatch (docs/09 Phase 4: "alerts for reuse-detection, lockouts,
 * broker violations"). Single funnel: SecurityEventService hands every
 * recorded event here; alert-worthy types fan out to
 *  - the structured warn log (always), and
 *  - IAM_ALERT_WEBHOOK (POST JSON) when configured — the ops channel
 *    (Slack/mattermost/whatever) subscribes there, the IdP stays decoupled.
 *
 * Delivery is fire-and-forget: an unreachable webhook must never delay or
 * fail the security flow being alerted about.
 */

/** Event types that page someone. Tune here, not at call sites. */
const ALERT_TYPES: ReadonlySet<SecurityEventType> = new Set([
  'login_locked', // brute-force lockout tripped
  'token_family_revoked', // refresh-token replay — someone is reusing a rotated token
]);

/** Broker violations are recorded by the SDK on services, not here — the
 * IdP-side funnel also watches backchannel failures (delivery=false). */

export interface AlertPayload {
  alert: string;
  type: SecurityEventType;
  username?: string;
  ip?: string;
  detail: Record<string, unknown>;
  at: string;
}

@Injectable()
export class AlertDispatcherService {
  private readonly logger = new Logger(AlertDispatcherService.name);

  constructor(private readonly configService: ConfigService<Configs>) {}

  /** Called by SecurityEventService.record for every event. */
  onSecurityEvent(input: RecordSecurityEventInput): void {
    const worthAlerting =
      ALERT_TYPES.has(input.type) ||
      (input.type === 'backchannel_logout' && input.detail?.['delivered'] === false);
    if (!worthAlerting) return;

    const payload: AlertPayload = {
      alert:
        input.type === 'login_locked'
          ? 'login lockout tripped'
          : input.type === 'token_family_revoked'
            ? 'refresh-token replay — grant family revoked'
            : 'back-channel logout delivery failed',
      type: input.type,
      username: input.username,
      ip: input.ip,
      detail: input.detail ?? {},
      at: new Date().toISOString(),
    };

    // Always visible in the structured log (collected like every other log).
    this.logger.warn(`SECURITY ALERT: ${payload.alert} user=${payload.username ?? '-'} ip=${payload.ip ?? '-'} detail=${JSON.stringify(payload.detail)}`);

    const webhook = process.env.IAM_ALERT_WEBHOOK;
    if (webhook) {
      void fetch(webhook, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(3_000),
      }).catch((err) =>
        this.logger.error(`alert webhook delivery failed: ${String(err).slice(0, 120)}`),
      );
    }
  }
}
