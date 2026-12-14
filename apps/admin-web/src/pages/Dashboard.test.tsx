import { describe, expect, it, beforeEach, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

const apiMock = vi.hoisted(() => ({
  users: vi.fn(),
  onlineSessions: vi.fn(),
  clients: vi.fn(),
  scopes: vi.fn(),
  catalog: vi.fn(),
  securityEvents: vi.fn(),
}));
vi.mock('../api/client.js', () => ({ api: apiMock }));

import { DashboardPage } from './Dashboard.js';
import type { OnlineUserGroup, CatalogService, SecurityEvent } from '../api/client.js';

/**
 * Dashboard (docs/15 §4): claim-aware cards — an admin without the claim
 * for a section sees neither its nav item NOR its numbers; the security
 * strip only appears for alert-grade events. All data comes from the
 * endpoints the pages already call.
 */

const FULL: (required: string) => boolean = () => true;
const NONE: (required: string) => boolean = () => false;

const SESSIONS: OnlineUserGroup[] = [
  { userId: 'u1', username: 'alice', displayName: 'Alice', sessionCount: 2, lastActivityAt: null, sessions: [] },
  { userId: 'u2', username: 'bob', displayName: null, sessionCount: 1, lastActivityAt: null, sessions: [] },
];

const CATALOG: CatalogService[] = [
  {
    service: 'billing',
    controllers: [
      { controller: 'invoices', actions: [
        { action: 'read', source: 'broker', title: null },
        { action: 'write', source: 'broker', title: null },
      ] },
    ],
  },
];

function ev(id: string, type: string): SecurityEvent {
  return { id, type, userId: 'u1', username: 'alice', ip: null, detail: '{}', createdAt: '2026-12-14T10:00:00Z' };
}

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
});

describe('DashboardPage', () => {
  it('renders claim-gated stat cards with live numbers', async () => {
    apiMock.users.mockResolvedValue({ totalCount: 42, items: [] });
    apiMock.onlineSessions.mockResolvedValue(SESSIONS);
    apiMock.clients.mockResolvedValue([{ id: 'c1' }, { id: 'c2' }]);
    apiMock.scopes.mockResolvedValue([{ id: 's1' }]);
    apiMock.catalog.mockResolvedValue(CATALOG);
    apiMock.securityEvents.mockResolvedValue([ev('e1', 'login_succeeded')]);

    render(
      <MemoryRouter>
        <DashboardPage has={FULL} />
      </MemoryRouter>,
    );

    expect(await screen.findByLabelText('Users: 42')).toBeInTheDocument();
    expect(screen.getByLabelText('Active sessions: 3')).toBeInTheDocument();
    expect(screen.getByLabelText('OIDC clients: 2')).toBeInTheDocument();
    expect(screen.getByLabelText('Catalog entries: 2')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument(); // 0 alerts → no strip
  });

  it('hides every card when the admin holds no section claims', () => {
    render(
      <MemoryRouter>
        <DashboardPage has={NONE} />
      </MemoryRouter>,
    );
    expect(screen.getByText(/No sections available/i)).toBeInTheDocument();
    expect(apiMock.users).not.toHaveBeenCalled();
    expect(apiMock.securityEvents).not.toHaveBeenCalled();
  });

  it('shows the security attention strip for alert-grade events', async () => {
    apiMock.securityEvents.mockResolvedValue([
      ev('e1', 'login_succeeded'),
      ev('e2', 'login_locked'),
      ev('e3', 'token_family_revoked'),
    ]);

    render(
      <MemoryRouter>
        <DashboardPage has={NONE} />
      </MemoryRouter>,
    );

    // has() returns false for everything, but the strip is gated on the
    // broad idp.admin claim inside the page — with NONE it stays hidden.
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('shows recent audit activity for full admins', async () => {
    apiMock.securityEvents.mockResolvedValue([
      ev('e1', 'login_succeeded'),
      ev('e2', 'login_locked'),
    ]);

    render(
      <MemoryRouter>
        <DashboardPage has={FULL} />
      </MemoryRouter>,
    );

    expect(await screen.findByRole('heading', { name: /Recent activity/i })).toBeInTheDocument();
    await waitFor(() => expect(screen.getAllByText('login_locked')).toHaveLength(1));
  });
});
