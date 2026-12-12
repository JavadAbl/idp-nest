import {
  CanActivate,
  ExecutionContext,
  Injectable,
  Logger,
  UnauthorizedException,
} from '@nestjs/common';
import type { Request } from 'express';
import { timingSafeEqual } from 'node:crypto';
import { PrismaProvider } from '#common/infrastructure/database/prisma.provider.js';

/**
 * Service auth for the /svc REST surface: HTTP Basic `clientId:clientSecret`
 * — the same credential pair the OIDC token endpoint accepts as
 * client_secret_basic. On success the OidcClient row is attached as
 * `req.service`; handlers derive the namespace from THAT row, never from
 * client input (the broker's rule: the row is the authority on namespace).
 *
 * The secret comparison is constant-time. The secret column stores the
 * value the token endpoint also sees (plaintext shared-secret model this
 * IdP already uses for client_secret_basic); nothing new is introduced
 * here — same trust, same transport requirement (TLS).
 */
@Injectable()
export class ServiceAuthGuard implements CanActivate {
  private readonly logger = new Logger(ServiceAuthGuard.name);

  constructor(private readonly prisma: PrismaProvider) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest<
      Request & { service?: { id: string; clientId: string; serviceNamespace: string; trusted: boolean } }
    >();
    const header = req.headers.authorization;
    if (typeof header !== 'string' || !/^Basic /i.test(header)) {
      throw new UnauthorizedException('missing Basic credentials');
    }

    let clientId = '';
    let clientSecret = '';
    try {
      const decoded = Buffer.from(header.slice(6).trim(), 'base64').toString('utf8');
      const sep = decoded.indexOf(':');
      clientId = sep === -1 ? '' : decoded.slice(0, sep);
      clientSecret = sep === -1 ? '' : decoded.slice(sep + 1);
    } catch {
      throw new UnauthorizedException('malformed Basic credentials');
    }
    if (!clientId || !clientSecret) {
      throw new UnauthorizedException('malformed Basic credentials');
    }

    const client = await this.prisma.oidcClient.findUnique({ where: { clientId } });
    if (!client || !this.same(clientSecret, client.clientSecret)) {
      // One log line per failure — enough to audit, not enough to flood.
      this.logger.warn(`svc auth failed for client '${clientId}'`);
      throw new UnauthorizedException('invalid client credentials');
    }

    req.service = {
      id: client.id,
      clientId: client.clientId,
      serviceNamespace: client.serviceNamespace,
      // Console-granted trust: gates the claims WRITE route (read routes
      // stay open to every registered client).
      trusted: client.trusted,
    };
    return true;
  }

  /** Constant-time string compare (lengths are public — the digest isn't). */
  private same(a: string, b: string): boolean {
    const da = Buffer.from(a);
    const db = Buffer.from(b);
    if (da.length !== db.length) {
      timingSafeEqual(da, da); // burn a comparison either way
      return false;
    }
    return timingSafeEqual(da, db);
  }
}
