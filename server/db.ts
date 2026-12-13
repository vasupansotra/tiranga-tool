import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { DataSourceMode, RoundRecord, RoundSide, SummaryStats } from '../src/types.ts';

const dataDir = path.resolve(process.cwd(), 'data');
if (!fs.existsSync(dataDir)) {
  fs.mkdirSync(dataDir, { recursive: true });
}

const dbPath = path.join(dataDir, 'wingo_analytics.db');
const db = new DatabaseSync(dbPath);

db.exec(`
  PRAGMA journal_mode = WAL;
  CREATE TABLE IF NOT EXISTS rounds (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    round_id TEXT NOT NULL UNIQUE,
    source TEXT NOT NULL DEFAULT 'SIMULATED',
    big_stake REAL NOT NULL DEFAULT 0,
    small_stake REAL NOT NULL DEFAULT 0,
    big_participants INTEGER NOT NULL DEFAULT 0,
    small_participants INTEGER NOT NULL DEFAULT 0,
    difference REAL NOT NULL DEFAULT 0,
    leading_side TEXT NOT NULL DEFAULT 'TIED',
    big_pct REAL NOT NULL DEFAULT 50,
    small_pct REAL NOT NULL DEFAULT 50,
    winning_number INTEGER,
    winning_side TEXT,
    created_at TEXT NOT NULL
  );

  CREATE INDEX IF NOT EXISTS idx_rounds_created_at ON rounds(created_at DESC);
  CREATE INDEX IF NOT EXISTS idx_rounds_source ON rounds(source);

  CREATE TABLE IF NOT EXISTS settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );
`);

export function getOrCreateBridgeToken(generator: () => string): string {
  const existing = db
    .prepare('SELECT value FROM settings WHERE key = ?')
    .get('bridge_token') as unknown as { value: string } | undefined;
  if (existing?.value) return existing.value;

  const token = generator();
  db.prepare('INSERT INTO settings (key, value) VALUES (?, ?)').run(
    'bridge_token',
    token
  );
  return token;
}

export function getSavedMode(): DataSourceMode {
  const existing = db
    .prepare('SELECT value FROM settings WHERE key = ?')
    .get('active_mode') as unknown as { value: string } | undefined;
  if (
    existing?.value === 'SIMULATED' ||
    existing?.value === 'CHROME_BRIDGE' ||
    existing?.value === 'SCREEN_VISION'
  ) {
    return existing.value;
  }

  // If no explicit mode was saved yet but real live rounds were recorded, preserve live mode
  const hasVision = db
    .prepare("SELECT 1 as ok FROM rounds WHERE source = 'SCREEN_VISION' LIMIT 1")
    .get() as unknown as { ok: number } | undefined;
  if (hasVision?.ok) {
    saveActiveMode('SCREEN_VISION');
    return 'SCREEN_VISION';
  }

  const hasBridge = db
    .prepare("SELECT 1 as ok FROM rounds WHERE source = 'CHROME_BRIDGE' LIMIT 1")
    .get() as unknown as { ok: number } | undefined;
  if (hasBridge?.ok) {
    saveActiveMode('CHROME_BRIDGE');
    return 'CHROME_BRIDGE';
  }

  return 'SIMULATED';
}

export function saveActiveMode(mode: DataSourceMode): void {
  db.prepare(
    'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value'
  ).run('active_mode', mode);
}

interface RoundRow {
  id: number;
  round_id: string;
  source: string;
  big_stake: number;
  small_stake: number;
  big_participants: number;
  small_participants: number;
  difference: number;
  leading_side: string;
  big_pct: number;
  small_pct: number;
  winning_number: number | null;
  winning_side: string | null;
  created_at: string;
}

function mapRow(row: RoundRow): RoundRecord {
  return {
    id: row.id,
    roundId: row.round_id,
    source: row.source as DataSourceMode,
    bigStake: row.big_stake,
    smallStake: row.small_stake,
    bigParticipants: row.big_participants,
    smallParticipants: row.small_participants,
    difference: row.difference,
    leadingSide: row.leading_side as RoundSide | 'TIED',
    bigPct: row.big_pct,
    smallPct: row.small_pct,
    winningNumber: row.winning_number,
    winningSide: row.winning_side as RoundSide | null,
    createdAt: row.created_at,
  };
}

