export type DataSourceMode = 'SIMULATED' | 'CHROME_BRIDGE' | 'SCREEN_VISION';

export type RoundSide = 'BIG' | 'SMALL';

export type RoundStatus = 'OPEN' | 'LOCKED' | 'SETTLED' | 'OBSERVING';

export interface RoundRecord {
  id?: number;
  roundId: string;
  source: DataSourceMode;
  bigStake: number;
  smallStake: number;
  bigParticipants: number;
  smallParticipants: number;
  difference: number;
  leadingSide: RoundSide | 'TIED';
  bigPct: number;
  smallPct: number;
  winningNumber: number | null;
  winningSide: RoundSide | null;
  createdAt: string;
}

export interface LiveRoundState {
  roundId: string;
  source: DataSourceMode;
  status: RoundStatus;
  secondsRemaining: number;
  bigStake: number;
  smallStake: number;
  bigParticipants: number;
  smallParticipants: number;
  difference: number;
  leadingSide: RoundSide | 'TIED';
  bigPct: number;
  smallPct: number;
  lastWinningNumber: number | null;
  lastWinningSide: RoundSide | null;
  lastWinningRoundId?: string | null;
  updatedAt: string;
  note?: string;
  stakesVisibleOnSource?: boolean;
}

export interface SummaryStats {
  totalRounds: number;
  bigWins: number;
  smallWins: number;
  bigWinRate: number;
  avgBigStake: number;
  avgSmallStake: number;
  totalVolume: number;
  currentStreakSide: RoundSide | null;
  currentStreakCount: number;
}

export interface VisionExtractResult {
  roundId: string | null;
  countdownSeconds: number | null;
  winningNumber: number | null;
  winningSide: RoundSide | null;
  bigStake: number | null;
  smallStake: number | null;
  bigParticipants: number | null;
  smallParticipants: number | null;
  recentNumbers: Array<{
    roundId?: string | null;
    number: number;
    side: RoundSide;
  }>;
  stakesVisibleOnScreen: boolean;
  rawSummary: string;
}

export interface BridgeDiagnostics {
  ingestCount: number;
  lastIngestAt: string | null;
  lastRoundId: string | null;
  lastMessage: string | null;
}

export interface WsServerPayload {
  type:
    | 'init'
    | 'tick'
    | 'round:settled'
    | 'mode:changed'
    | 'history:cleared'
    | 'rtc:peer-joined'
    | 'rtc:peer-left'
    | 'rtc:signal';
  mode?: DataSourceMode;
  simulationRunning?: boolean;
  bridgeToken?: string;
  bridgeStats?: BridgeDiagnostics;
  lastVisionScanAt?: string | null;
  live?: LiveRoundState;
  rounds?: RoundRecord[];
  settledRound?: RoundRecord;
  summary?: SummaryStats;
  clientPeerId?: string;
  serverTimeMs?: number;
  // WebRTC signaling fields
  fromPeerId?: string;
  toPeerId?: string;
  hasMedia?: boolean;
  signalType?: 'offer' | 'answer' | 'ice';
  sdp?: RTCSessionDescriptionInit;
  candidate?: RTCIceCandidateInit;
}

