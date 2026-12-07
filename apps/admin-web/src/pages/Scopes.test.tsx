import { describe, expect, it, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

const apiMock = vi.hoisted(() => ({
  scopes: vi.fn(),
  createScope: vi.fn(),
  updateScope: vi.fn(),
  deleteScope: vi.fn(),
}));
vi.mock('../api/client.js', () => ({ api: apiMock }));

import { ScopesPage } from './Scopes.js';
import { ToastProvider } from '../components/Toasts.js';
import type { ScopeView } from '../api/client.js';

const HR_SCOPE: ScopeView = {
  id: 'scope-1',
  name: 'hr',
  description: 'HR portal claims (hr.* only)',
  services: ['hr'],
  clientIds: ['hr-portal'],
  createdAt: '2026-12-01T00:00:00Z',
};

function renderPage() {
  render(
    <ToastProvider>
      <ScopesPage />
    </ToastProvider>,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  apiMock.scopes.mockResolvedValue([HR_SCOPE]);
});

describe('ScopesPage', () => {
  it('lists scopes with their services and bound clients', async () => {
    renderPage();

    // 'hr' appears as both the scope name and its service badge — the row
    // is the stable anchor
    const row = (await screen.findByText('HR portal claims (hr.* only)')).closest('tr');
    expect(row).toHaveTextContent('hr');
    expect(row).toHaveTextContent('hr-portal');
    expect(screen.getByText('HR portal claims (hr.* only)')).toBeInTheDocument();
  });

  it('creates a scope: name + comma-separated services', async () => {
    apiMock.createScope.mockResolvedValue({});
    renderPage();

    await userEvent.click(await screen.findByRole('button', { name: '+ Create scope' }));
    await userEvent.type(screen.getByLabelText(/^Name \*/), 'sales');
    await userEvent.type(screen.getByLabelText(/Service namespaces/), 'sales, reports');
    await userEvent.type(screen.getByLabelText('Description'), 'Sales bundle');
    await userEvent.click(screen.getByRole('button', { name: 'Create scope' }));

    await waitFor(() =>
      expect(apiMock.createScope).toHaveBeenCalledWith({
        name: 'sales',
        description: 'Sales bundle',
        services: ['sales', 'reports'],
      }),
    );
  });

  it('rejects dotted (non-bare) service namespaces client-side', async () => {
    renderPage();

    await userEvent.click(await screen.findByRole('button', { name: '+ Create scope' }));
    await userEvent.type(screen.getByLabelText(/^Name \*/), 'sales');
    await userEvent.type(screen.getByLabelText(/Service namespaces/), 'sales.deals');
    await userEvent.click(screen.getByRole('button', { name: 'Create scope' }));

    expect(await screen.findByRole('alert')).toHaveTextContent(/bare namespaces/i);
    expect(apiMock.createScope).not.toHaveBeenCalled();
  });

  it('edits a scope: services replaced via PATCH', async () => {
    apiMock.updateScope.mockResolvedValue({});
    renderPage();

    await userEvent.click(await screen.findByRole('button', { name: 'edit' }));
    const services = screen.getByLabelText(/Service namespaces/);
    await userEvent.clear(services);
    await userEvent.type(services, 'hr, payroll');
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() =>
      expect(apiMock.updateScope).toHaveBeenCalledWith('scope-1', {
        name: 'hr',
        description: 'HR portal claims (hr.* only)',
        services: ['hr', 'payroll'],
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
