import { Controller, Get } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';

/**
 * Liveness probe for the deployment layer (docs/12): docker-compose
 * healthcheck and any future orchestrator hit GET /api/health.
 *
 * Deliberately NO database/broker round-trip: those have their own
 * container healthchecks in compose. If this route answers, the Nest
 * bootstrap finished and config validation passed — that is what "the
 * IdP process is alive" means for restart decisions.
 */
@ApiTags('Health')
@Controller('health')
export class HealthController {
  @Get()
  @ApiOperation({ summary: 'Liveness probe (no auth, no side-effect checks)' })
  health(): { status: 'ok'; uptime: number } {
    return { status: 'ok', uptime: Math.floor(process.uptime()) };
  }
}