export function computeMetrics(
  bigStake: number,
  smallStake: number
): {
  difference: number;
  leadingSide: RoundSide | 'TIED';
  bigPct: number;
  smallPct: number;
} {
  const safeBig = Math.max(0, Number(bigStake) || 0);
  const safeSmall = Math.max(0, Number(smallStake) || 0);
  const total = safeBig + safeSmall;
  const difference = Math.abs(safeBig - safeSmall);
  const leadingSide: RoundSide | 'TIED' =
    safeBig > safeSmall ? 'BIG' : safeSmall > safeBig ? 'SMALL' : 'TIED';
  const bigPct = total > 0 ? Number(((safeBig / total) * 100).toFixed(2)) : 50;
  const smallPct = total > 0 ? Number((100 - bigPct).toFixed(2)) : 50;

  return { difference, leadingSide, bigPct, smallPct };
}

export function upsertRound(record: Omit<RoundRecord, 'id'>): RoundRecord {
  const stmt = db.prepare(`
    INSERT INTO rounds (
      round_id, source, big_stake, small_stake,
      big_participants, small_participants, difference, leading_side,
      big_pct, small_pct, winning_number, winning_side, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(round_id) DO UPDATE SET
      source = excluded.source,
      big_stake = CASE WHEN excluded.big_stake > 0 THEN excluded.big_stake ELSE rounds.big_stake END,
      small_stake = CASE WHEN excluded.small_stake > 0 THEN excluded.small_stake ELSE rounds.small_stake END,
      big_participants = CASE WHEN excluded.big_participants > 0 THEN excluded.big_participants ELSE rounds.big_participants END,
      small_participants = CASE WHEN excluded.small_participants > 0 THEN excluded.small_participants ELSE rounds.small_participants END,
      difference = CASE WHEN (excluded.big_stake + excluded.small_stake) > 0 THEN excluded.difference ELSE rounds.difference END,
      leading_side = CASE WHEN (excluded.big_stake + excluded.small_stake) > 0 THEN excluded.leading_side ELSE rounds.leading_side END,
      big_pct = CASE WHEN (excluded.big_stake + excluded.small_stake) > 0 THEN excluded.big_pct ELSE rounds.big_pct END,
      small_pct = CASE WHEN (excluded.big_stake + excluded.small_stake) > 0 THEN excluded.small_pct ELSE rounds.small_pct END,
      winning_number = COALESCE(excluded.winning_number, rounds.winning_number),
      winning_side = COALESCE(excluded.winning_side, rounds.winning_side)
  `);

  stmt.run(
    record.roundId,
    record.source,
    record.bigStake,
    record.smallStake,
    record.bigParticipants,
    record.smallParticipants,
    record.difference,
    record.leadingSide,
    record.bigPct,
    record.smallPct,
    record.winningNumber,
    record.winningSide,
    record.createdAt
  );

  const row = db
    .prepare('SELECT * FROM rounds WHERE round_id = ?')
    .get(record.roundId) as unknown as RoundRow;

  return mapRow(row);
}

export function getRecentRounds(options?: {
  limit?: number;
  source?: string;
  side?: string;
  query?: string;
}): RoundRecord[] {
  const limit = Math.min(Math.max(options?.limit ?? 60, 1), 500);
  const clauses: string[] = [];
  const params: Array<string | number> = [];

  if (options?.source && options.source !== 'ALL') {
    clauses.push('source = ?');
    params.push(options.source);
  }
  if (options?.side && (options.side === 'BIG' || options.side === 'SMALL')) {
    clauses.push('winning_side = ?');
    params.push(options.side);
  }
  if (options?.query && options.query.trim()) {
    clauses.push('round_id LIKE ?');
    params.push(`%${options.query.trim()}%`);
  }

  const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
  params.push(limit);

  const rows = db
    .prepare(`SELECT * FROM rounds ${where} ORDER BY LENGTH(round_id) DESC, round_id DESC, id DESC LIMIT ?`)
    .all(...params) as unknown as RoundRow[];

  return rows.map(mapRow);
}

