import { describe, expect, it, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

const apiMock = vi.hoisted(() => ({
  scopes: vi.fn(),
  scopeNamespaces: vi.fn(),
  createScope: vi.fn(),
  updateScope: vi.fn(),
  deleteScope: vi.fn(),
}));
vi.mock('../api/client.js', () => ({ api: apiMock }));

import { ScopesPage } from './Scopes.js';
import { ToastProvider } from '../components/Toasts.js';
import type { NamespaceView, ScopeView } from '../api/client.js';

const ACME_SCOPE: ScopeView = {
  id: 'scope-1',
  name: 'acme',
  description: 'Acme portal claims (acme.* only)',
  services: ['acme'],
  clientIds: ['acme-portal'],
  createdAt: '2026-12-01T00:00:00Z',
};

function renderPage() {
  render(
    <ToastProvider>
      <ScopesPage />
    </ToastProvider>,
  );
}

const NAMESPACES: NamespaceView[] = [
  { service: 'acme', clients: ['acme-portal'], inCatalog: true },
  { service: 'billing', clients: ['billing-portal'], inCatalog: true },
  { service: 'inventory', clients: [], inCatalog: true },
];

beforeEach(() => {
  vi.clearAllMocks();
  apiMock.scopes.mockResolvedValue([ACME_SCOPE]);
  apiMock.scopeNamespaces.mockResolvedValue(NAMESPACES);
});

describe('ScopesPage', () => {
  it('lists scopes with their services and bound clients', async () => {
    renderPage();

    // 'hr' appears as both the scope name and its service badge — the row
    // is the stable anchor
    const row = (await screen.findByText('Acme portal claims (acme.* only)')).closest('tr');
    expect(row).toHaveTextContent('acme');
    expect(row).toHaveTextContent('acme-portal');
    expect(screen.getByText('Acme portal claims (acme.* only)')).toBeInTheDocument();
  });

  it('creates a scope: name + comma-separated services', async () => {
    apiMock.createScope.mockResolvedValue({});
    renderPage();

    await userEvent.click(await screen.findByRole('button', { name: '+ Create scope' }));
    await userEvent.type(screen.getByLabelText(/^Name \*/), 'channels');

    // open the namespace picker and select two known namespaces
    await userEvent.click(screen.getByRole('button', { name: '▸ pick from known namespaces' }));
    await userEvent.click(screen.getByRole('checkbox', { name: /acme/ }));
    await userEvent.click(screen.getByRole('checkbox', { name: /inventory/ }));

    await userEvent.type(screen.getByLabelText('Description'), 'Channel bundle');
    await userEvent.click(screen.getByRole('button', { name: 'Create scope' }));

    await waitFor(() =>
      expect(apiMock.createScope).toHaveBeenCalledWith({
        name: 'channels',
        description: 'Channel bundle',
        services: ['acme', 'inventory'],
      }),
    );
  });

  it('adds an unknown namespace via the free-text filter + Add button', async () => {
    renderPage();

    await userEvent.click(await screen.findByRole('button', { name: '+ Create scope' }));
    await userEvent.type(screen.getByLabelText(/^Name \*/), 'reports');
    await userEvent.click(screen.getByRole('button', { name: '▸ pick from known namespaces' }));
    await userEvent.type(screen.getByLabelText('filter or add namespace'), 'reports');
    await userEvent.click(screen.getByRole('button', { name: 'Add' }));

    // custom entry shown as a badge, flagged as not yet known to the IdP
    expect(await screen.findByText(/custom: reports/)).toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: 'Create scope' }));
    await waitFor(() =>
      expect(apiMock.createScope).toHaveBeenCalledWith({
        name: 'reports',
        services: ['reports'],
      }),
    );
  });

  it('cannot create a scope with no namespaces selected (button disabled)', async () => {
    renderPage();

    await userEvent.click(await screen.findByRole('button', { name: '+ Create scope' }));
    await userEvent.type(screen.getByLabelText(/^Name \*/), 'channels');

    // disabled until at least one namespace is picked — no alert needed
    const create = screen.getByRole('button', { name: 'Create scope' });
    expect(create).toBeDisabled();
    expect(apiMock.createScope).not.toHaveBeenCalled();

    // picking one enables it
    await userEvent.click(screen.getByRole('button', { name: '▸ pick from known namespaces' }));
    await userEvent.click(screen.getByRole('checkbox', { name: /acme/ }));
    expect(create).toBeEnabled();
  });

  it('edits a scope: services replaced via PATCH', async () => {
    apiMock.updateScope.mockResolvedValue({});
    renderPage();

    await userEvent.click(await screen.findByRole('button', { name: 'edit' }));
    await userEvent.click(screen.getByRole('button', { name: '▸ pick from known namespaces' }));
    // acme already selected (badge) — add inventory
    await userEvent.click(screen.getByRole('checkbox', { name: /inventory/ }));
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() =>
      expect(apiMock.updateScope).toHaveBeenCalledWith('scope-1', {
        name: 'acme',
        description: 'Acme portal claims (acme.* only)',
        services: ['acme', 'inventory'],
      }),
    );
  });

  it('delete surfaces the API refusal when clients are still bound', async () => {
    apiMock.deleteScope.mockRejectedValue(new Error('scope is bound to 1 client(s) — unbind them first'));
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    renderPage();

    await userEvent.click(await screen.findByRole('button', { name: 'delete' }));

    expect(await screen.findByRole('alert')).toHaveTextContent(/bound to 1 client/i);
    expect(apiMock.deleteScope).toHaveBeenCalledWith('scope-1');
  });
});
