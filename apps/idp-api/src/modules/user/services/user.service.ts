import { Injectable, ConflictException, NotFoundException } from '@nestjs/common';
import { UserRepository } from '../repositories/user.repository.js';
import { UsersServiceContract } from '../contracts/user-service.contract.js';
import { User } from '#common/infrastructure/database/generated/prisma/client.js';
import { hashPassword } from '#common/utils/password.js';

/** Local lockout policy mirrors AD: 5 attempts, 15-minute lockout (docs/08). */
const MAX_FAILED_ATTEMPTS = 5;
const LOCKOUT_MS = 15 * 60 * 1000;

@Injectable()
export class UsersService extends UsersServiceContract {
  constructor(private readonly userRep: UserRepository) {
    super();
  }

  /** Canonical user by id with memberships attached — mirrors userGetMany:
   *  the drawer's role-eligibility logic reads `namespaces` off this. */
  async userGetById(id: string): Promise<(User & { namespaces: string[]; namespaceStatuses: Record<string, string> }) | null> {
    const user = await this.userRep.findUnique({ where: { id } });
    if (!user) return null;
    const memberships = await this.userRep.prismaClient.userNamespace.findMany({
      where: { userId: id },
      select: { service: true, status: true },
    });
    return {
      ...user,
      namespaces: memberships.map((m) => m.service).sort(),
      namespaceStatuses: Object.fromEntries(memberships.map((m) => [m.service, m.status])),
    };
  }

  async userFindLocalByUsername(username: string): Promise<User | null> {
    return this.userRep.findUnique({ where: { username } });
  }

  /** User with the local credential included (login path). */
  async userFindLocalByUsernameWithCredential(username: string) {
    return this.userRep.findUnique({ where: { username }, include: { localCredential: true } });
  }

  async userEnsureCanonicalFromAd(identity: {
    externalId: string;
    username: string;
    email?: string;
    displayName?: string;
  }): Promise<User> {
    const existing = await this.userRep.findUnique({
      where: { source_externalId: { source: 'ad', externalId: identity.externalId } },
    });
    if (existing) {
      // Keep profile fresh from AD on every login. A successful bind also
      // proves the AD account is enabled, so clear the sync flag.
      // NB: adSyncedAt is NOT stamped here — it means "observed by a sync
      // run", and only the sync may set it (a JIT-created user must stay out
      // of the vanished-account sweep until a sync has actually seen them).
      const stale =
        existing.email !== identity.email ||
        existing.displayName !== identity.displayName ||
        existing.username !== identity.username ||
        !existing.adEnabled;
      if (!stale) return existing;
      return this.userRep.update({
        where: { id: existing.id },
        data: {
          username: identity.username,
          email: identity.email,
          displayName: identity.displayName,
          adEnabled: true,
        },
      });
    }

    // First AD login for this objectSid — create. A username collision with a
    // local account is a hard error (admin must resolve it).
    const byUsername = await this.userRep.findUnique({ where: { username: identity.username } });
    if (byUsername) {
      throw new ConflictException(
        `username '${identity.username}' already exists as a ${byUsername.source} user`,
      );
    }

    return this.userRep.create({
      data: {
        source: 'ad',
        externalId: identity.externalId,
        username: identity.username,
        email: identity.email,
        displayName: identity.displayName,
        status: 'active',
        adEnabled: true,
      },
    });
  }

  async userCreateLocal(payload: {
    username: string;
    password: string;
    email?: string;
    displayName?: string;
    createdBy: string;
    /** Namespaces to grant atomically at creation; the only writer of the
     *  first membership row is the admin console or a trusted svc client. */
    namespaces?: string[];
    namespacesAssignedBy?: string;
  }): Promise<User> {
    await this.userRep.checkDuplicateBy(
      { where: { username: payload.username } },
      'username',
      payload.username,
    );

    const passwordHash = await hashPassword(payload.password);
    const namespaces = [...new Set((payload.namespaces ?? []).map((s) => s.trim()).filter(Boolean))];
    return this.userRep.create({
      data: {
        source: 'local',
        username: payload.username,
        email: payload.email,
        displayName: payload.displayName,
        status: 'active',
        createdBy: payload.createdBy,
        localCredential: {
          create: { passwordHash },
        },
        ...(namespaces.length > 0
          ? {
              namespaces: {
                create: namespaces.map((service) => ({
                  service,
                  assignedBy: payload.namespacesAssignedBy ?? payload.createdBy,
                })),
              },
            }
          : {}),
      },
    });
  }

  async userChangeLocalPassword(userId: string, newPassword: string): Promise<void> {
    const user = await this.userRep.findAndCheckExistsBy({ where: { id: userId } }, 'id', userId);
    if (user.source !== 'local') {
      throw new ConflictException('password operations exist only for local users (docs/03)');
    }
    const passwordHash = await hashPassword(newPassword);
    await this.userRep.prismaClient.localCredential.update({
      where: { userId },
      data: {
        passwordHash,
        changedAt: new Date(),
        failedAttempts: 0,
        lockedUntil: null,
      },
    });
  }

