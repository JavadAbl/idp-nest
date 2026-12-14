import { type ReactNode, useMemo, useState } from 'react';
import {
  CircularProgress,
  Paper,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableRow,
} from '@mui/material';
import { ArrowDown, ArrowUp, ArrowUpDown } from 'lucide-react';
import { EmptyState } from './EmptyState.js';

/**
 * DataTable (docs/15 §4, MUI since docs/16 phase 4) — the one data-table
 * contract for the whole console: column defs, sticky header, row hover,
 * shared empty/loading/error states and a footer slot for pagination.
 * MUI Table renders semantic <table>/<thead>/<tbody> markup, so the
 * role-based page tests (cells, rows, rowgroup) keep passing. The
 * compact 36px row rhythm comes from the theme's MuiTableCell overrides
 * plus size="small".
 *
 * Sorting is client-side and opt-in per column (`sortable: true` +
 * optional `sortValue` for the comparison key): clicking a sortable
 * header cycles asc → desc → unsorted (original order). Pages that own
 * server-side sort semantics can simply not mark columns sortable.
 */

export interface Column<Row> {
  /** header cell content; `null` renders an empty header (action columns);
   *  ReactNode for interactive headers (the Users select-all checkbox) */
  header: ReactNode;
  /** content for each body cell */
  cell: (row: Row, index: number) => ReactNode;
  /** th/td className for alignment or density tweaks */
  className?: string;
  /** opt-in client-side sorting on this column */
  sortable?: boolean;
  /** comparison key (defaults to the cell's string content would be
   *  wrong — pages supply the typed key); numbers compare numerically,
   *  strings with localeCompare */
  sortValue?: (row: Row) => string | number | null | undefined;
}

type SortDir = 'asc' | 'desc';

export function DataTable<Row>({
  columns,
  rows,
  rowKey,
  /** extra tr className per row (Security's alert-row rides this) */
  rowClassName,
  /** optional row click (Sessions selects a row to drill into) */
  onRowClick,
  busy,
  error,
  emptyTitle = 'Nothing here yet',
  emptyHint,
  footer,
  'aria-label': ariaLabel,
}: {
  columns: Column<Row>[];
  rows: Row[];
  rowKey: (row: Row, index: number) => string;
  rowClassName?: (row: Row) => string;
  onRowClick?: (row: Row) => void;
  busy?: boolean;
  error?: string | null;
  emptyTitle?: string;
  emptyHint?: string;
  footer?: ReactNode;
  'aria-label'?: string;
}) {
  const [sortCol, setSortCol] = useState<number | null>(null);
  const [sortDir, setSortDir] = useState<SortDir>('asc');

  const sortedRows = useMemo(() => {
    if (sortCol === null) return rows;
    const col = columns[sortCol];
    if (!col?.sortValue) return rows;
    const key = col.sortValue;
    const copy = [...rows];
    copy.sort((a, b) => {
      const av = key(a);
      const bv = key(b);
      // null/undefined sink to the bottom regardless of direction
      if (av == null && bv == null) return 0;
      if (av == null) return 1;
      if (bv == null) return -1;
      const cmp =
        typeof av === 'number' && typeof bv === 'number'
          ? av - bv
          : String(av).localeCompare(String(bv));
      return sortDir === 'asc' ? cmp : -cmp;
    });
    return copy;
  }, [rows, columns, sortCol, sortDir]);

  function toggleSort(i: number) {
    const col = columns[i];
    if (!col?.sortable || !col.sortValue) return;
    if (sortCol === null || sortCol !== i) {
      setSortCol(i);
      setSortDir('asc');
    } else if (sortDir === 'asc') {
      setSortDir('desc');
    } else {
      setSortCol(null); // third click clears the sort
    }
  }

  return (
    <Paper className="form-card" variant="outlined" sx={{ overflow: 'hidden' }}>
      <TableContainer sx={{ maxHeight: '70vh' }}>
        <Table size="small" stickyHeader aria-label={ariaLabel}>
          <TableHead>
            <TableRow>
              {columns.map((col, i) => {
                const active = sortCol === i;
                const dir = active ? sortDir : null;
                return (
                  <TableCell key={i} scope="col" className={col.className}>
                    {col.sortable && col.sortValue ? (
                      <button
                        type="button"
                        onClick={() => toggleSort(i)}
                        className="flex items-center gap-1 text-inherit hover:opacity-80"
                        aria-label={`sort by ${typeof col.header === 'string' ? col.header : 'column'}`}
                      >
                        {col.header}
                        {active ? (
                          dir === 'asc' ? (
                            <ArrowUp className="h-3.5 w-3.5" aria-hidden />
                          ) : (
                            <ArrowDown className="h-3.5 w-3.5" aria-hidden />
                          )
                        ) : (
                          <ArrowUpDown className="h-3.5 w-3.5 opacity-40" aria-hidden />
                        )}
                      </button>
                    ) : (
                      col.header
                    )}
                  </TableCell>
                );
              })}
            </TableRow>
          </TableHead>
          <TableBody>
            {sortedRows.map((row, index) => (
              <TableRow
                key={rowKey(row, index)}
                className={rowClassName?.(row)}
                hover
                onClick={onRowClick ? () => onRowClick(row) : undefined}
                sx={
                  onRowClick
                    ? { cursor: 'pointer', '&:hover': { bgcolor: 'action.hover' } }
                    : undefined
                }
              >
                {columns.map((col, i) => (
                  <TableCell key={i} className={col.className}>
                    {col.cell(row, index)}
                  </TableCell>
                ))}
              </TableRow>
            ))}
          </TableBody>
        </Table>
        {!busy && !error && rows.length === 0 && <EmptyState title={emptyTitle} hint={emptyHint} />}
        {busy && rows.length === 0 && (
          <div className="flex justify-center py-10" aria-label="loading">
            <CircularProgress size={20} />
          </div>
        )}
        {error && rows.length === 0 && (
          <div className="p-4">
            <p className="error" role="alert">{error}</p>
          </div>
        )}
      </TableContainer>
      {footer && (
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-base-200 px-4 py-3">
          {footer}
        </div>
      )}
    </Paper>
  );
}
