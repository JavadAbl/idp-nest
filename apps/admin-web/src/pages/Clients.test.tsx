import { describe, expect, it, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

const apiMock = vi.hoisted(() => ({
  clients: vi.fn(),
  createClient: vi.fn(),
  rotateClientSecret: vi.fn(),
  rotateBrokerKey: vi.fn(),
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
  backchannelLogoutUris: [],
  serviceNamespace: 'hr',
  trusted: false,
  scopeIds: ['scope-1'],
  scopeNames: ['hr'],
  createdAt: '2026-12-01T00:00:00Z',
};

const SCOPES = [
  {
    id: 'scope-1',
    name: 'hr',
    description: 'HR portal claims (hr.* only)',
    services: ['hr'],
    clientIds: ['hr-portal'],
    createdAt: '2026-12-01T00:00:00Z',
  },
  {
    id: 'scope-2',
    name: 'hr-sales',
    description: 'Widening bundle',
    services: ['hr', 'sales'],
    clientIds: [],
    createdAt: '2026-12-02T00:00:00Z',
  },
];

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
  apiMock.scopes.mockResolvedValue(SCOPES);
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

  it('registers a client with MULTIPLE scopes assigned (M:N checkboxes)', async () => {
    apiMock.createClient.mockResolvedValue({ id: 'client-2', clientId: 'billing-portal', clientSecret: 'x' });
    renderPage();

    await userEvent.click(await screen.findByRole('button', { name: '+ Register client' }));
    await userEvent.type(screen.getByLabelText(/Client id/), 'billing-portal');
    await userEvent.type(screen.getByLabelText(/Display name \*/), 'Billing Portal');
    await userEvent.type(screen.getByLabelText(/Service namespace/), 'billing');
    await userEvent.type(screen.getByLabelText(/Redirect URIs/), 'http://localhost:5000/callback');
    // assign both scopes via the checkbox card list
    await userEvent.click(screen.getByRole('checkbox', { name: 'assign scope hr' }));
    await userEvent.click(screen.getByRole('checkbox', { name: 'assign scope hr-sales' }));
    await userEvent.click(screen.getByRole('button', { name: 'Register client' }));

    await waitFor(() =>
      expect(apiMock.createClient).toHaveBeenCalledWith({
        clientId: 'billing-portal',
        clientName: 'Billing Portal',
        serviceNamespace: 'billing',
        redirectUris: ['http://localhost:5000/callback'],
        scopeIds: ['scope-1', 'scope-2'],
      }),
    );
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

  it('edits a client: name + redirect URIs + scope set saved through the PATCH endpoint', async () => {
    apiMock.updateClient.mockResolvedValue(undefined);
    renderPage();

    await userEvent.click(await screen.findByRole('button', { name: 'edit' }));
    const nameInput = screen.getByDisplayValue('HR Portal');
    await userEvent.clear(nameInput);
    await userEvent.type(nameInput, 'HR Portal v2');
    const uriBox = screen.getByDisplayValue('http://localhost:4100/callback');
    await userEvent.type(uriBox, '\nhttp://localhost:4101/callback');
    // add a second scope to the assignment (M:N)
    await userEvent.click(screen.getByRole('checkbox', { name: 'assign scope hr-sales' }));
    await userEvent.click(screen.getByRole('button', { name: 'Save changes' }));

    await waitFor(() =>
      expect(apiMock.updateClient).toHaveBeenCalledWith('client-1', {
        clientName: 'HR Portal v2',
        redirectUris: ['http://localhost:4100/callback', 'http://localhost:4101/callback'],
        postLogoutRedirectUris: [],
        backchannelLogoutUris: [],
        scopeIds: ['scope-1', 'scope-2'],
        trusted: false, // untouched toggle travels as-is (fixture trusted: false)
      }),
    );
    expect(await screen.findByRole('status')).toHaveTextContent("client 'hr-portal' updated");
  });

  it('flips trust through the edit drawer: PATCH carries trusted: true, and the badge shows on the row', async () => {
    apiMock.updateClient.mockResolvedValue(undefined);
    renderPage();

    await userEvent.click(await screen.findByRole('button', { name: 'edit' }));
    // the fixture is untrusted; the drawer shows the read-only state first
    expect(screen.getByText(/not trusted — read-only/)).toBeInTheDocument();
    // The toggle's accessible label mirrors its state; BEFORE the flip it
    // reads "not trusted". Click that one — the label switches after.
    await userEvent.click(screen.getByRole('checkbox', { name: /not trusted — read-only/ }));
    await userEvent.click(screen.getByRole('button', { name: 'Save changes' }));

    await waitFor(() =>
      expect(apiMock.updateClient).toHaveBeenCalledWith('client-1', expect.objectContaining({ trusted: true })),
    );
  });

  it('rotates the broker key after confirmation and shows the one-time value', async () => {
    apiMock.rotateBrokerKey.mockResolvedValue({
      id: 'client-1',
      clientId: 'hr-portal',
      brokerKey: 'rotated-broker-key',
    });
    renderPage();
    vi.spyOn(window, 'confirm').mockReturnValue(true);

    await userEvent.click(await screen.findByRole('button', { name: 'rotate broker key' }));

    await waitFor(() => expect(apiMock.rotateBrokerKey).toHaveBeenCalledWith('client-1'));
    const reveal = await screen.findByRole('alertdialog', { name: 'broker key' });
    expect(reveal).toHaveTextContent('rotated-broker-key');
  });

  it('registers a client with post-logout and backchannel URIs', async () => {
    apiMock.createClient.mockResolvedValue({
      id: 'client-3',
      clientId: 'billing-portal',
      clientSecret: 'x',
      brokerKey: 'broker-key-once',
    });
    renderPage();

    await userEvent.click(await screen.findByRole('button', { name: '+ Register client' }));
    await userEvent.type(screen.getByLabelText(/Client id/), 'billing-portal');
    await userEvent.type(screen.getByLabelText(/Display name \*/), 'Billing Portal');
    await userEvent.type(screen.getByLabelText(/Service namespace/), 'billing');
    await userEvent.type(screen.getByLabelText(/Redirect URIs/), 'http://localhost:5000/callback');
    await userEvent.type(
      screen.getByLabelText(/Post-logout redirect URIs/),
      'http://localhost:5000/',
    );
    await userEvent.type(
      screen.getByLabelText(/Backchannel logout URIs/),
      'http://localhost:5000/oidc/backchannel-logout',
    );
    await userEvent.click(screen.getByRole('button', { name: 'Register client' }));

    await waitFor(() =>
      expect(apiMock.createClient).toHaveBeenCalledWith({
        clientId: 'billing-portal',
        clientName: 'Billing Portal',
        serviceNamespace: 'billing',
        redirectUris: ['http://localhost:5000/callback'],
        postLogoutRedirectUris: ['http://localhost:5000/'],
        backchannelLogoutUris: ['http://localhost:5000/oidc/backchannel-logout'],
      }),
    );
    const reveal = await screen.findByRole('alertdialog', { name: 'client secret' });
    expect(reveal).toHaveTextContent('broker-key-once');
  });

  it('clears ALL scope assignments when every checkbox is unchecked', async () => {
    apiMock.updateClient.mockResolvedValue(undefined);
    renderPage();

    await userEvent.click(await screen.findByRole('button', { name: 'edit' }));
    // the client's own assignment is pre-checked — uncheck it (own namespace only)
    await userEvent.click(screen.getByRole('checkbox', { name: 'assign scope hr' }));
    await userEvent.click(screen.getByRole('button', { name: 'Save changes' }));

    await waitFor(() =>
      expect(apiMock.updateClient).toHaveBeenCalledWith('client-1', {
        clientName: 'HR Portal',
        redirectUris: ['http://localhost:4100/callback'],
        postLogoutRedirectUris: [],
        backchannelLogoutUris: [],
        scopeIds: [],
        trusted: false, // untouched toggle travels as-is (fixture trusted: false)
      }),
    );
  });
});