export function getSummaryStats(sourceFilter?: string): SummaryStats {
  const where =
    sourceFilter && sourceFilter !== 'ALL' ? 'WHERE source = ?' : '';
  const params = sourceFilter && sourceFilter !== 'ALL' ? [sourceFilter] : [];

  const rows = db
    .prepare(`SELECT * FROM rounds ${where} ORDER BY LENGTH(round_id) DESC, round_id DESC, id DESC LIMIT 200`)
    .all(...params) as unknown as RoundRow[];

  if (rows.length === 0) {
    return {
      totalRounds: 0,
      bigWins: 0,
      smallWins: 0,
      bigWinRate: 50,
      avgBigStake: 0,
      avgSmallStake: 0,
      totalVolume: 0,
      currentStreakSide: null,
      currentStreakCount: 0,
    };
  }

  let bigWins = 0;
  let smallWins = 0;
  let bigStakeSum = 0;
  let smallStakeSum = 0;
  let stakeRows = 0;

  for (const r of rows) {
    if (r.winning_side === 'BIG') bigWins++;
    if (r.winning_side === 'SMALL') smallWins++;
    if (r.big_stake > 0 || r.small_stake > 0) {
      bigStakeSum += r.big_stake;
      smallStakeSum += r.small_stake;
      stakeRows++;
    }
  }

  const settledCount = bigWins + smallWins;
  const bigWinRate =
    settledCount > 0 ? Number(((bigWins / settledCount) * 100).toFixed(1)) : 50;

  let currentStreakSide: RoundSide | null = null;
  let currentStreakCount = 0;
  for (const r of rows) {
    if (r.winning_side === 'BIG' || r.winning_side === 'SMALL') {
      if (!currentStreakSide) {
        currentStreakSide = r.winning_side;
        currentStreakCount = 1;
      } else if (r.winning_side === currentStreakSide) {
        currentStreakCount++;
      } else {
        break;
      }
    }
  }

  return {
    totalRounds: rows.length,
    bigWins,
    smallWins,
    bigWinRate,
    avgBigStake: stakeRows > 0 ? Math.round(bigStakeSum / stakeRows) : 0,
    avgSmallStake: stakeRows > 0 ? Math.round(smallStakeSum / stakeRows) : 0,
    totalVolume: Math.round(bigStakeSum + smallStakeSum),
    currentStreakSide,
    currentStreakCount,
  };
}

export function clearRounds(source?: string): void {
  if (source && source !== 'ALL') {
    db.prepare('DELETE FROM rounds WHERE source = ?').run(source);
  } else {
    db.prepare('DELETE FROM rounds').run();
  }
}

export function pruneFutureVisionRounds(activeRoundId: string): void {
  if (!/^\d+$/.test(activeRoundId)) return;
  const rows = db
    .prepare("SELECT round_id FROM rounds WHERE source = 'SCREEN_VISION'")
    .all() as unknown as Array<{ round_id: string }>;

  const activeBig = BigInt(activeRoundId);
  const del = db.prepare('DELETE FROM rounds WHERE round_id = ?');
  for (const r of rows) {
    if (!/^\d+$/.test(r.round_id)) {
      del.run(r.round_id);
      continue;
    }
    try {
      const val = BigInt(r.round_id);
      // Remove corrupted IDs from future slots, wrong length, or wildly wrong prefixes
      if (r.round_id.length !== activeRoundId.length || val >= activeBig) {
        del.run(r.round_id);
      }
    } catch {
      del.run(r.round_id);
    }
  }
}

export function seedInitialSimulatedRoundsIfEmpty(): void {
  const countRow = db
    .prepare('SELECT COUNT(*) as cnt FROM rounds')
    .get() as unknown as { cnt: number };

  if (countRow.cnt > 0) return;

  const now = Date.now();
  const baseDatePrefix = new Date(now).toISOString().slice(0, 10).replace(/-/g, '');
  const startSeq = 1001;

  for (let i = 15; i >= 1; i--) {
    const roundSeq = startSeq + (15 - i);
    const roundId = `${baseDatePrefix}30${String(roundSeq).padStart(4, '0')}`;
    const bigStake = Math.round(24000 + Math.random() * 58000);
    const smallStake = Math.round(22000 + Math.random() * 56000);
    const bigParticipants = Math.round(85 + bigStake / 420 + Math.random() * 25);
    const smallParticipants = Math.round(80 + smallStake / 410 + Math.random() * 25);
    const winningNumber = Math.floor(Math.random() * 10);
    const winningSide: RoundSide = winningNumber >= 5 ? 'BIG' : 'SMALL';
    const metrics = computeMetrics(bigStake, smallStake);
    const createdAt = new Date(now - i * 30_000).toISOString();

    upsertRound({
      roundId,
      source: 'SIMULATED',
      bigStake,
      smallStake,
      bigParticipants,
      smallParticipants,
      difference: metrics.difference,
      leadingSide: metrics.leadingSide,
      bigPct: metrics.bigPct,
      smallPct: metrics.smallPct,
      winningNumber,
      winningSide,
      createdAt,
    });
  }
}

export function getNextSimulatedRoundId(): string {
  const latest = db
    .prepare("SELECT round_id FROM rounds WHERE source = 'SIMULATED' ORDER BY id DESC LIMIT 1")
    .get() as unknown as { round_id: string } | undefined;

  const datePrefix = new Date().toISOString().slice(0, 10).replace(/-/g, '');
  if (!latest) {
    return `${datePrefix}301001`;
  }

  const tail = parseInt(latest.round_id.slice(-4), 10);
  const nextSeq = Number.isFinite(tail) ? tail + 1 : 1001;
  return `${datePrefix}30${String(nextSeq).padStart(4, '0')}`;
}