  /** Trusted-client password change: only local users holding `namespace`
   *  are reachable. Unknown and non-member ids get the same NotFound (no
   *  existence oracle); AD users get 409 (read-only here). */
  async userChangeLocalPasswordForNamespace(
    namespace: string,
    userId: string,
    newPassword: string,
  ): Promise<void> {
    const member = await this.userRep.prismaClient.userNamespace.findUnique({
      where: { userId_service: { userId, service: namespace } },
      include: { user: { select: { id: true, source: true } } },
    });
    if (!member) {
      throw new NotFoundException('user not found');
    }
    if (member.user.source !== 'local') {
      throw new ConflictException('password operations exist only for local users (docs/03)');
    }
    await this.userChangeLocalPassword(userId, newPassword);
  }

  /** Admin full-user edit (console only). Status applies to every source; the
   *  auth gate ANDs it with adEnabled for AD accounts. Profile fields and
   *  password are local-only — AD accounts are managed in the directory. */
  async userAdminUpdate(
    userId: string,
    payload: {
      username?: string;
      email?: string | null;
      displayName?: string | null;
      status?: 'active' | 'disabled';
      password?: string;
    },
    _actor: string,
  ): Promise<User> {
    const user = await this.userRep.findAndCheckExistsBy({ where: { id: userId } }, 'id', userId);

    const wantsProfile =
      payload.username !== undefined || payload.email !== undefined || payload.displayName !== undefined;
    if (user.source !== 'local' && (wantsProfile || payload.password !== undefined)) {
      throw new ConflictException('AD users are read-only here — profile and password are managed in the directory (docs/03)');
    }

    const data: { username?: string; email?: string | null; displayName?: string | null; status?: string } = {};
    if (payload.username !== undefined && payload.username !== user.username) {
      await this.userRep.checkDuplicateBy(
        { where: { username: payload.username } },
        'username',
        payload.username,
      );
      data.username = payload.username;
    }
    if (payload.email !== undefined) data.email = payload.email ?? null;
    if (payload.displayName !== undefined) data.displayName = payload.displayName ?? null;
    if (payload.status !== undefined) data.status = payload.status;

    const updated =
      Object.keys(data).length > 0
        ? await this.userRep.update({ where: { id: userId }, data })
        : user;

    if (payload.password !== undefined) {
      await this.userChangeLocalPassword(userId, payload.password);
    }
    return updated;
  }

  async userRecordLocalFailure(username: string): Promise<'locked' | 'failed' | 'not-found'> {
    const user = await this.userFindLocalByUsernameWithCredential(username);
    if (!user?.localCredential) return 'not-found';

    const cred = user.localCredential;
    const failedAttempts = cred.failedAttempts + 1;
    const lockedUntil =
      failedAttempts >= MAX_FAILED_ATTEMPTS ? new Date(Date.now() + LOCKOUT_MS) : cred.lockedUntil;

    await this.userRep.prismaClient.localCredential.update({
      where: { userId: user.id },
      data: { failedAttempts, lockedUntil },
    });

    return lockedUntil ? 'locked' : 'failed';
  }

  async userResetLocalFailures(userId: string): Promise<void> {
    await this.userRep.prismaClient.localCredential
      .update({ where: { userId }, data: { failedAttempts: 0, lockedUntil: null } })
      .catch(() => undefined); // no credential row for AD users — fine
  }

  async userSetStatus(userId: string, status: 'active' | 'disabled', _actor: string): Promise<void> {
    const user = await this.userRep.findAndCheckExistsBy({ where: { id: userId } }, 'id', userId);
    if (user.status === status) return;
    await this.userRep.update({ where: { id: userId }, data: { status } });
  }

  async userGetMany(query: {
    page?: number;
    pageSize?: number;
    search?: string;
    source?: 'ad' | 'local';
    status?: 'active' | 'disabled';
    }): Promise<{ items: Array<User & { namespaces: string[]; namespaceStatuses: Record<string, string> }>; totalCount: number }> {
    const page = Math.max(query.page ?? 1, 1);
    const pageSize = Math.min(query.pageSize ?? 20, 100);
    const where = {
      ...(query.source ? { source: query.source } : {}),
      ...(query.status ? { status: query.status } : {}),
      ...(query.search
        ? {
            OR: [
              { username: { contains: query.search } },
              { email: { contains: query.search } },
              { displayName: { contains: query.search } },
            ],
          }
        : {}),
    };

    const { items, totalCount } = await this.userRep.findMany({
      // An empty object is equivalent to no filter; keep it simple (and let
      // the repository's count use the same `where`).
      where: Object.keys(where).length > 0 ? where : undefined,
      skip: (page - 1) * pageSize,
      take: pageSize,
      orderBy: { createdAt: 'desc' },
    });
    if (items.length === 0) return { items: [], totalCount };

    // One query for the whole page, then a per-user index — the console
    // needs this list per user (role eligibility, login hints) and the
    // alternative (per-user /namespaces round-trips) would be N of them.
    const memberships = await this.userRep.prismaClient.userNamespace.findMany({
      where: { userId: { in: items.map((u) => u.id) } },
      select: { userId: true, service: true, status: true },
    });
    const byUser = new Map<string, string[]>();
    const statusesByUser = new Map<string, Record<string, string>>();
    for (const m of memberships) {
      const list = byUser.get(m.userId) ?? [];
      list.push(m.service);
      byUser.set(m.userId, list);
      const map = statusesByUser.get(m.userId) ?? {};
      map[m.service] = m.status;
      statusesByUser.set(m.userId, map);
    }
    return {
      items: items.map((u) => ({
        ...u,
        namespaces: (byUser.get(u.id) ?? []).sort(),
        namespaceStatuses: statusesByUser.get(u.id) ?? {},
      })),
      totalCount,
    };
  }
}
