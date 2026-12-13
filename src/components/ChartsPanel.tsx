import { useEffect, useMemo, useRef } from 'react';
import Chart from 'chart.js/auto';
import type { LiveRoundState, RoundRecord } from '../types.ts';

interface ChartsPanelProps {
  live: LiveRoundState;
  rounds: RoundRecord[];
}

function formatCompactCurrency(value: number): string {
  if (value >= 1_000_000) return `₹${(value / 1_000_000).toFixed(2)}M`;
  if (value >= 1_000) return `₹${(value / 1_000).toFixed(1)}k`;
  return `₹${Math.round(value)}`;
}

export function ChartsPanel({ live, rounds }: ChartsPanelProps) {
  const barCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const splitCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const trendCanvasRef = useRef<HTMLCanvasElement | null>(null);

  const barChartRef = useRef<Chart | null>(null);
  const splitChartRef = useRef<Chart | null>(null);
  const trendChartRef = useRef<Chart | null>(null);

  const { orderedRounds, useStakeCharts, outcomeBigPct, outcomeSmallPct } =
    useMemo(() => {
      const activeRounds =
        live.source !== 'SIMULATED'
          ? rounds.filter((r) => r.source === live.source)
          : rounds.filter((r) => r.source === 'SIMULATED');

      const roundsWithStakes = activeRounds.filter(
        (r) => r.bigStake > 0 || r.smallStake > 0
      );
      const stakeMode = roundsWithStakes.length > 0;

      const ordered = (stakeMode ? roundsWithStakes : activeRounds)
        .slice(0, 14)
        .reverse();

      const bigWinsCount = activeRounds
        .slice(0, 30)
        .filter((r) => r.winningSide === 'BIG').length;
      const smallWinsCount = activeRounds
        .slice(0, 30)
        .filter((r) => r.winningSide === 'SMALL').length;
      const totalOutcomeCount = bigWinsCount + smallWinsCount;
      const oBigPct =
        totalOutcomeCount > 0
          ? Number(((bigWinsCount / totalOutcomeCount) * 100).toFixed(1))
          : 50;
      const oSmallPct = Number((100 - oBigPct).toFixed(1));

      return {
        orderedRounds: ordered,
        useStakeCharts: stakeMode,
        outcomeBigPct: oBigPct,
        outcomeSmallPct: oSmallPct,
      };
    }, [rounds, live.source]);

  useEffect(() => {
    const canvas = barCanvasRef.current;
    if (!canvas) return;

    const labels = orderedRounds.map((r) => `...${r.roundId.slice(-4)}`);
    const bigData = useStakeCharts
      ? orderedRounds.map((r) => r.bigStake)
      : orderedRounds.map((r) => (r.winningSide === 'BIG' ? r.winningNumber ?? 7 : 0));
    const smallData = useStakeCharts
      ? orderedRounds.map((r) => r.smallStake)
      : orderedRounds.map((r) => (r.winningSide === 'SMALL' ? Math.max(1, r.winningNumber ?? 2) : 0));

    if (barChartRef.current) {
      barChartRef.current.data.labels = labels;
      barChartRef.current.data.datasets[0].label = useStakeCharts
        ? 'BIG Stake'
        : 'BIG Draw (5–9)';
      barChartRef.current.data.datasets[1].label = useStakeCharts
        ? 'SMALL Stake'
        : 'SMALL Draw (0–4)';
      barChartRef.current.data.datasets[0].data = bigData;
      barChartRef.current.data.datasets[1].data = smallData;
      barChartRef.current.update('none');
      return;
    }

    barChartRef.current = new Chart(canvas, {
      type: 'bar',
      data: {
        labels,
        datasets: [
          {
            label: useStakeCharts ? 'BIG Stake' : 'BIG Draw (5–9)',
            data: bigData,
            backgroundColor: '#2563EB',
            borderRadius: 4,
            barPercentage: 0.72,
            categoryPercentage: 0.75,
          },
          {
            label: useStakeCharts ? 'SMALL Stake' : 'SMALL Draw (0–4)',
            data: smallData,
            backgroundColor: '#D97706',
            borderRadius: 4,
            barPercentage: 0.72,
            categoryPercentage: 0.75,
          },
        ],
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        animation: false,
        interaction: { mode: 'index', intersect: false },
        plugins: {
          legend: {
            position: 'top',
            align: 'end',
            labels: {
              boxWidth: 10,
              boxHeight: 10,
              usePointStyle: true,
              pointStyle: 'rectRounded',
              color: '#475569',
              font: { family: 'DM Sans, sans-serif', size: 12 },
            },
          },
          tooltip: {
            backgroundColor: '#0F172A',
            titleFont: { family: 'JetBrains Mono, monospace', size: 12 },
            bodyFont: { family: 'JetBrains Mono, monospace', size: 12 },
            padding: 10,
            callbacks: {
              label: (ctx) =>
                useStakeCharts
                  ? `${ctx.dataset.label}: ₹${Number(ctx.parsed.y).toLocaleString('en-IN')}`
                  : `${ctx.dataset.label}: ${Number(ctx.parsed.y) > 0 ? 'Won' : '—'}`,
            },
          },
        },
        scales: {
          x: {
            grid: { display: false },
            ticks: {
              color: '#64748B',
              font: { family: 'JetBrains Mono, monospace', size: 11 },
            },
          },
          y: {
            beginAtZero: true,
            grid: { color: 'rgba(148, 163, 184, 0.16)' },
            ticks: {
              color: '#64748B',
              font: { family: 'JetBrains Mono, monospace', size: 11 },
              callback: (v) =>
                useStakeCharts ? formatCompactCurrency(Number(v)) : `${v}`,
            },
          },
        },
      },
    });
  }, [orderedRounds, useStakeCharts]);

  useEffect(() => {
    const canvas = splitCanvasRef.current;
    if (!canvas) return;

    const hasStake = live.bigStake + live.smallStake > 0;
    const data = hasStake
      ? [live.bigPct, live.smallPct]
      : [outcomeBigPct, outcomeSmallPct];

    if (splitChartRef.current) {
      splitChartRef.current.data.datasets[0].data = data;
      splitChartRef.current.update('none');
      return;
    }

    splitChartRef.current = new Chart(canvas, {
      type: 'doughnut',
      data: {
        labels: ['BIG Share %', 'SMALL Share %'],
        datasets: [
          {
            data,
            backgroundColor: ['#2563EB', '#D97706'],
            borderColor: '#FFFFFF',
            borderWidth: 2,
            hoverOffset: 2,
          },
        ],
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        animation: false,
        cutout: '70%',
        plugins: {
          legend: { display: false },
          tooltip: {
            backgroundColor: '#0F172A',
            bodyFont: { family: 'JetBrains Mono, monospace', size: 12 },
            callbacks: {
              label: (ctx) => `${ctx.label}: ${Number(ctx.parsed).toFixed(1)}%`,
            },
          },
        },
      },
    });
  }, [live.bigPct, live.smallPct, live.bigStake, live.smallStake, outcomeBigPct, outcomeSmallPct]);

  useEffect(() => {
    const canvas = trendCanvasRef.current;
    if (!canvas) return;

    const labels = orderedRounds.map((r) => `...${r.roundId.slice(-4)}`);
    // When stakes are hidden on external site, compute cumulative BIG win rate %
    let bigSeen = 0;
    const bigShareSeries = orderedRounds.map((r, idx) => {
      if (useStakeCharts) return r.bigPct;
      if (r.winningSide === 'BIG') bigSeen += 1;
      return Number(((bigSeen / (idx + 1)) * 100).toFixed(1));
    });
    const fiftyLine = orderedRounds.map(() => 50);

    if (trendChartRef.current) {
      trendChartRef.current.data.labels = labels;
      trendChartRef.current.data.datasets[0].label = useStakeCharts
        ? 'BIG Stake Share %'
        : 'BIG Win Rate %';
      trendChartRef.current.data.datasets[0].data = bigShareSeries;
      trendChartRef.current.data.datasets[1].data = fiftyLine;
      trendChartRef.current.update('none');
      return;
    }

    trendChartRef.current = new Chart(canvas, {
      type: 'line',
      data: {
        labels,
        datasets: [
          {
            label: useStakeCharts ? 'BIG Stake Share %' : 'BIG Win Rate %',
            data: bigShareSeries,
            borderColor: '#2563EB',
            backgroundColor: 'rgba(37, 99, 235, 0.08)',
            fill: true,
            tension: 0.28,
            pointRadius: 3,
            pointBackgroundColor: '#2563EB',
            borderWidth: 2,
          },
          {
            label: '50% Parity',
            data: fiftyLine,
            borderColor: '#94A3B8',
            borderDash: [4, 4],
            borderWidth: 1,
            pointRadius: 0,
            fill: false,
          },
        ],
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        animation: false,
        plugins: {
          legend: {
            position: 'top',
            align: 'end',
            labels: {
              boxWidth: 10,
              boxHeight: 10,
              color: '#475569',
              font: { family: 'DM Sans, sans-serif', size: 12 },
            },
          },
          tooltip: {
            backgroundColor: '#0F172A',
            bodyFont: { family: 'JetBrains Mono, monospace', size: 12 },
            callbacks: {
              label: (ctx) => `${ctx.dataset.label}: ${Number(ctx.parsed.y).toFixed(1)}%`,
            },
          },
        },
        scales: {
          x: {
            grid: { display: false },
            ticks: {
              color: '#64748B',
              font: { family: 'JetBrains Mono, monospace', size: 11 },
            },
          },
          y: {
            min: 0,
            max: 100,
            grid: { color: 'rgba(148, 163, 184, 0.16)' },
            ticks: {
              stepSize: 25,
              color: '#64748B',
              font: { family: 'JetBrains Mono, monospace', size: 11 },
              callback: (v) => `${v}%`,
            },
          },
        },
      },
    });
  }, [orderedRounds, useStakeCharts]);

  useEffect(() => {
    return () => {
      barChartRef.current?.destroy();
      splitChartRef.current?.destroy();
      trendChartRef.current?.destroy();
      barChartRef.current = null;
      splitChartRef.current = null;
      trendChartRef.current = null;
    };
  }, []);

  const displayBigPct =
    live.bigStake + live.smallStake > 0 ? live.bigPct : outcomeBigPct;
  const displaySmallPct =
    live.bigStake + live.smallStake > 0 ? live.smallPct : outcomeSmallPct;

  return (
    <div className="grid grid-cols-1 xl:grid-cols-12 gap-5">
      <div className="xl:col-span-6 bg-white border border-slate-200 rounded-xl p-5 flex flex-col">
        <div className="flex items-baseline justify-between gap-4 mb-4">
          <div>
            <h3 className="text-sm font-semibold text-slate-900">
              {useStakeCharts
                ? 'BIG vs SMALL Stake Comparison'
                : 'BIG vs SMALL Live Draw Sequence'}
            </h3>
            <p className="text-xs text-slate-500 mt-0.5">
              {useStakeCharts
                ? 'Round-by-round total pool volume across the latest 14 settled rounds'
                : 'Drawn digits (0–4 SMALL, 5–9 BIG) observed across the latest 14 rounds'}
            </p>
          </div>
          <span className="font-mono text-xs text-slate-500 whitespace-nowrap">
            {orderedRounds.length} rounds
          </span>
        </div>
        {orderedRounds.length === 0 ? (
          <div className="h-64 flex items-center justify-center text-sm text-slate-400 border border-dashed border-slate-200 rounded-lg">
            Waiting for settled round data to plot comparison bars.
          </div>
        ) : (
          <div className="h-64 relative">
            <canvas ref={barCanvasRef} />
          </div>
        )}
      </div>

      <div className="xl:col-span-6 bg-white border border-slate-200 rounded-xl p-5 grid grid-cols-1 md:grid-cols-12 gap-5">
        <div className="md:col-span-4 flex flex-col justify-between border-b md:border-b-0 md:border-r border-slate-100 pb-4 md:pb-0 md:pr-4">
          <div>
            <h3 className="text-sm font-semibold text-slate-900">
              {live.bigStake + live.smallStake > 0 ? 'Current Pool Split' : 'Win Split Ratio'}
            </h3>
            <p className="text-xs text-slate-500 mt-0.5">
              {live.bigStake + live.smallStake > 0
                ? 'Live stake ratio'
                : 'Last 30 observed draws'}
            </p>
          </div>
          <div className="h-36 relative my-2">
            <canvas ref={splitCanvasRef} />
            <div className="absolute inset-0 flex flex-col items-center justify-center pointer-events-none">
              <span className="font-mono text-base font-semibold text-slate-900">
                {displayBigPct.toFixed(1)}%
              </span>
              <span className="text-[11px] text-slate-500">BIG</span>
            </div>
          </div>
          <div className="space-y-1.5 text-xs">
            <div className="flex items-center justify-between">
              <span className="text-slate-600 flex items-center gap-1.5">
                <span className="w-2.5 h-2.5 rounded-xs bg-blue-600 inline-block" />
                BIG
              </span>
              <span className="font-mono font-medium text-slate-900">
                {displayBigPct.toFixed(1)}%
              </span>
            </div>
            <div className="flex items-center justify-between">
              <span className="text-slate-600 flex items-center gap-1.5">
                <span className="w-2.5 h-2.5 rounded-xs bg-amber-600 inline-block" />
                SMALL
              </span>
              <span className="font-mono font-medium text-slate-900">
                {displaySmallPct.toFixed(1)}%
              </span>
            </div>
          </div>
        </div>

        <div className="md:col-span-8 flex flex-col">
          <div className="mb-3">
            <h3 className="text-sm font-semibold text-slate-900">
              {useStakeCharts ? 'BIG Share Dominance Trend' : 'BIG Win Dominance Trend'}
            </h3>
            <p className="text-xs text-slate-500 mt-0.5">
              {useStakeCharts
                ? 'Percentage of total pool allocated to BIG relative to 50% parity'
                : 'Rolling percentage of BIG outcomes relative to 50% parity'}
            </p>
          </div>
          {orderedRounds.length === 0 ? (
            <div className="h-52 flex items-center justify-center text-sm text-slate-400 border border-dashed border-slate-200 rounded-lg">
              Trend line populates as rounds settle.
            </div>
          ) : (
            <div className="h-52 relative">
              <canvas ref={trendCanvasRef} />
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
