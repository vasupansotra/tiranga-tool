import { Download, Search, Trash2 } from 'lucide-react';
import { useMemo, useState } from 'react';
import type { RoundRecord } from '../types.ts';

interface RoundsTableProps {
  rounds: RoundRecord[];
  loading: boolean;
  compact?: boolean;
  onClearHistory?: () => void;
  onViewAll?: () => void;
}

function formatTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleTimeString([], {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  });
}

function formatCurrency(val: number): string {
  if (!val) return '—';
  return `₹${Math.round(val).toLocaleString('en-IN')}`;
}

function formatSourceLabel(source: RoundRecord['source']): string {
  if (source === 'CHROME_BRIDGE') return 'Chrome Bridge';
  if (source === 'SCREEN_VISION') return 'Screen Watch';
  return 'Simulated 30s';
}

export function RoundsTable({
  rounds,
  loading,
  compact = false,
  onClearHistory,
  onViewAll,
}: RoundsTableProps) {
  const [search, setSearch] = useState('');
  const [sideFilter, setSideFilter] = useState<'ALL' | 'BIG' | 'SMALL'>('ALL');
  const [sourceFilter, setSourceFilter] = useState<string>('ALL');

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return rounds
      .filter((r) => {
        if (sideFilter !== 'ALL' && r.winningSide !== sideFilter) return false;
        if (sourceFilter !== 'ALL' && r.source !== sourceFilter) return false;
        if (q && !r.roundId.toLowerCase().includes(q)) return false;
        return true;
      })
      .slice(0, compact ? 10 : 200);
  }, [rounds, search, sideFilter, sourceFilter, compact]);

  return (
    <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
      <div className="px-5 py-4 border-b border-slate-200 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div>
          <h3 className="text-sm font-semibold text-slate-900">
            {compact ? 'Recent Settled Rounds' : 'Historical SQLite Round Ledger'}
          </h3>
          <p className="text-xs text-slate-500 mt-0.5">
            Round-by-round BIG vs SMALL stakes, participant counts, percentage split, and timestamps
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          {!compact && (
            <>
              <div className="relative">
                <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="text"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="Search Round ID..."
                  className="pl-8 pr-3 py-1.5 text-xs bg-slate-50 border border-slate-200 rounded-lg text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600 w-44 font-mono"
                />
              </div>

              <div className="flex items-center p-0.5 bg-slate-100 rounded-lg">
                {(['ALL', 'BIG', 'SMALL'] as const).map((tab) => (
                  <button
                    key={tab}
                    type="button"
                    onClick={() => setSideFilter(tab)}
                    className={`px-2.5 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                      sideFilter === tab
                        ? 'bg-white text-slate-900 shadow-xs'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    {tab === 'ALL' ? 'All Sides' : `${tab} Only`}
                  </button>
                ))}
              </div>

              <select
                value={sourceFilter}
                onChange={(e) => setSourceFilter(e.target.value)}
                aria-label="Filter by source"
                className="px-2.5 py-1.5 text-xs bg-white border border-slate-200 rounded-lg text-slate-700 focus:outline-none focus:ring-2 focus:ring-blue-600/20"
              >
                <option value="ALL">All Sources</option>
                <option value="SIMULATED">Simulated 30s</option>
                <option value="CHROME_BRIDGE">Chrome Bridge</option>
                <option value="SCREEN_VISION">Screen Watch</option>
              </select>
            </>
          )}

          <a
            href="/api/export.csv"
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 transition-colors whitespace-nowrap shrink-0"
          >
            <Download className="w-3.5 h-3.5" />
            Export CSV
          </a>

          {compact && onViewAll ? (
            <button
              type="button"
              onClick={onViewAll}
              className="px-3 py-1.5 text-xs font-medium text-blue-700 bg-blue-50 hover:bg-blue-100 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              View All ({rounds.length})
            </button>
          ) : null}

          {!compact && onClearHistory ? (
            <button
              type="button"
              onClick={onClearHistory}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-red-700 bg-white border border-red-200 rounded-lg hover:bg-red-50 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Trash2 className="w-3.5 h-3.5" />
              Clear DB
            </button>
          ) : null}
        </div>
      </div>

      <div className="overflow-x-auto">
        <table className="w-full text-left border-collapse">
          <thead>
            <tr className="border-b border-slate-200 bg-slate-50/70 text-[11px] font-semibold text-slate-500">
              <th className="py-2.5 px-4 whitespace-nowrap">Round ID</th>
              <th className="py-2.5 px-4 whitespace-nowrap">Timestamp</th>
              <th className="py-2.5 px-4 whitespace-nowrap">Source</th>
              <th className="py-2.5 px-4 text-right whitespace-nowrap">BIG Stake</th>
              <th className="py-2.5 px-4 text-right whitespace-nowrap">SMALL Stake</th>
              <th className="py-2.5 px-4 text-right whitespace-nowrap">Participants (B / S)</th>
              <th className="py-2.5 px-4 text-right whitespace-nowrap">Difference</th>
              <th className="py-2.5 px-4 text-right whitespace-nowrap">Split (B / S)</th>
              <th className="py-2.5 px-4 text-right whitespace-nowrap">Outcome</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100 text-xs">
            {loading ? (
              Array.from({ length: 5 }).map((_, idx) => (
                <tr key={idx} className="h-10">
                  <td colSpan={9} className="px-4 py-2">
                    <div className="h-4 bg-slate-100 rounded w-full animate-pulse" />
                  </td>
                </tr>
              ))
            ) : filtered.length === 0 ? (
              <tr>
                <td colSpan={9} className="py-10 px-4 text-center text-slate-500">
                  No rounds match your current filter. Start the 30s simulation or connect your Chrome window to record live rounds.
                </td>
              </tr>
            ) : (
              filtered.map((row) => (
                <tr
                  key={row.roundId}
                  className="h-10 hover:bg-slate-50/80 transition-colors"
                >
                  <td className="py-2 px-4 font-mono font-medium text-slate-900 whitespace-nowrap">
                    {row.roundId}
                  </td>
                  <td className="py-2 px-4 font-mono text-slate-500 whitespace-nowrap">
                    {formatTime(row.createdAt)}
                  </td>
                  <td className="py-2 px-4 text-slate-600 whitespace-nowrap">
                    {formatSourceLabel(row.source)}
                  </td>
                  <td className="py-2 px-4 font-mono text-right text-blue-700 font-medium whitespace-nowrap">
                    {formatCurrency(row.bigStake)}
                  </td>
                  <td className="py-2 px-4 font-mono text-right text-amber-700 font-medium whitespace-nowrap">
                    {formatCurrency(row.smallStake)}
                  </td>
                  <td className="py-2 px-4 font-mono text-right text-slate-700 whitespace-nowrap">
                    {row.bigParticipants || row.smallParticipants
                      ? `${row.bigParticipants} / ${row.smallParticipants}`
                      : '—'}
                  </td>
                  <td className="py-2 px-4 font-mono text-right text-slate-900 whitespace-nowrap">
                    {row.difference > 0 ? (
                      <span>
                        {formatCurrency(row.difference)}{' '}
                        <span className="text-slate-400 text-[11px]">
                          {row.leadingSide}
                        </span>
                      </span>
                    ) : (
                      '—'
                    )}
                  </td>
                  <td className="py-2 px-4 font-mono text-right text-slate-700 whitespace-nowrap">
                    {row.bigStake + row.smallStake > 0
                      ? `${row.bigPct.toFixed(1)}% / ${row.smallPct.toFixed(1)}%`
                      : '—'}
                  </td>
                  <td className="py-2 px-4 font-mono text-right font-semibold whitespace-nowrap">
                    {row.winningSide ? (
                      <span
                        className={
                          row.winningSide === 'BIG'
                            ? 'text-blue-700'
                            : 'text-amber-700'
                        }
                      >
                        {row.winningSide}
                        {row.winningNumber !== null ? ` · ${row.winningNumber}` : ''}
                      </span>
                    ) : (
                      <span className="text-slate-400">Pending</span>
                    )}
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
    </section>
  );
}
