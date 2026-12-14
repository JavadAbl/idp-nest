import { type ReactNode } from 'react';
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
 * NOT included: sorting/filtering — pages own their query semantics
 * (server-side for Users, client-side elsewhere) and pass rows in.
 */

export interface Column<Row> {
  /** header cell content; `null` renders an empty header (action columns);
   *  ReactNode for interactive headers (the Users select-all checkbox) */
  header: ReactNode;
  /** content for each body cell */
  cell: (row: Row, index: number) => ReactNode;
  /** th/td className for alignment or density tweaks */
  className?: string;
}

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
  return (
    <Paper className="form-card" variant="outlined" sx={{ overflow: 'hidden' }}>
      <TableContainer sx={{ maxHeight: '70vh' }}>
        <Table size="small" stickyHeader aria-label={ariaLabel}>
          <TableHead>
            <TableRow>
              {columns.map((col, i) => (
                <TableCell key={i} scope="col" className={col.className}>
                  {col.header}
                </TableCell>
              ))}
            </TableRow>
          </TableHead>
          <TableBody>
            {rows.map((row, index) => (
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
