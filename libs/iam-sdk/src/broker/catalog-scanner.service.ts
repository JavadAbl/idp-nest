import { Injectable, Logger, type OnApplicationBootstrap } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { REQUIRE_CLAIM_META } from '../require-claim.decorator.js';
import { isValidBareClaim } from '../claims.js';
import { IamBrokerService } from './broker.service.js';

/** A route the scanner extracted — path + the claim its handler requires. */
export interface ScannedRoute {
  path: string;
  claim: string;
  title?: string;
}

/**
 * Catalog scanner (docs/04 Event A): reads @RequireClaim() metadata off
 * every route this service exposes and publishes the derived catalog to
 * the IdP at bootstrap, then every CATALOG_HEARTBEAT_MS as a drift check.
 * Code and catalog can never drift — the decorator IS the catalog entry.
 *
 * The published form is BARE (`controller/action`): this service does not
 * know or send its namespace. The IdP composes the qualified key from the
 * verified client row, so a typo here can misname a controller but can never
 * reach another service's namespace.
 *
 * Route discovery walks the Express router stack (Express 4: server._router,
 * Express 5: app.router), reading our metadata off each layer's handler —
 * framework internals stay out of the public API surface.
 */
@Injectable()
export class CatalogScannerService implements OnApplicationBootstrap {
  private readonly logger = new Logger(CatalogScannerService.name);
  private static readonly CATALOG_HEARTBEAT_MS = 60 * 60 * 1000; // 1h

  constructor(
    private readonly reflector: Reflector,
    private readonly broker: IamBrokerService,
  ) {}

  private scanned: ScannedRoute[] = [];
  private heartbeatTimer?: ReturnType<typeof setInterval>;

  /**
   * Extract routes from a booted HTTP server. Call from the module that
   * owns the app (IamSdkModule passes it in via onApplicationBootstrap).
   */
  extractRoutes(server: import('node:http').Server | import('node:https').Server): ScannedRoute[] {
    const routes: ScannedRoute[] = [];
    const expressApp = (server as unknown as { _events?: { request?: unknown } })._events?.request as
      | { router?: { stack?: unknown[] }; _router?: { stack?: unknown[] } }
      | undefined;
    const stack = expressApp?.router?.stack ?? expressApp?._router?.stack ?? [];
    for (const layer of stack as Array<{
      route?: { path?: string; stack?: Array<{ handle?: unknown }> };
    }>) {
      const path = layer.route?.path;
      const handle = layer.route?.stack?.[0]?.handle;
      if (!path || !handle) continue;
      const meta = this.readClaimMeta(handle);
      if (!meta) continue;
      routes.push({ path, claim: meta.claim, title: meta.title });
    }
    this.scanned = routes;
    return routes;
  }

  /** Read REQUIRE_CLAIM_META off a route handler (typed, isolatedModules-safe). */
  private readClaimMeta(handler: unknown): { claim: string; title?: string } | undefined {
    return Reflect.getMetadata(REQUIRE_CLAIM_META, handler as object) as
      | { claim: string; title?: string }
      | undefined;
  }

  /**
   * Dedupe to a catalog: one entry per distinct BARE claim. A malformed
   * decorator throws at bootstrap — publishing a claim the IdP will reject is
   * worse than failing to start.
   */
  toCatalog(routes: ScannedRoute[] = this.scanned): Array<{ claim: string; title?: string }> {
    const seen = new Map<string, { claim: string; title?: string }>();
    for (const r of routes) {
      if (!isValidBareClaim(r.claim)) {
        throw new Error(
          `@RequireClaim('${r.claim}') on route '${r.path}' is not 'controller/action' — ` +
            `do not prefix the service name; the IdP supplies it`,
        );
      }
      if (!seen.has(r.claim)) seen.set(r.claim, { claim: r.claim, title: r.title ?? r.path });
    }
    return [...seen.values()];
  }

  /** Publish the current catalog (bootstrap + heartbeat drift check). */
  async publish(): Promise<void> {
    const entries = this.toCatalog();
    if (entries.length === 0) return;
    await this.broker.publishCatalogSync(entries);
    this.logger.log(`catalog synced: ${entries.length} claim(s) → IdP`);
  }

  startHeartbeat(): void {
    this.heartbeatTimer ??= setInterval(() => {
      this.publish().catch((err) => this.logger.warn(`heartbeat sync failed: ${err}`));
    }, CatalogScannerService.CATALOG_HEARTBEAT_MS);
    this.heartbeatTimer.unref?.();
  }

  stopHeartbeat(): void {
    if (this.heartbeatTimer) clearInterval(this.heartbeatTimer);
    this.heartbeatTimer = undefined;
  }

  async onApplicationBootstrap(): Promise<void> {
    // Extraction needs the listening server; IamSdkModule triggers it from
    // the app's `listening` hook (server exists only after listen()).
  }
}
