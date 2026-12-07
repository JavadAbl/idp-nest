import { describe, expect, it, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

const apiMock = vi.hoisted(() => ({
  clients: vi.fn(),
  createClient: vi.fn(),
  rotateClientSecret: vi.fn(),
  updateClient: vi.fn(),
  scopes: vi.fn(),
}));
vi.mock('../api/client.js', () => ({ api: apiMock }));

import { ClientsPage } from './Clients.js';
import { ToastProvider } from '../components/Toasts.js';
import type { OidcClientView } from '../api/client.js';

const CLIENT: OidcClientView = {
  id: 'client-1',
  clientId: 'hr-portal',
  clientName: 'HR Portal',
  redirectUris: ['http://localhost:4100/callback'],
  postLogoutRedirectUris: [],
  serviceNamespace: 'hr',
  scopeId: 'scope-1',
  scopeName: 'hr',
  createdAt: '2026-12-01T00:00:00Z',
};

const SCOPE = {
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
      <ClientsPage />
    </ToastProvider>,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  apiMock.clients.mockResolvedValue([CLIENT]);
  apiMock.scopes.mockResolvedValue([SCOPE]);
});

describe('ClientsPage', () => {
  it('lists registered clients with namespace and redirect URIs, no secret anywhere', async () => {
    renderPage();

    expect(await screen.findByText('hr-portal')).toBeInTheDocument();
    expect(screen.getByText('HR Portal')).toBeInTheDocument();
    expect(screen.getByText('http://localhost:4100/callback')).toBeInTheDocument();
    expect(screen.getByText(/1 registered/)).toBeInTheDocument();
    // the list view must never render a secret
    expect(screen.queryByText(/clientSecret/i)).not.toBeInTheDocument();
  });

  it('registers a client and reveals the one-time secret with a copy button', async () => {
    apiMock.createClient.mockResolvedValue({
      id: 'client-2',
      clientId: 'billing-portal',
      clientSecret: 'one-time-secret-value',
    });
    renderPage();

    await userEvent.click(await screen.findByRole('button', { name: '+ Register client' }));
    await userEvent.type(screen.getByLabelText(/Client id/), 'billing-portal');
    await userEvent.type(screen.getByLabelText(/Display name \*/), 'Billing Portal');
    await userEvent.type(screen.getByLabelText(/Service namespace/), 'billing');
    await userEvent.type(screen.getByLabelText(/Redirect URIs/), 'http://localhost:5000/callback');
    await userEvent.click(screen.getByRole('button', { name: 'Register client' }));

    await waitFor(() =>
      expect(apiMock.createClient).toHaveBeenCalledWith({
        clientId: 'billing-portal',
        clientName: 'Billing Portal',
        serviceNamespace: 'billing',
        redirectUris: ['http://localhost:5000/callback'],
      }),
    );
    // one-time secret is revealed in the alertdialog with a copy button
    const reveal = await screen.findByRole('alertdialog', { name: 'client secret' });
    expect(reveal).toHaveTextContent('one-time-secret-value');
    expect(screen.getByRole('button', { name: 'Copy' })).toBeInTheDocument();
    // list refreshed
    expect(apiMock.clients.mock.calls.length).toBeGreaterThanOrEqual(2);
  });

  it('rejects a non-http(s) redirect URI client-side without calling the API', async () => {
    renderPage();

    await userEvent.click(await screen.findByRole('button', { name: '+ Register client' }));
    await userEvent.type(screen.getByLabelText(/Client id/), 'billing-portal');
    await userEvent.type(screen.getByLabelText(/Display name \*/), 'Billing Portal');
    await userEvent.type(screen.getByLabelText(/Service namespace/), 'billing');
    await userEvent.type(screen.getByLabelText(/Redirect URIs/), 'ftp://bad/callback');
    await userEvent.click(screen.getByRole('button', { name: 'Register client' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('absolute http(s) URL');
    expect(apiMock.createClient).not.toHaveBeenCalled();
  });

  it('surfaces the API error (duplicate clientId) in the alert region', async () => {
    apiMock.createClient.mockRejectedValue(new Error("clientId with value hr-portal already exists"));
    renderPage();

    await userEvent.click(await screen.findByRole('button', { name: '+ Register client' }));
    await userEvent.type(screen.getByLabelText(/Client id/), 'hr-portal');
    await userEvent.type(screen.getByLabelText(/Display name \*/), 'HR Portal');
    await userEvent.type(screen.getByLabelText(/Service namespace/), 'hr');
    await userEvent.type(screen.getByLabelText(/Redirect URIs/), 'http://localhost:4100/callback');
    await userEvent.click(screen.getByRole('button', { name: 'Register client' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('already exists');
  });

  it('rotates a secret after confirmation and shows the new one-time value', async () => {
    apiMock.rotateClientSecret.mockResolvedValue({
      id: 'client-1',
      clientId: 'hr-portal',
      clientSecret: 'rotated-secret-value',
    });
    renderPage();
    vi.spyOn(window, 'confirm').mockReturnValue(true);

    await userEvent.click(await screen.findByRole('button', { name: 'rotate secret' }));

    await waitFor(() => expect(apiMock.rotateClientSecret).toHaveBeenCalledWith('client-1'));
    const reveal = await screen.findByRole('alertdialog', { name: 'client secret' });
    expect(reveal).toHaveTextContent('rotated-secret-value');
  });

  it('does not rotate when the admin cancels the confirmation', async () => {
    renderPage();
    vi.spyOn(window, 'confirm').mockReturnValue(false);

    await userEvent.click(await screen.findByRole('button', { name: 'rotate secret' }));

    expect(apiMock.rotateClientSecret).not.toHaveBeenCalled();
  });

  it('edits a client: name + redirect URIs saved through the PATCH endpoint', async () => {
    apiMock.updateClient.mockResolvedValue(undefined);
    renderPage();

    await userEvent.click(await screen.findByRole('button', { name: 'edit' }));
    const nameInput = screen.getByDisplayValue('HR Portal');
    await userEvent.clear(nameInput);
    await userEvent.type(nameInput, 'HR Portal v2');
    const uriBox = screen.getByDisplayValue('http://localhost:4100/callback');
    await userEvent.type(uriBox, '\nhttp://localhost:4101/callback');
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() =>
      expect(apiMock.updateClient).toHaveBeenCalledWith('client-1', {
        clientName: 'HR Portal v2',
        redirectUris: ['http://localhost:4100/callback', 'http://localhost:4101/callback'],
        // the fixture's scope-1 stays selected through the edit
        scopeId: 'scope-1',
      }),
    );
    expect(await screen.findByRole('status')).toHaveTextContent("client 'hr-portal' updated");
  });
});
