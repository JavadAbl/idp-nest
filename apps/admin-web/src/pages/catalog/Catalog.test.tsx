import { describe, expect, it, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

const apiMock = vi.hoisted(() => ({
  catalog: vi.fn(),
  registerCatalogEntries: vi.fn(),
  retireCatalogEntry: vi.fn(),
}));
vi.mock('../../api/client.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../api/client.js')>();
  return { ...actual, api: apiMock };
});

import { CatalogPage } from './Catalog.js';
import { ToastProvider } from '../../components/Toasts.js';
import type { CatalogService } from '../../api/client.js';

const TREE: CatalogService[] = [
  {
    service: 'inventory',
    controllers: [
      {
        controller: 'products',
        actions: [
          { action: 'delete', source: 'broker', title: 'Delete a product' },
          { action: 'list', source: 'broker', title: 'List products' },
        ],
      },
      { controller: 'reports', actions: [{ action: 'export', source: 'admin', title: null }] },
    ],
  },
  {
    service: 'hr',
    controllers: [{ controller: 'employees', actions: [{ action: 'view', source: 'seed', title: 'View employees' }] }],
  },
];

function renderPage() {
  return render(
    <ToastProvider>
      <CatalogPage />
    </ToastProvider>,
  );
}

/** The <details> element for a service or `service.controller` node. */
function disclosure(container: HTMLElement, label: string): HTMLDetailsElement {
  const match = [...container.querySelectorAll('details.collapse')].find((d) => {
    const heading = d.querySelector('summary h3, summary span')?.textContent;
    return heading === label;
  });
  if (!match) throw new Error(`no disclosure for '${label}'`);
  return match as HTMLDetailsElement;
}

/** Open every service and controller so action rows are reachable. */
async function expandAll(container: HTMLElement) {
  for (const details of container.querySelectorAll<HTMLDetailsElement>('details.collapse')) {
    if (!details.open) await userEvent.click(details.querySelector('summary') as HTMLElement);
  }
}

beforeEach(() => {
  vi.clearAllMocks();
  apiMock.catalog.mockResolvedValue(TREE);
  apiMock.registerCatalogEntries.mockResolvedValue(undefined);
  apiMock.retireCatalogEntry.mockResolvedValue(undefined);
});

