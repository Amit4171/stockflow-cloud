// Generic table with loading/empty states and pagination, used on most pages.

import { Fragment } from 'react';
import { ChevronLeft, ChevronRight, Inbox } from 'lucide-react';
import { Spinner, EmptyState, cx } from '../ui';

// expandedKey + renderExpanded: show a full-width detail row directly under
// the matching row (used for transfer history, production materials).
export default function DataTable({
  columns, rows, loading, empty = 'Nothing here yet', emptyHint, onRowClick, rowKey = (r) => r._id, footer,
  expandedKey, renderExpanded,
}) {
  if (loading) return <Spinner />;
  if (!rows?.length) return <EmptyState icon={Inbox} title={empty}>{emptyHint}</EmptyState>;

  return (
    <div className="overflow-x-auto">
      <table className="min-w-full text-sm">
        <thead>
          <tr className="border-b border-slate-200 bg-slate-50/80">
            {columns.map((col) => (
              <th
                key={col.key}
                className={cx('whitespace-nowrap px-4 py-2.5 text-xs font-semibold uppercase tracking-wide text-slate-500', col.align === 'right' ? 'text-right' : 'text-left')}
              >
                {col.header}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y divide-slate-100">
          {rows.map((row) => {
            const key = rowKey(row);
            const open = renderExpanded && expandedKey === key;
            return (
              <Fragment key={key}>
                <tr
                  onClick={onRowClick ? () => onRowClick(row) : undefined}
                  className={cx('transition-colors', onRowClick && 'cursor-pointer hover:bg-slate-50', open && 'bg-slate-50')}
                >
                  {columns.map((col) => (
                    <td key={col.key} className={cx('px-4 py-2.5 align-middle', !col.wrap && 'whitespace-nowrap', col.align === 'right' && 'tabular text-right', col.className)}>
                      {col.render ? col.render(row) : row[col.key]}
                    </td>
                  ))}
                </tr>
                {open && (
                  <tr className="bg-slate-50/70">
                    <td colSpan={columns.length} className="border-l-2 border-brand-500 px-5 py-4">{renderExpanded(row)}</td>
                  </tr>
                )}
              </Fragment>
            );
          })}
        </tbody>
        {footer}
      </table>
    </div>
  );
}

export function Pagination({ pagination, onPage }) {
  if (!pagination || pagination.pages <= 1) return null;
  const { page, pages, total, limit } = pagination;
  const from = (page - 1) * limit + 1;
  const to = Math.min(page * limit, total);
  return (
    <div className="flex items-center justify-between border-t border-slate-100 px-4 py-3 text-sm text-slate-500">
      <span>{from}–{to} of {total}</span>
      <div className="flex items-center gap-1">
        <button type="button" disabled={page <= 1} onClick={() => onPage(page - 1)} className="rounded-md p-1.5 hover:bg-slate-100 disabled:opacity-40" aria-label="Previous page">
          <ChevronLeft className="h-4 w-4" />
        </button>
        <span className="px-2">Page {page} of {pages}</span>
        <button type="button" disabled={page >= pages} onClick={() => onPage(page + 1)} className="rounded-md p-1.5 hover:bg-slate-100 disabled:opacity-40" aria-label="Next page">
          <ChevronRight className="h-4 w-4" />
        </button>
      </div>
    </div>
  );
}
