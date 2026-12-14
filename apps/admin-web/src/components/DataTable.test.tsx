import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import { DataTable, type Column } from './DataTable.js';

/**
 * DataTable contract (docs/15 §4): semantic table roles for existing
 * page tests, shared empty/loading/error states, footer slot, and
 * per-row className passthrough (Security's alert-row).
 */

interface Row { id: string; name: string }

const COLS: Column<Row>[] = [
  { header: 'Name', cell: (r) => r.name },
  { header: null, cell: (r) => <button aria-label={`act on ${r.name}`}>act</button>, className: 'text-right' },
];

describe('DataTable', () => {
  it('renders rows in a semantic table with header cells', () => {
    render(<DataTable columns={COLS} rows={[{ id: '1', name: 'alice' }]} rowKey={(r) => r.id} aria-label="test table" />);
    const table = screen.getByRole('table', { name: 'test table' });
    expect(table).toBeInTheDocument();
    expect(screen.getByRole('columnheader', { name: 'Name' })).toBeInTheDocument();
    expect(screen.getByRole('cell', { name: 'alice' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'act on alice' })).toBeInTheDocument();
  });

  it('shows the shared empty state when there are no rows', () => {
    render(
      <DataTable columns={COLS} rows={[]} rowKey={(r) => r.id} emptyTitle="No clients" emptyHint="register one" />,
    );
    expect(screen.getByText('No clients')).toBeInTheDocument();
    expect(screen.getByText('register one')).toBeInTheDocument();
  });

  it('shows a spinner while busy with no rows, keeps data visible while refreshing', () => {
    const { rerender } = render(<DataTable columns={COLS} rows={[]} rowKey={(r) => r.id} busy />);
    expect(screen.getByLabelText('loading')).toBeInTheDocument();
    rerender(<DataTable columns={COLS} rows={[{ id: '1', name: 'alice' }]} rowKey={(r) => r.id} busy />);
    // refresh in flight: old data stays, no spinner row replaces it
    expect(screen.getByRole('cell', { name: 'alice' })).toBeInTheDocument();
    expect(screen.queryByLabelText('loading')).not.toBeInTheDocument();
  });

  it('shows the error alert only when there is nothing to show', () => {
    const { rerender } = render(
      <DataTable columns={COLS} rows={[]} rowKey={(r) => r.id} error="boom" />,
    );
    expect(screen.getByRole('alert')).toHaveTextContent('boom');
    rerender(
      <DataTable columns={COLS} rows={[{ id: '1', name: 'alice' }]} rowKey={(r) => r.id} error="boom" />,
    );
    // stale-but-visible beats an error takeover mid-refresh
    expect(screen.getByRole('cell', { name: 'alice' })).toBeInTheDocument();
  });

  it('passes rowClassName through to each tr', () => {
    render(
      <DataTable
        columns={COLS}
        rows={[{ id: '1', name: 'alice' }]}
        rowKey={(r) => r.id}
        rowClassName={(r) => (r.name === 'alice' ? 'alert-row' : '')}
      />,
    );
    expect(document.querySelector('tr.alert-row')).not.toBeNull();
  });

  it('renders a footer slot (pagination lives there)', () => {
    render(
      <DataTable
        columns={COLS}
        rows={[{ id: '1', name: 'alice' }]}
        rowKey={(r) => r.id}
        footer={<button aria-label="next page">next</button>}
      />,
    );
    expect(screen.getByRole('button', { name: 'next page' })).toBeInTheDocument();
  });
});
