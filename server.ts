import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import cors from 'cors';
import dotenv from 'dotenv';
import express from 'express';
import { createServer as createViteServer } from 'vite';
import { WebSocket, WebSocketServer } from 'ws';
import {
  clearRounds,
  computeMetrics,
  getNextSimulatedRoundId,
  getOrCreateBridgeToken,
  getRecentRounds,
  getSavedMode,
  getSummaryStats,
  pruneFutureVisionRounds,
  saveActiveMode,
  seedInitialSimulatedRoundsIfEmpty,
  upsertRound,
} from './server/db.ts';
import { extractWinGoFromFrame } from './server/gemini.ts';
import type {
  BridgeDiagnostics,
  DataSourceMode,
  LiveRoundState,
  RoundRecord,
  RoundSide,
  WsServerPayload,
} from './src/types.ts';

dotenv.config();

const PORT = 3000;
const BRIDGE_TOKEN =
  process.env.BRIDGE_TOKEN ||
  getOrCreateBridgeToken(() => crypto.randomBytes(12).toString('hex'));

const bridgeStats: BridgeDiagnostics = {
  ingestCount: 0,
  lastIngestAt: null,
  lastRoundId: null,
  lastMessage: null,
};
let lastVisionScanAt: string | null = null;

seedInitialSimulatedRoundsIfEmpty();

let activeMode: DataSourceMode = getSavedMode();
let simulationRunning = true;

function isWinGo30s10005Id(id: string): boolean {
  return /^\d{8}10005\d{4}$/.test(id.trim());
}

