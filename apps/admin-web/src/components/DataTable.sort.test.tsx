import { describe, expect, it } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { DataTable, type Column } from './DataTable.js';

/**
 * DataTable sorting: opt-in per column, click cycles asc → desc → off,
 * null-ish values sink, numbers compare numerically. The rest of the
 * table contract (roles, footer slot) is covered by every page suite
 * that renders a DataTable.
 */

type Row = { name: string; n: number | null };

const ROWS: Row[] = [
  { name: 'carol', n: 3 },
  { name: 'alice', n: 1 },
  { name: 'bob', n: null },
];

const COLUMNS: Column<Row>[] = [
  { header: 'Name', cell: (r) => r.name, sortable: true, sortValue: (r) => r.name },
  { header: 'Count', cell: (r) => (r.n === null ? '—' : String(r.n)), sortable: true, sortValue: (r) => r.n },
  { header: 'Plain', cell: (r) => r.name },
];

function renderTable() {
  return render(<DataTable columns={COLUMNS} rows={ROWS} rowKey={(r) => r.name} aria-label="test table" />);
}

const namesIn = () => within(screen.getByRole('table', { name: 'test table' })).getAllByRole('row')
  .slice(1) // header row
  .map((tr) => within(tr).getAllByRole('cell')[0].textContent);

describe('DataTable sorting', () => {
  it('clicking a sortable header sorts asc, then desc, then back to the original order', async () => {
    renderTable();
    expect(namesIn()).toEqual(['carol', 'alice', 'bob']); // source order

    await userEvent.click(screen.getByRole('button', { name: /sort by Name/i }));
    expect(namesIn()).toEqual(['alice', 'bob', 'carol']); // asc

    await userEvent.click(screen.getByRole('button', { name: /sort by Name/i }));
    expect(namesIn()).toEqual(['carol', 'bob', 'alice']); // desc

    await userEvent.click(screen.getByRole('button', { name: /sort by Name/i }));
    expect(namesIn()).toEqual(['carol', 'alice', 'bob']); // off — source order
  });

  it('sorts numerically when sortValue is numeric and sinks nulls', async () => {
    renderTable();
    await userEvent.click(screen.getByRole('button', { name: /sort by Count/i }));
    expect(namesIn()).toEqual(['alice', 'carol', 'bob']); // 1, 3, then null bob

    await userEvent.click(screen.getByRole('button', { name: /sort by Count/i }));
    expect(namesIn()).toEqual(['carol', 'alice', 'bob']); // desc: 3, 1, null sinks
  });

  it('non-sortable columns render plain headers (no button)', () => {
    renderTable();
    expect(screen.queryByRole('button', { name: /sort by Plain/i })).not.toBeInTheDocument();
    expect(screen.getByText('Plain')).toBeInTheDocument();
  });
});