describe('CatalogPage', () => {
  it('groups every action under its service and controller with its title', async () => {
    const { container } = renderPage();

    expect(await screen.findByText('inventory')).toBeInTheDocument();
    expect(screen.getByText('products')).toBeInTheDocument();
    expect(screen.getByText('reports')).toBeInTheDocument();
    expect(screen.getByText('Delete a product')).toBeInTheDocument();

    // the totals line reads the tree, not a hard-coded count
    expect(screen.getByText(/2 services · 3 controllers · 4 actions/)).toBeInTheDocument();

    // provenance is an icon per row, explained once in the toolbar legend
    const legend = container.querySelector('.text-base-content\\/60');
    expect(legend).toHaveTextContent('service');
    expect(legend).toHaveTextContent('admin');
    expect(legend).toHaveTextContent('seed');
  });

  it('closes both levels by default and opens them on click', async () => {
    const { container } = renderPage();
    await screen.findByText('inventory');

    expect(disclosure(container, 'inventory').open).toBe(false);
    expect(disclosure(container, 'hr').open).toBe(false);

    await userEvent.click(screen.getByText('inventory'));
    expect(disclosure(container, 'inventory').open).toBe(true);
    // the controller nested inside is still closed
    expect(disclosure(container, 'products').open).toBe(false);

    await userEvent.click(screen.getByText('products'));
    expect(disclosure(container, 'products').open).toBe(true);
  });

  it('filters by service, controller, action or title', async () => {
    renderPage();
    await screen.findByText('inventory');

    const box = screen.getByLabelText('filter catalog');
    await userEvent.type(box, 'export');

    expect(screen.getByText('reports')).toBeInTheDocument();
    expect(screen.queryByText('products')).not.toBeInTheDocument();
    expect(screen.queryByText('hr')).not.toBeInTheDocument();

    await userEvent.clear(box);
    await userEvent.type(box, 'employees');
    expect(screen.getByText('hr')).toBeInTheDocument();
    expect(screen.queryByText('inventory')).not.toBeInTheDocument();
  });

  it('a filtered match is not hidden inside a collapsed service or controller', async () => {
    const { container } = renderPage();
    await screen.findByText('inventory');

    expect(disclosure(container, 'inventory').open).toBe(false);
    expect(disclosure(container, 'products').open).toBe(false);

    await userEvent.type(screen.getByLabelText('filter catalog'), 'delete');

    expect(disclosure(container, 'inventory').open).toBe(true);
    expect(disclosure(container, 'products').open).toBe(true);
  });

  it('retires an action from its trash button after confirming in a dialog', async () => {
    const { container } = renderPage();
    await screen.findByText('inventory');
    await expandAll(container);

    await userEvent.click(screen.getByRole('button', { name: 'retire inventory.products.delete' }));

    const dialog = await screen.findByRole('dialog');
    expect(dialog).toHaveTextContent('inventory.products.delete');
    expect(apiMock.retireCatalogEntry).not.toHaveBeenCalled();

    await userEvent.click(within(dialog).getByRole('button', { name: /Retire claim/ }));

    await waitFor(() => expect(apiMock.retireCatalogEntry).toHaveBeenCalledWith('inventory.products.delete'));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(apiMock.catalog.mock.calls.length).toBeGreaterThanOrEqual(2);
  });

  it('closes the retire dialog on cancel without calling the API', async () => {
    const { container } = renderPage();
    await screen.findByText('inventory');
    await expandAll(container);

    await userEvent.click(screen.getByRole('button', { name: 'retire inventory.products.delete' }));
    const dialog = await screen.findByRole('dialog');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(apiMock.retireCatalogEntry).not.toHaveBeenCalled();
  });

  it('warns that retiring a client-declared claim lasts only until the next sync', async () => {
    const { container } = renderPage();
    await screen.findByText('inventory');
    await expandAll(container);

    await userEvent.click(screen.getByRole('button', { name: 'retire inventory.products.delete' }));
    const dialog = await screen.findByRole('dialog');
    expect(dialog).toHaveTextContent(/next catalog sync will open it again/);

    await userEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
  });

  it('adds actions to an existing service/controller through the builder dialog', async () => {
    renderPage();
    await screen.findByText('inventory');

    await userEvent.click(screen.getByRole('button', { name: 'Add claims' }));
    const dialog = await screen.findByRole('dialog');

    // existing service + its first controller are preselected
    await userEvent.type(within(dialog).getByLabelText('action name'), 'create');
    await userEvent.type(within(dialog).getByLabelText('action title'), 'Create a product');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Add' }));

    expect(within(dialog).getByText('inventory.products.create')).toBeInTheDocument();

    await userEvent.click(within(dialog).getByRole('button', { name: /Register 1 claim/ }));

    await waitFor(() =>
      expect(apiMock.registerCatalogEntries).toHaveBeenCalledWith([
        { key: 'inventory.products.create', title: 'Create a product' },
      ]),
    );
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  it('creates a service and controller that do not exist yet', async () => {
    renderPage();
    await screen.findByText('inventory');

    await userEvent.click(screen.getByRole('button', { name: 'Add claims' }));
    const dialog = await screen.findByRole('dialog');

    // MUI Select opens a popup listbox; selectOptions is the old native
    // pattern (docs/16 §4 ledger #2). Click the control, then the option.
    const serviceSelect = within(dialog).getAllByRole('combobox')[0];
    await userEvent.click(serviceSelect);
    await userEvent.click(await screen.findByRole('option', { name: '+ New service…' }));
    await userEvent.type(within(dialog).getByPlaceholderText('new service, e.g. billing'), 'billing');
    await userEvent.type(within(dialog).getByPlaceholderText('new controller, e.g. invoices'), 'invoices');
    await userEvent.type(within(dialog).getByLabelText('action name'), 'approve');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Add' }));

    expect(within(dialog).getByText('billing.invoices.approve')).toBeInTheDocument();
    await userEvent.click(within(dialog).getByRole('button', { name: /Register 1 claim/ }));

    await waitFor(() =>
      expect(apiMock.registerCatalogEntries).toHaveBeenCalledWith([{ key: 'billing.invoices.approve', title: undefined }]),
    );
  });

  it('adds a new controller to an existing service from its header', async () => {
    renderPage();
    await screen.findByText('inventory');

    await userEvent.click(screen.getByRole('button', { name: 'add an action to inventory' }));
    const dialog = await screen.findByRole('dialog');

    const selects = within(dialog).getAllByRole('combobox');
    // the MUI Select's rendered value is text, the hidden input holds it
    expect(selects[0]).toHaveTextContent('inventory');
    await userEvent.click(selects[1]);
    await userEvent.click(await screen.findByRole('option', { name: '+ New controller…' }));
    await userEvent.type(within(dialog).getByPlaceholderText('new controller in inventory'), 'warehouses');
    await userEvent.type(within(dialog).getByLabelText('action name'), 'move');
    await userEvent.keyboard('{Enter}');

    expect(within(dialog).getByText('inventory.warehouses.move')).toBeInTheDocument();
  });

  it('the header add-action button opens the dialog without toggling the card', async () => {
    const { container } = renderPage();
    await screen.findByText('inventory');

    const card = disclosure(container, 'inventory');
    expect(card.open).toBe(false);

    await userEvent.click(screen.getByRole('button', { name: 'add an action to inventory' }));

    expect(await screen.findByRole('dialog')).toBeInTheDocument();
    expect(card.open).toBe(false);
  });

  it('rejects an invalid action name client-side without calling the API', async () => {
    renderPage();
    await screen.findByText('inventory');

    await userEvent.click(screen.getByRole('button', { name: 'Add claims' }));
    const dialog = await screen.findByRole('dialog');

    await userEvent.type(within(dialog).getByLabelText('action name'), 'Not An Action');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Add' }));

    expect(await within(dialog).findByRole('alert')).toHaveTextContent('lowercase letters');
    expect(apiMock.registerCatalogEntries).not.toHaveBeenCalled();
  });

  it('flags a duplicate claim instead of queueing it twice', async () => {
    renderPage();
    await screen.findByText('inventory');

    await userEvent.click(screen.getByRole('button', { name: 'Add claims' }));
    const dialog = await screen.findByRole('dialog');

    await userEvent.type(within(dialog).getByLabelText('action name'), 'delete');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Add' }));

    expect(await within(dialog).findByRole('alert')).toHaveTextContent('already in the catalog');
  });

  it('starts empty with a way to register the first claim', async () => {
    apiMock.catalog.mockResolvedValue([]);
    renderPage();

    expect(await screen.findByText(/The catalog is empty/)).toBeInTheDocument();
    // header button + the empty-state call to action
    expect(screen.getAllByRole('button', { name: 'Add claims' })).toHaveLength(2);
  });
});