function getUtcWinGo30sPeriod(timestampMs: number): {
  datePrefix: string;
  activeSeq: number;
  activeRoundId: string;
  secondsRemaining: number;
} {
  const d = new Date(timestampMs);
  const yyyy = d.getUTCFullYear();
  const mm = String(d.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(d.getUTCDate()).padStart(2, '0');
  const datePrefix = `${yyyy}${mm}${dd}`;
  const secOfDay =
    d.getUTCHours() * 3600 + d.getUTCMinutes() * 60 + d.getUTCSeconds();
  const activeSeq = Math.floor(secOfDay / 30) + 1;
  const activeRoundId = `${datePrefix}10005${String(activeSeq).padStart(4, '0')}`;
  const secondsRemaining = 30 - (secOfDay % 30);
  return { datePrefix, activeSeq, activeRoundId, secondsRemaining };
}

function getScopedRoundsAndSummary(mode: DataSourceMode) {
  return {
    rounds: getRecentRounds({ limit: 100, source: mode }),
    summary: getSummaryStats(mode),
  };
}

function createNewSimRoundState(): LiveRoundState {
  const roundId = getNextSimulatedRoundId();
  const initialBig = Math.round(1200 + Math.random() * 2400);
  const initialSmall = Math.round(1100 + Math.random() * 2400);
  const metrics = computeMetrics(initialBig, initialSmall);
  const recent = getRecentRounds({ limit: 1, source: 'SIMULATED' });

  return {
    roundId,
    source: 'SIMULATED',
    status: 'OPEN',
    secondsRemaining: 30,
    bigStake: initialBig,
    smallStake: initialSmall,
    bigParticipants: Math.round(8 + Math.random() * 14),
    smallParticipants: Math.round(7 + Math.random() * 14),
    difference: metrics.difference,
    leadingSide: metrics.leadingSide,
    bigPct: metrics.bigPct,
    smallPct: metrics.smallPct,
    lastWinningNumber: recent[0]?.winningNumber ?? null,
    lastWinningSide: recent[0]?.winningSide ?? null,
    updatedAt: new Date().toISOString(),
    stakesVisibleOnSource: true,
    note: 'Simulated 30-second WinGo market feed active.',
  };
}

function createInitialLiveStateForMode(mode: DataSourceMode): LiveRoundState {
  if (mode === 'SIMULATED') {
    return { ...simState };
  }
  const utcNow = getUtcWinGo30sPeriod(Date.now());
  const recentLive = getRecentRounds({ limit: 1, source: mode });

  return {
    roundId: utcNow.activeRoundId,
    source: mode,
    status: utcNow.secondsRemaining <= 5 ? 'LOCKED' : 'OBSERVING',
    secondsRemaining: utcNow.secondsRemaining,
    bigStake: 0,
    smallStake: 0,
    bigParticipants: 0,
    smallParticipants: 0,
    difference: 0,
    leadingSide: 'TIED',
    bigPct: 50,
    smallPct: 50,
    lastWinningNumber: recentLive[0]?.winningNumber ?? null,
    lastWinningSide: recentLive[0]?.winningSide ?? null,
    lastWinningRoundId: recentLive[0]?.roundId ?? null,
    updatedAt: new Date().toISOString(),
    stakesVisibleOnSource: false,
    note:
      mode === 'CHROME_BRIDGE'
        ? 'tiranagam.ai WinGo 30s clock active — awaiting Chrome Bridge packets.'
        : 'tiranagam.ai WinGo 30s clock active — connect Watch Chrome Window or Option B Bridge.',
  };
}

let simState: LiveRoundState = createNewSimRoundState();
let liveState: LiveRoundState = createInitialLiveStateForMode(activeMode);

const app = express();
app.set('trust proxy', 1);
app.use(
  cors({
    origin: true,
    credentials: true,
  })
);
app.use(express.json({ limit: '8mb' }));

const server = http.createServer(app);
const wss = new WebSocketServer({ server, path: '/ws' });

const peers = new Map<string, { socket: WebSocket; hasMedia: boolean }>();

function broadcast(payload: WsServerPayload): void {
  const serialized = JSON.stringify({
    ...payload,
    serverTimeMs: payload.serverTimeMs ?? Date.now(),
  });
  for (const client of wss.clients) {
    if (client.readyState === WebSocket.OPEN) {
      client.send(serialized);
    }
  }
}

wss.on('connection', (socket) => {
  const peerId = crypto.randomUUID();
  peers.set(peerId, { socket, hasMedia: false });

  const { rounds, summary } = getScopedRoundsAndSummary(activeMode);
  const initPayload: WsServerPayload = {
    type: 'init',
    clientPeerId: peerId,
    serverTimeMs: Date.now(),
    mode: activeMode,
    simulationRunning,
    bridgeToken: BRIDGE_TOKEN,
    bridgeStats,
    lastVisionScanAt,
    live: liveState,
    rounds,
    summary,
  };
  socket.send(JSON.stringify(initPayload));

  // Inform new peer about existing WebRTC peers on the server
  for (const [otherId, info] of peers.entries()) {
    if (otherId !== peerId && info.socket.readyState === WebSocket.OPEN) {
      socket.send(
        JSON.stringify({
          type: 'rtc:peer-joined',
          fromPeerId: otherId,
          hasMedia: info.hasMedia,
        })
      );
      info.socket.send(
        JSON.stringify({
          type: 'rtc:peer-joined',
          fromPeerId: peerId,
          hasMedia: false,
        })
      );
    }
  }

  socket.on('message', (raw) => {
    try {
      const msg = JSON.parse(String(raw)) as {
        type?: string;
        hasMedia?: boolean;
        toPeerId?: string;
        signalType?: 'offer' | 'answer' | 'ice';
        sdp?: RTCSessionDescriptionInit;
        candidate?: RTCIceCandidateInit;
      };

      if (msg.type === 'rtc:announce') {
        const entry = peers.get(peerId);
        if (entry) entry.hasMedia = Boolean(msg.hasMedia);
        for (const [otherId, info] of peers.entries()) {
          if (otherId !== peerId && info.socket.readyState === WebSocket.OPEN) {
            info.socket.send(
              JSON.stringify({
                type: 'rtc:peer-joined',
                fromPeerId: peerId,
                hasMedia: Boolean(msg.hasMedia),
              })
            );
          }
        }
      } else if (msg.type === 'rtc:signal' && msg.toPeerId) {
        const target = peers.get(msg.toPeerId);
        if (target && target.socket.readyState === WebSocket.OPEN) {
          target.socket.send(
            JSON.stringify({
              type: 'rtc:signal',
              fromPeerId: peerId,
              toPeerId: msg.toPeerId,
              signalType: msg.signalType,
              sdp: msg.sdp,
              candidate: msg.candidate,
            })
          );
        }
      }
    } catch {
      // Ignore malformed client signaling frame
    }
  });

  socket.on('close', () => {
    peers.delete(peerId);
    for (const [, info] of peers.entries()) {
      if (info.socket.readyState === WebSocket.OPEN) {
        info.socket.send(
          JSON.stringify({
            type: 'rtc:peer-left',
            fromPeerId: peerId,
          })
        );
      }
    }
  });
});

// 1-second server-authoritative WinGo 30s simulation & live clock sync loop
setInterval(() => {
  // Keep live countdown & round ID ticking smoothly every second in SCREEN_VISION / CHROME_BRIDGE mode
  if (activeMode !== 'SIMULATED') {
    let nextSec =
      liveState.secondsRemaining > 1 ? liveState.secondsRemaining - 1 : 30;
    let nextRoundId = liveState.roundId;

    if (isWinGo30s10005Id(liveState.roundId)) {
      const utcNow = getUtcWinGo30sPeriod(Date.now());
      nextSec = utcNow.secondsRemaining;
      nextRoundId = utcNow.activeRoundId;
    } else if (
      liveState.secondsRemaining <= 1 &&
      /^\d+$/.test(liveState.roundId)
    ) {
      nextRoundId = (BigInt(liveState.roundId) + 1n).toString();
    }

    liveState = {
      ...liveState,
      roundId: nextRoundId,
      secondsRemaining: nextSec,
      status: nextSec <= 5 ? 'LOCKED' : 'OBSERVING',
      updatedAt: new Date().toISOString(),
    };
    broadcast({
      type: 'tick',
      mode: activeMode,
      simulationRunning,
      bridgeToken: BRIDGE_TOKEN,
      bridgeStats,
      lastVisionScanAt,
      live: liveState,
    });
  }

  // Only run simulated rounds when activeMode is SIMULATED
  if (activeMode !== 'SIMULATED' || !simulationRunning) return;

  if (simState.secondsRemaining > 1) {
    simState.secondsRemaining -= 1;

    if (simState.secondsRemaining > 5) {
      simState.status = 'OPEN';
      // Realistic bursty stake & participant arrivals during open betting window
      const bigBurst = Math.round(600 + Math.random() * 3400);
      const smallBurst = Math.round(550 + Math.random() * 3300);
      const bigJoiners = Math.floor(Math.random() * 9) + 1;
      const smallJoiners = Math.floor(Math.random() * 9) + 1;

      simState.bigStake += bigBurst;
      simState.smallStake += smallBurst;
      simState.bigParticipants += bigJoiners;
      simState.smallParticipants += smallJoiners;
    } else {
      simState.status = 'LOCKED';
    }

    const metrics = computeMetrics(simState.bigStake, simState.smallStake);
    simState.difference = metrics.difference;
    simState.leadingSide = metrics.leadingSide;
    simState.bigPct = metrics.bigPct;
    simState.smallPct = metrics.smallPct;
    simState.updatedAt = new Date().toISOString();

    if (activeMode === 'SIMULATED') {
      liveState = { ...simState };
      broadcast({
        type: 'tick',
        mode: activeMode,
        simulationRunning,
        bridgeToken: BRIDGE_TOKEN,
        live: liveState,
      });
    }
  } else {
    // Settle round at countdown 0
    const winningNumber = Math.floor(Math.random() * 10);
    const winningSide: RoundSide = winningNumber >= 5 ? 'BIG' : 'SMALL';
    const metrics = computeMetrics(simState.bigStake, simState.smallStake);

    const settled = upsertRound({
      roundId: simState.roundId,
      source: 'SIMULATED',
      bigStake: simState.bigStake,
      smallStake: simState.smallStake,
      bigParticipants: simState.bigParticipants,
      smallParticipants: simState.smallParticipants,
      difference: metrics.difference,
      leadingSide: metrics.leadingSide,
      bigPct: metrics.bigPct,
      smallPct: metrics.smallPct,
      winningNumber,
      winningSide,
      createdAt: new Date().toISOString(),
    });

    // Advance to next simulated round
    simState = createNewSimRoundState();
    simState.lastWinningNumber = winningNumber;
    simState.lastWinningSide = winningSide;

    if (activeMode === 'SIMULATED') {
      liveState = { ...simState };
      broadcast({
        type: 'round:settled',
        mode: activeMode,
        simulationRunning,
        bridgeToken: BRIDGE_TOKEN,
        live: liveState,
        settledRound: settled,
        summary: getSummaryStats('SIMULATED'),
      });
    }
  }
}, 1000);

// API Routes
app.get('/api/state', (_req, res) => {
  const { rounds, summary } = getScopedRoundsAndSummary(activeMode);
  res.json({
    mode: activeMode,
    simulationRunning,
    bridgeToken: BRIDGE_TOKEN,
    bridgeStats,
    lastVisionScanAt,
    serverTimeMs: Date.now(),
    live: liveState,
    rounds,
    summary,
  });
});

app.get('/api/rounds', (req, res) => {
  const limit = Number(req.query.limit ?? 100);
  const source = typeof req.query.source === 'string' ? req.query.source : 'ALL';
  const side = typeof req.query.side === 'string' ? req.query.side : 'ALL';
  const query = typeof req.query.q === 'string' ? req.query.q : '';

  const rounds = getRecentRounds({ limit, source, side, query });
  const summary = getSummaryStats(source);
  res.json({ rounds, summary });
});

app.get('/api/export.csv', (req, res) => {
  const source = typeof req.query.source === 'string' ? req.query.source : 'ALL';
  const rounds = getRecentRounds({ limit: 500, source });
  const header = [
    'round_id',
    'timestamp',
    'source',
    'big_stake',
    'small_stake',
    'big_participants',
    'small_participants',
    'difference',
    'leading_side',
    'big_pct',
    'small_pct',
    'winning_number',
    'winning_side',
  ].join(',');

  const lines = rounds.map((r) =>
    [
      r.roundId,
      r.createdAt,
      r.source,
      r.bigStake,
      r.smallStake,
      r.bigParticipants,
      r.smallParticipants,
      r.difference,
      r.leadingSide,
      r.bigPct,
      r.smallPct,
      r.winningNumber ?? '',
      r.winningSide ?? '',
    ].join(',')
  );

  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', 'attachment; filename="wingo_30s_history.csv"');
  res.send([header, ...lines].join('\n'));
});

app.post('/api/mode', (req, res) => {
  const { mode, simulationRunning: nextSimRunning, clearSource } = req.body ?? {};

  if (typeof nextSimRunning === 'boolean') {
    simulationRunning = nextSimRunning;
  }

  if (
    mode === 'SIMULATED' ||
    mode === 'CHROME_BRIDGE' ||
    mode === 'SCREEN_VISION'
  ) {
    activeMode = mode;
    saveActiveMode(mode);
    if (mode === 'SIMULATED') {
      liveState = { ...simState };
    } else if (liveState.source !== mode) {
      liveState = createInitialLiveStateForMode(mode);
    }
  }

  if (typeof clearSource === 'string') {
    clearRounds(clearSource);
    if (clearSource === 'ALL' || clearSource === liveState.source) {
      liveState = createInitialLiveStateForMode(activeMode);
      liveState.note =
        activeMode === 'SIMULATED'
          ? 'Simulated history cleared—continuing fresh rounds.'
          : 'Live history cleared—awaiting next clean frame.';
    }
    const { rounds, summary } = getScopedRoundsAndSummary(activeMode);
    broadcast({
      type: 'history:cleared',
      mode: activeMode,
      simulationRunning,
      bridgeToken: BRIDGE_TOKEN,
      bridgeStats,
      lastVisionScanAt,
      live: liveState,
      rounds,
      summary,
    });
  } else {
    const { rounds, summary } = getScopedRoundsAndSummary(activeMode);
    broadcast({
      type: 'mode:changed',
      mode: activeMode,
      simulationRunning,
      bridgeToken: BRIDGE_TOKEN,
      bridgeStats,
      lastVisionScanAt,
      live: liveState,
      rounds,
      summary,
    });
  }

  res.json({ ok: true, mode: activeMode, simulationRunning, live: liveState });
});

// Live ingest endpoint for the Chrome Tab Bridge (Tampermonkey / Console script on tiranagam.ai)
app.post('/api/ingest', (req, res) => {
  const token = req.headers['x-bridge-token'] || req.body?.token;
  if (token !== BRIDGE_TOKEN) {
    res.status(401).json({ error: 'Invalid bridge token.' });
    return;
  }

  const body = req.body ?? {};
  const roundId = String(body.roundId ?? '').trim();
  if (!roundId) {
    res.status(400).json({ error: 'roundId is required.' });
    return;
  }

  const bigStake = Number(body.bigStake ?? 0);
  const smallStake = Number(body.smallStake ?? 0);
  const bigParticipants = Math.max(0, Math.round(Number(body.bigParticipants ?? 0)));
  const smallParticipants = Math.max(0, Math.round(Number(body.smallParticipants ?? 0)));
  let countdownSeconds =
    typeof body.countdownSeconds === 'number' && body.countdownSeconds > 0
      ? Math.max(0, Math.min(30, Math.round(body.countdownSeconds)))
      : 0;
  if (countdownSeconds === 0 && isWinGo30s10005Id(roundId)) {
    countdownSeconds = getUtcWinGo30sPeriod(Date.now()).secondsRemaining;
  }

  const winningNumber =
    typeof body.winningNumber === 'number' && body.winningNumber >= 0 && body.winningNumber <= 9
      ? body.winningNumber
      : null;
  const winningSide: RoundSide | null =
    body.winningSide === 'BIG' || body.winningSide === 'SMALL'
      ? body.winningSide
      : winningNumber !== null
        ? winningNumber >= 5
          ? 'BIG'
          : 'SMALL'
        : null;

  const metrics = computeMetrics(bigStake, smallStake);
  const stakesVisible = bigStake > 0 || smallStake > 0 || bigParticipants > 0 || smallParticipants > 0;

  activeMode = 'CHROME_BRIDGE';
  saveActiveMode('CHROME_BRIDGE');
  const previousRoundId = liveState.source === 'CHROME_BRIDGE' ? liveState.roundId : null;

  let settledRound: RoundRecord | undefined;

  // Backfill recent history array sent by the bridge first
  if (Array.isArray(body.recentRounds)) {
    body.recentRounds.slice(0, 20).forEach((item: { roundId?: unknown; number?: unknown; side?: unknown; bigStake?: unknown; smallStake?: unknown; bigParticipants?: unknown; smallParticipants?: unknown }, idx: number) => {
      if (!item?.roundId) return;
      const itemRoundId = String(item.roundId).trim();
      if (!itemRoundId || itemRoundId === roundId) return; // never mark currently open active round as settled

      const parsedNum =
        typeof item.number === 'number' && item.number >= 0 && item.number <= 9
          ? item.number
          : null;
      const explicitSide =
        typeof item.side === 'string' &&
        (item.side.toUpperCase() === 'BIG' || item.side.toUpperCase() === 'SMALL')
          ? (item.side.toUpperCase() as RoundSide)
          : null;
      const derivedSide: RoundSide | null =
        parsedNum !== null ? (parsedNum >= 5 ? 'BIG' : 'SMALL') : explicitSide;

      if (!derivedSide) return;
      if (parsedNum !== null && explicitSide && (parsedNum >= 5 ? 'BIG' : 'SMALL') !== explicitSide) {
        return; // skip inconsistent digit/side row
      }

      const itemMetrics = computeMetrics(Number(item.bigStake ?? 0), Number(item.smallStake ?? 0));
      const rec = upsertRound({
        roundId: itemRoundId,
        source: 'CHROME_BRIDGE',
        bigStake: Number(item.bigStake ?? 0),
        smallStake: Number(item.smallStake ?? 0),
        bigParticipants: Number(item.bigParticipants ?? 0),
        smallParticipants: Number(item.smallParticipants ?? 0),
        difference: itemMetrics.difference,
        leadingSide: itemMetrics.leadingSide,
        bigPct: itemMetrics.bigPct,
        smallPct: itemMetrics.smallPct,
        winningNumber: parsedNum,
        winningSide: derivedSide,
        createdAt: new Date(Date.now() - idx * 30_000).toISOString(),
      });
      if (idx === 0) settledRound = rec;
    });
  }

  const settledTargetId =
    typeof body.settledRoundId === 'string' && body.settledRoundId.trim()
      ? body.settledRoundId.trim()
      : previousRoundId && previousRoundId !== roundId
        ? previousRoundId
        : null;

  if (winningSide !== null && settledTargetId && settledTargetId !== roundId) {
    settledRound = upsertRound({
      roundId: settledTargetId,
      source: 'CHROME_BRIDGE',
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
      createdAt: new Date().toISOString(),
    });
  }

  const latestBridgeRounds = getRecentRounds({ limit: 1, source: 'CHROME_BRIDGE' });
  const latestDrawNum = settledRound?.winningNumber ?? latestBridgeRounds[0]?.winningNumber ?? winningNumber ?? liveState.lastWinningNumber;
  const latestDrawSide = settledRound?.winningSide ?? latestBridgeRounds[0]?.winningSide ?? winningSide ?? liveState.lastWinningSide;
  const latestDrawRoundId = settledRound?.roundId ?? latestBridgeRounds[0]?.roundId ?? liveState.lastWinningRoundId ?? null;

  liveState = {
    roundId,
    source: 'CHROME_BRIDGE',
    status: countdownSeconds > 0 && countdownSeconds <= 5 ? 'LOCKED' : 'OPEN',
    secondsRemaining: countdownSeconds,
    bigStake,
    smallStake,
    bigParticipants,
    smallParticipants,
    difference: metrics.difference,
    leadingSide: metrics.leadingSide,
    bigPct: metrics.bigPct,
    smallPct: metrics.smallPct,
    lastWinningNumber: latestDrawNum,
    lastWinningSide: latestDrawSide,
    lastWinningRoundId: latestDrawRoundId,
    updatedAt: new Date().toISOString(),
    stakesVisibleOnSource: stakesVisible,
    note:
      typeof body.note === 'string' && body.note
        ? body.note
        : stakesVisible
          ? 'Live pool & round stream received from tiranagam.ai tab.'
          : 'Connected to tiranagam.ai tab via Bridge (0 Gemini API quota used).',
  };

  bridgeStats.ingestCount += 1;
  bridgeStats.lastIngestAt = new Date().toISOString();
  bridgeStats.lastRoundId = roundId;
  bridgeStats.lastMessage = liveState.note || 'Packet received';

  const scoped = settledRound ? getScopedRoundsAndSummary('CHROME_BRIDGE') : null;
  broadcast({
    type: settledRound ? 'round:settled' : 'tick',
    mode: activeMode,
    simulationRunning,
    bridgeToken: BRIDGE_TOKEN,
    bridgeStats,
    lastVisionScanAt,
    live: liveState,
    settledRound,
    rounds: scoped?.rounds,
    summary: scoped?.summary,
  });

  res.json({ ok: true, bridgeStats, live: liveState });
});

// Server-side Gemini Vision scanner for shared Chrome window frames
app.post('/api/vision-scan', async (req, res) => {
  try {
    const { imageBase64, mimeType, capturedAt } = req.body ?? {};
    if (typeof imageBase64 !== 'string' || imageBase64.length < 100) {
      res.status(400).json({ error: 'Valid imageBase64 frame is required.' });
      return;
    }

    const extracted = await extractWinGoFromFrame(
      imageBase64,
      typeof mimeType === 'string' ? mimeType : 'image/jpeg'
    );

    activeMode = 'SCREEN_VISION';
    saveActiveMode('SCREEN_VISION');

    const nowMs = Date.now();
    const capMs =
      typeof capturedAt === 'number' && capturedAt > 0 && capturedAt <= nowMs
        ? capturedAt
        : nowMs;

    let cleanRoundId = (extracted.roundId || '')
      .replace(/[^\d]/g, '')
      .trim();

    let recentList = Array.isArray(extracted.recentNumbers)
      ? [...extracted.recentNumbers]
      : [];

    let cleanRowIds = recentList.map((r) =>
      r.roundId ? String(r.roundId).replace(/[^\d]/g, '').trim() : ''
    );

    // Auto-detect reversed (oldest-first) table output from OCR and flip to newest-first
    if (
      cleanRowIds.length >= 2 &&
      cleanRowIds[0].length >= 10 &&
      cleanRowIds[1].length === cleanRowIds[0].length
    ) {
      try {
        if (BigInt(cleanRowIds[1]) - BigInt(cleanRowIds[0]) === 1n) {
          recentList = recentList.reverse();
          cleanRowIds = cleanRowIds.reverse();
        }
      } catch {
        // ignore
      }
    }

    const is30s10005 =
      isWinGo30s10005Id(cleanRoundId) ||
      cleanRowIds.some(isWinGo30s10005Id) ||
      (liveState.source === 'SCREEN_VISION' && isWinGo30s10005Id(liveState.roundId));

    const capUtc = getUtcWinGo30sPeriod(capMs);
    const nowUtc = getUtcWinGo30sPeriod(nowMs);

    // Mathematical continuity consensus across visible history rows (e.g. row[i] - row[i+1] === 1)
    let verifiedTopHistId = '';
    for (let i = 0; i < cleanRowIds.length - 1; i++) {
      const a = cleanRowIds[i];
      const b = cleanRowIds[i + 1];
      if (a.length >= 10 && b.length === a.length) {
        try {
          if (BigInt(a) - BigInt(b) === 1n) {
            const candidateTop = (BigInt(a) + BigInt(i)).toString();
            if (is30s10005) {
              const deltaFromCap =
                BigInt(capUtc.activeRoundId) - BigInt(candidateTop);
              if (deltaFromCap >= 1n && deltaFromCap <= 4n) {
                verifiedTopHistId = candidateTop;
                break;
              }
            } else {
              verifiedTopHistId = candidateTop;
              break;
            }
          }
        } catch {
          // try next pair
        }
      }
    }

    // If single top history row is a valid 10005 ID near capUtc.activeRoundId - 1, trust it
    if (!verifiedTopHistId && is30s10005 && isWinGo30s10005Id(cleanRowIds[0] || '')) {
      try {
        const deltaFromCap =
          BigInt(capUtc.activeRoundId) - BigInt(cleanRowIds[0]);
        if (deltaFromCap >= 1n && deltaFromCap <= 3n) {
          verifiedTopHistId = cleanRowIds[0];
        }
      } catch {
        // ignore
      }
    }

    const elapsedSec = Math.max(0, Math.round((nowMs - capMs) / 1000));
    let roundId = '';
    let adjustedSeconds = liveState.secondsRemaining;

    if (is30s10005) {
      // Exact UTC 30s schedule for tiranagam.ai WinGo 30s (10005): zero lag, zero OCR digit typos
      roundId = nowUtc.activeRoundId;
      adjustedSeconds = nowUtc.secondsRemaining;
      if (!verifiedTopHistId && capUtc.secondsRemaining <= 27) {
        verifiedTopHistId = (BigInt(capUtc.activeRoundId) - 1n).toString();
      }
    } else {
      // Generic WinGo mode fallback with consensus + latency rollover compensation
      if (verifiedTopHistId) {
        try {
          const expectedActive = (BigInt(verifiedTopHistId) + 1n).toString();
          if (!cleanRoundId || cleanRoundId.length !== expectedActive.length) {
            cleanRoundId = expectedActive;
          } else {
            const diff = BigInt(cleanRoundId) - BigInt(expectedActive);
            if (diff < 0n || diff > 1n) {
              cleanRoundId = expectedActive;
            }
          }
        } catch {
          // ignore
        }
      }

      const prevVisionId =
        liveState.source === 'SCREEN_VISION'
          ? liveState.roundId.replace(/[^\d]/g, '')
          : '';

      if (
        !verifiedTopHistId &&
        cleanRoundId &&
        prevVisionId &&
        prevVisionId.length === cleanRoundId.length
      ) {
        try {
          const delta = BigInt(cleanRoundId) - BigInt(prevVisionId);
          if (
            cleanRoundId.slice(0, 8) === prevVisionId.slice(0, 8) &&
            (delta < 0n || delta > 15n)
          ) {
            cleanRoundId = prevVisionId;
          }
        } catch {
          // ignore
        }
      }

      if (typeof extracted.countdownSeconds === 'number') {
        const rawSec = Math.max(0, Math.min(30, extracted.countdownSeconds));
        if (elapsedSec === 0) {
          adjustedSeconds = rawSec;
        } else {
          adjustedSeconds = (((rawSec - elapsedSec) % 30) + 30) % 30;
          if (adjustedSeconds === 0 && rawSec > 0) adjustedSeconds = 30;
          if (elapsedSec >= rawSec && cleanRoundId && /^\d+$/.test(cleanRoundId)) {
            const rollovers = 1 + Math.floor((elapsedSec - rawSec) / 30);
            cleanRoundId = (BigInt(cleanRoundId) + BigInt(rollovers)).toString();
          }
        }
      }

      roundId = cleanRoundId || prevVisionId;
    }

    if (roundId && /^\d+$/.test(roundId)) {
      pruneFutureVisionRounds(roundId);
    }

    const bigStake = extracted.bigStake ?? 0;
    const smallStake = extracted.smallStake ?? 0;
    const bigParticipants = extracted.bigParticipants ?? 0;
    const smallParticipants = extracted.smallParticipants ?? 0;
    const metrics = computeMetrics(bigStake, smallStake);

    let insertedAny = false;
    const seenIds = new Set<string>();

    // Upsert all visible completed history rows accurately, rejecting any future or corrupted IDs
    recentList.forEach((item, idx) => {
      if (
        typeof item.number === 'number' &&
        item.number >= 0 &&
        item.number <= 9
      ) {
        let histRoundId = cleanRowIds[idx] || '';

        if (verifiedTopHistId) {
          try {
            histRoundId = (BigInt(verifiedTopHistId) - BigInt(idx)).toString();
          } catch {
            // keep existing
          }
        } else if (
          !histRoundId &&
          roundId &&
          /^\d+$/.test(roundId) &&
          adjustedSeconds <= 27
        ) {
          try {
            histRoundId = (BigInt(roundId) - BigInt(idx + 1)).toString();
          } catch {
            histRoundId = '';
          }
        }

        // Strict guard: history roundId MUST be numeric, strictly < active roundId, and within 30 rounds
        let isValidHist = false;
        if (histRoundId && /^\d+$/.test(histRoundId) && roundId && /^\d+$/.test(roundId)) {
          try {
            const diff = BigInt(roundId) - BigInt(histRoundId);
            isValidHist =
              histRoundId.length === roundId.length &&
              diff > 0n &&
              diff <= 30n &&
              (!is30s10005 || isWinGo30s10005Id(histRoundId));
          } catch {
            isValidHist = false;
          }
        }

        if (isValidHist && !seenIds.has(histRoundId)) {
          const derivedSide: RoundSide = item.number >= 5 ? 'BIG' : 'SMALL';
          // If OCR digit and Big/Small column disagree (e.g. 3 misread as 8 while column says SMALL), skip this noisy frame
          if (item.side && item.side !== derivedSide) {
            return;
          }
          seenIds.add(histRoundId);
          upsertRound({
            roundId: histRoundId,
            source: 'SCREEN_VISION',
            bigStake,
            smallStake,
            bigParticipants,
            smallParticipants,
            difference: metrics.difference,
            leadingSide: metrics.leadingSide,
            bigPct: metrics.bigPct,
            smallPct: metrics.smallPct,
            winningNumber: item.number,
            winningSide: derivedSide,
            createdAt: new Date(capMs - idx * 30_000).toISOString(),
          });
          insertedAny = true;
        }
      }
    });

    const updatedRounds = getRecentRounds({ limit: 100, source: 'SCREEN_VISION' });
    const latestVisionRound = updatedRounds[0];

    const latestDraw = latestVisionRound && latestVisionRound.winningNumber !== null
      ? {
          number: latestVisionRound.winningNumber,
          side:
            latestVisionRound.winningSide ??
            (latestVisionRound.winningNumber >= 5 ? ('BIG' as RoundSide) : ('SMALL' as RoundSide)),
        }
      : typeof extracted.winningNumber === 'number' &&
          extracted.winningNumber >= 0 &&
          extracted.winningNumber <= 9
        ? {
            number: extracted.winningNumber,
            side:
              extracted.winningSide ??
              (extracted.winningNumber >= 5 ? ('BIG' as RoundSide) : ('SMALL' as RoundSide)),
          }
        : null;

    lastVisionScanAt = new Date().toISOString();

    liveState = {
      roundId: roundId || 'Observing...',
      source: 'SCREEN_VISION',
      status: adjustedSeconds <= 5 ? 'LOCKED' : 'OBSERVING',
      secondsRemaining: adjustedSeconds,
      bigStake,
      smallStake,
      bigParticipants,
      smallParticipants,
      difference: metrics.difference,
      leadingSide: metrics.leadingSide,
      bigPct: metrics.bigPct,
      smallPct: metrics.smallPct,
      lastWinningNumber: latestDraw?.number ?? liveState.lastWinningNumber,
      lastWinningSide: latestDraw?.side ?? liveState.lastWinningSide,
      lastWinningRoundId: latestVisionRound?.roundId ?? liveState.lastWinningRoundId ?? null,
      updatedAt: new Date().toISOString(),
      stakesVisibleOnSource: extracted.stakesVisibleOnScreen,
      note: extracted.rawSummary,
    };

    const updatedSummary = getSummaryStats('SCREEN_VISION');

    broadcast({
      type: insertedAny ? 'round:settled' : 'tick',
      mode: activeMode,
      simulationRunning,
      bridgeToken: BRIDGE_TOKEN,
      bridgeStats,
      lastVisionScanAt,
      live: liveState,
      rounds: updatedRounds,
      summary: updatedSummary,
    });

    res.json({ ok: true, extracted, live: liveState });
  } catch (err) {
    const status =
      typeof err === 'object' &&
      err !== null &&
      'status' in err &&
      typeof (err as { status?: unknown }).status === 'number'
        ? (err as { status: number }).status
        : 500;
    const rawMsg =
      err instanceof Error ? err.message : 'Vision extraction failed.';
    const friendly =
      status === 429
        ? 'Vision API quota/rate limit reached—backing off automatically for 10s.'
        : status === 503
          ? 'Vision model temporarily busy (503)—retrying automatically.'
          : rawMsg;
    res.status(status).json({ error: friendly });
  }
});

async function start(): Promise<void> {
  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    if (fs.existsSync(distDir)) {
      app.use(express.static(distDir));
      app.get('*', (_req, res) => {
        res.sendFile(path.join(distDir, 'index.html'));
      });
    }
  }

  server.listen(PORT, '0.0.0.0', () => {
    console.log(`WinGo 30s Analytics server listening on http://localhost:${PORT}`);
  });
}

start();
