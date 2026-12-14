import { type ReactNode } from 'react';
import { EmptyState } from './EmptyState.js';

/**
 * DataTable (docs/15 §4) — the one data-table contract for the whole
 * console: column defs, sticky header, row hover, shared empty/loading/
 * error states and a footer slot for pagination. Pages stop hand-rolling
 * <table> markup; markup stays semantic <table>/<thead>/<tbody> so
 * existing role-based tests (cells, rows, rowgroup) keep passing.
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
    <div className="form-card">
      <div className="table-scroll">
        <table className="table-base" aria-label={ariaLabel}>
          <thead>
            <tr>
              {columns.map((col, i) => (
                <th key={i} scope="col" className={col.className}>
                  {col.header}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((row, index) => (
              <tr
                key={rowKey(row, index)}
                className={rowClassName?.(row)}
                onClick={onRowClick ? () => onRowClick(row) : undefined}
              >
                {columns.map((col, i) => (
                  <td key={i} className={col.className}>
                    {col.cell(row, index)}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
        {!busy && !error && rows.length === 0 && <EmptyState title={emptyTitle} hint={emptyHint} />}
        {busy && rows.length === 0 && (
          <div className="flex justify-center py-10" aria-label="loading">
            <span className="loading loading-spinner" />
          </div>
        )}
        {error && rows.length === 0 && (
          <div className="p-4">
            <p className="error" role="alert">{error}</p>
          </div>
        )}
      </div>
      {footer && (
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-base-200 px-4 py-3">
          {footer}
        </div>
      )}
    </div>
  );
}
