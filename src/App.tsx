import {
  Activity,
  BarChart3,
  Chrome,
  Code2,
  Database,
  Eye,
  Menu,
  Pause,
  Play,
  Square,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ChartsPanel } from './components/ChartsPanel.tsx';
import { ChromeConnectView } from './components/ChromeConnectView.tsx';
import { FastApiBlueprintView } from './components/FastApiBlueprintView.tsx';
import { RoundsTable } from './components/RoundsTable.tsx';
import {
  type RealtimeStatePacket,
  useRealtimeMesh,
} from './lib/useRealtimeMesh.ts';
import type {
  BridgeDiagnostics,
  DataSourceMode,
  LiveRoundState,
  RoundRecord,
  SummaryStats,
  VisionExtractResult,
  WsServerPayload,
} from './types.ts';

type ActiveTab = 'dashboard' | 'history' | 'chrome' | 'blueprint';

const EMPTY_LIVE: LiveRoundState = {
  roundId: 'Loading...',
  source: 'SIMULATED',
  status: 'OPEN',
  secondsRemaining: 30,
  bigStake: 0,
  smallStake: 0,
  bigParticipants: 0,
  smallParticipants: 0,
  difference: 0,
  leadingSide: 'TIED',
  bigPct: 50,
  smallPct: 50,
  lastWinningNumber: null,
  lastWinningSide: null,
  lastWinningRoundId: null,
  updatedAt: '',
  stakesVisibleOnSource: true,
};

function formatCurrency(value: number): string {
  return `₹${Math.round(value).toLocaleString('en-IN')}`;
}

export default function App() {
  const [activeTab, setActiveTab] = useState<ActiveTab>('dashboard');
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  const [wsConnected, setWsConnected] = useState(false);
  const [mode, setMode] = useState<DataSourceMode>('SIMULATED');
  const [simulationRunning, setSimulationRunning] = useState(true);
  const [bridgeToken, setBridgeToken] = useState('');
  const [bridgeStats, setBridgeStats] = useState<BridgeDiagnostics | null>(null);
  const [lastVisionScanAt, setLastVisionScanAt] = useState<string | null>(null);
  const [live, setLive] = useState<LiveRoundState>(EMPTY_LIVE);
  const [rounds, setRounds] = useState<RoundRecord[]>([]);
  const [summary, setSummary] = useState<SummaryStats | null>(null);
  const [loading, setLoading] = useState(true);

  // Chrome Screen Watch state (getDisplayMedia + Gemini Vision)
  const [watchingScreen, setWatchingScreen] = useState(false);
  const [captureStream, setCaptureStream] = useState<MediaStream | null>(null);
  const [scanIntervalSec, setScanIntervalSec] = useState(1);
  const [scanningNow, setScanningNow] = useState(false);
  const [scanError, setScanError] = useState<string | null>(null);
  const [pasteNotice, setPasteNotice] = useState<string | null>(null);
  const [lastScanResult, setLastScanResult] =
    useState<VisionExtractResult | null>(null);

  const [distWindow, setDistWindow] = useState<'ALL' | 10 | 20>('ALL');
  const [nowTickMs, setNowTickMs] = useState(() => Date.now());
  const [inIframe, setInIframe] = useState(false);

  const [myWsPeerId, setMyWsPeerId] = useState<string | null>(null);
  const [preciseSecondsRemaining, setPreciseSecondsRemaining] = useState(30);

  const wsRef = useRef<WebSocket | null>(null);
  const clockOffsetMsRef = useRef(0);
  const bridgeTokenRef = useRef('');
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const dashboardPreviewRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const scanTimerRef = useRef<number | null>(null);
  const scanningRef = useRef(false);
  const watchingScreenRef = useRef(false);
  const lastScanStatusRef = useRef<number>(200);
  const liveSnapshotRef = useRef(live);
  const roundsSnapshotRef = useRef(rounds);

  useEffect(() => {
    try {
      setInIframe(window.self !== window.top);
    } catch {
      setInIframe(true);
    }
  }, []);

  useEffect(() => {
    bridgeTokenRef.current = bridgeToken;
  }, [bridgeToken]);

  useEffect(() => {
    liveSnapshotRef.current = live;
  }, [live]);

  useEffect(() => {
    roundsSnapshotRef.current = rounds;
  }, [rounds]);

  useEffect(() => {
    const id = window.setInterval(() => setNowTickMs(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, []);

  const applyRealtimePacket = useCallback(
    (
      packet: RealtimeStatePacket & { lastVisionScanAt?: string | null },
      authoritative = false
    ) => {
      if (packet.mode) setMode(packet.mode);
      if (typeof packet.simulationRunning === 'boolean') {
        setSimulationRunning(packet.simulationRunning);
      }
      if (packet.bridgeToken) setBridgeToken(packet.bridgeToken);
      if (packet.bridgeStats) setBridgeStats(packet.bridgeStats);
      if (packet.lastVisionScanAt !== undefined) {
        setLastVisionScanAt(packet.lastVisionScanAt);
      }
      if (packet.live) {
        setLive((prev) => {
          if (authoritative || !prev.updatedAt) {
            return packet.live!;
          }
          const nextTs = Date.parse(packet.live!.updatedAt);
          const prevTs = Date.parse(prev.updatedAt);
          if (Number.isFinite(nextTs) && Number.isFinite(prevTs) && nextTs < prevTs) {
            return prev;
          }
          return packet.live!;
        });
        setLoading(false);
      }
      if (packet.lastScanResult) {
        setLastScanResult(packet.lastScanResult);
      }
      if (packet.rounds) {
        setRounds(packet.rounds);
      } else if (packet.settledRound) {
        setRounds((prev) => {
          const exists = prev.some(
            (r) => r.roundId === packet.settledRound!.roundId
          );
          if (exists) {
            return prev.map((r) =>
              r.roundId === packet.settledRound!.roundId
                ? packet.settledRound!
                : r
            );
          }
          return [packet.settledRound!, ...prev].slice(0, 200);
        });
      }
      if (packet.summary) {
        setSummary(packet.summary);
      }
    },
    []
  );

  const {
    bcActive,
    siblingTabs,
    rtcConnectedPeers,
    remoteStream,
    handleWsSignaling,
    publishPacket,
  } = useRealtimeMesh({
    wsRef,
    myWsPeerId,
    localStream: captureStream,
    onRemoteStatePacket: applyRealtimePacket,
  });

  const handleWsSignalingRef = useRef(handleWsSignaling);
  const publishPacketRef = useRef(publishPacket);
  useEffect(() => {
    handleWsSignalingRef.current = handleWsSignaling;
    publishPacketRef.current = publishPacket;
  }, [handleWsSignaling, publishPacket]);

  // 50ms high-precision millisecond timer interpolation synchronized across BroadcastChannel & WebRTC
  useEffect(() => {
    const updateClock = () => {
      if (mode === 'SIMULATED' && !simulationRunning) {
        setPreciseSecondsRemaining(live.secondsRemaining);
        return;
      }
      const anchorMs = Date.parse(live.updatedAt);
      if (!Number.isFinite(anchorMs)) {
        setPreciseSecondsRemaining(live.secondsRemaining);
        return;
      }
      const serverNow = Date.now() + clockOffsetMsRef.current;
      const elapsedSec = Math.max(0, (serverNow - anchorMs) / 1000);
      const nextPrecise = Math.max(0, Math.min(30, live.secondsRemaining - elapsedSec));
      setPreciseSecondsRemaining(nextPrecise);
    };

    updateClock();
    const timer = window.setInterval(updateClock, 50);
    return () => window.clearInterval(timer);
  }, [live.secondsRemaining, live.updatedAt, mode, simulationRunning]);

  // WebSocket live connection with automatic reconnect + WebRTC signaling + BroadcastChannel relay
  useEffect(() => {
    let ws: WebSocket | null = null;
    let reconnectTimer: number | null = null;
    let closedByCleanup = false;

    function connect() {
      const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      ws = new WebSocket(`${protocol}//${window.location.host}/ws`);
      wsRef.current = ws;

      ws.onopen = () => {
        setWsConnected(true);
        ws?.send(
          JSON.stringify({
            type: 'rtc:announce',
            hasMedia: Boolean(streamRef.current),
          })
        );
      };

      ws.onmessage = (event) => {
        try {
          const msg = JSON.parse(event.data) as WsServerPayload;

          if (
            msg.type === 'rtc:peer-joined' ||
            msg.type === 'rtc:peer-left' ||
            msg.type === 'rtc:signal'
          ) {
            handleWsSignalingRef.current(msg);
            return;
          }

          if (msg.clientPeerId) {
            setMyWsPeerId(msg.clientPeerId);
          }
          if (typeof msg.serverTimeMs === 'number') {
            clockOffsetMsRef.current = msg.serverTimeMs - Date.now();
          }

          const packet: Omit<RealtimeStatePacket, 'emittedAtMs'> & {
            lastVisionScanAt?: string | null;
          } = {
            mode: msg.mode,
            simulationRunning: msg.simulationRunning,
            bridgeToken: msg.bridgeToken,
            bridgeStats: msg.bridgeStats,
            lastVisionScanAt: msg.lastVisionScanAt,
            live: msg.live,
            rounds: msg.rounds,
            settledRound: msg.settledRound,
            summary: msg.summary,
          };

          applyRealtimePacket({ ...packet, emittedAtMs: Date.now() }, true);
          publishPacketRef.current(packet);

          if (
            watchingScreenRef.current &&
            msg.type === 'init' &&
            msg.mode &&
            msg.mode !== 'SCREEN_VISION'
          ) {
            fetch('/api/mode', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ mode: 'SCREEN_VISION' }),
            }).catch(() => {});
          }
        } catch {
          // Ignore malformed frame
        }
      };

      ws.onclose = () => {
        setWsConnected(false);
        if (wsRef.current === ws) {
          wsRef.current = null;
        }
        if (!closedByCleanup) {
          reconnectTimer = window.setTimeout(connect, 1500);
        }
      };

      ws.onerror = () => {
        ws?.close();
      };
    }

    // Immediate HTTP /api/state hydration so UI never waits if WS handshake is slow
    fetch('/api/state')
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (!data) return;
        if (typeof data.serverTimeMs === 'number') {
          clockOffsetMsRef.current = data.serverTimeMs - Date.now();
        }
        applyRealtimePacket({ ...data, emittedAtMs: Date.now() }, true);
      })
      .catch(() => {});

    connect();

    return () => {
      closedByCleanup = true;
      if (reconnectTimer) window.clearTimeout(reconnectTimer);
      ws?.close();
    };
  }, [applyRealtimePacket]);

  // Automatic 1.2s HTTP fallback polling whenever WebSocket is disconnected
  useEffect(() => {
    if (wsConnected) return;
    const poll = window.setInterval(() => {
      fetch('/api/state')
        .then((r) => (r.ok ? r.json() : null))
        .then((data) => {
          if (!data) return;
          if (typeof data.serverTimeMs === 'number') {
            clockOffsetMsRef.current = data.serverTimeMs - Date.now();
          }
          applyRealtimePacket({ ...data, emittedAtMs: Date.now() }, true);
        })
        .catch(() => {});
    }, 1200);
    return () => window.clearInterval(poll);
  }, [wsConnected, applyRealtimePacket]);

  const scanImageDataUrl = useCallback(
    async (imageBase64: string, mimeType: string, capturedAt?: number) => {
      if (scanningRef.current) return;
      scanningRef.current = true;
      setScanningNow(true);
      const controller = new AbortController();
      const timeoutId = window.setTimeout(() => controller.abort(), 8500);
      try {
        const res = await fetch('/api/vision-scan', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          signal: controller.signal,
          body: JSON.stringify({
            imageBase64,
            mimeType,
            capturedAt: capturedAt ?? Date.now(),
          }),
        });

        const data = await res.json();
        lastScanStatusRef.current = res.status;
        if (!res.ok) {
          throw new Error(data.error || `Scan error (${res.status})`);
        }
        setScanError(null);
        if (data.extracted) {
          setLastScanResult(data.extracted);
          publishPacketRef.current({
            live: data.live,
            lastScanResult: data.extracted,
          });
        }
      } catch (err) {
        if (err instanceof Error && err.name === 'AbortError') {
          lastScanStatusRef.current = 408;
          setScanError('Frame scan timed out—retrying next frame automatically.');
        } else {
          setScanError(
            err instanceof Error ? err.message : 'Failed to scan Chrome window.'
          );
        }
      } finally {
        window.clearTimeout(timeoutId);
        scanningRef.current = false;
        setScanningNow(false);
      }
    },
    []
  );

  const captureAndScanFrame = useCallback(async () => {
    const video = videoRef.current;
    if (!video || video.readyState < 2 || scanningRef.current) return;

    const capturedAt = Date.now();
    const width = Math.min(video.videoWidth || 1600, 1600);
    const height = Math.round(
      (width / Math.max(video.videoWidth || 1600, 1)) *
        (video.videoHeight || 900)
    );
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(video, 0, 0, width, height);
    const imageBase64 = canvas.toDataURL('image/jpeg', 0.94);

    await scanImageDataUrl(imageBase64, 'image/jpeg', capturedAt);
  }, [scanImageDataUrl]);

  const stopScreenWatch = useCallback(() => {
    if (scanTimerRef.current) {
      window.clearTimeout(scanTimerRef.current);
      scanTimerRef.current = null;
    }
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
    if (dashboardPreviewRef.current) {
      dashboardPreviewRef.current.srcObject = null;
    }
    setCaptureStream(null);
    setWatchingScreen(false);
    watchingScreenRef.current = false;
  }, []);

  const startScreenWatch = useCallback(async () => {
    setScanError(null);
    try {
      if (!navigator.mediaDevices?.getDisplayMedia) {
        setActiveTab('chrome');
        throw new Error(
          'Screen capture is blocked in this preview frame. Click "Open in New Tab" to use live Chrome Window Watch.'
        );
      }
      const stream = await navigator.mediaDevices.getDisplayMedia({
        video: {
          frameRate: { ideal: 5, max: 15 },
          width: { ideal: 1920 },
          height: { ideal: 1080 },
        },
        audio: false,
      });
      streamRef.current = stream;
      setCaptureStream(stream);
      setWatchingScreen(true);
      watchingScreenRef.current = true;

      const [videoTrack] = stream.getVideoTracks();
      if (videoTrack) {
        videoTrack.onended = () => {
          stopScreenWatch();
        };
      }

      if (videoRef.current) {
        videoRef.current.srcObject = stream;
        videoRef.current.play().catch(() => {});
      }

      await fetch('/api/mode', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mode: 'SCREEN_VISION' }),
      });

      window.setTimeout(() => {
        captureAndScanFrame();
      }, 600);
    } catch (err) {
      setActiveTab('chrome');
      const msg =
        err instanceof Error
          ? err.message
          : 'Screen share permission cancelled or unavailable.';
      if (
        msg.toLowerCase().includes('permissions policy') ||
        msg.toLowerCase().includes('display-capture')
      ) {
        setScanError(
          'Iframe preview blocks screen capture ("display-capture"). Click "Open Dashboard in New Tab" above to run Chrome Window Watch directly, or use Option B (Tampermonkey Bridge).'
        );
      } else {
        setScanError(msg);
      }
    }
  }, [captureAndScanFrame, stopScreenWatch]);

  const effectiveMirrorStream = captureStream ?? remoteStream;

  useEffect(() => {
    if (dashboardPreviewRef.current) {
      dashboardPreviewRef.current.srcObject = effectiveMirrorStream;
      if (effectiveMirrorStream) {
        dashboardPreviewRef.current.play().catch(() => {});
      }
    }
  }, [effectiveMirrorStream, activeTab]);

  useEffect(() => {
    if (!watchingScreen) return;
    let cancelled = false;
    let lastKnownRound = liveSnapshotRef.current.roundId;

    const scheduleNext = (delayMs: number) => {
      if (cancelled) return;
      if (scanTimerRef.current) {
        window.clearTimeout(scanTimerRef.current);
      }
      scanTimerRef.current = window.setTimeout(loop, delayMs);
    };

    const loop = async () => {
      if (cancelled) return;
      const startMs = Date.now();
      await captureAndScanFrame();
      if (cancelled) return;

      const tookMs = Date.now() - startMs;
      const status = lastScanStatusRef.current;

      // Back off cleanly on 429 / 503 so quota never locks up
      if (status === 429) {
        scheduleNext(10000);
        return;
      }
      if (status === 503) {
        scheduleNext(3500);
        return;
      }

      const snap = liveSnapshotRef.current;
      const stakesVisible = snap.stakesVisibleOnSource === true;

      if (stakesVisible) {
        const targetGapMs = Math.max(2000, scanIntervalSec * 1000);
        scheduleNext(Math.max(400, targetGapMs - tookMs));
        return;
      }

      // On sites hiding stakes (tiranagam.ai), scan fast right after rollover until the finished draw is stored,
      // then coast at 6s heartbeat until the next 30s round rollover!
      let prevCaptured = false;
      if (/^\d+$/.test(snap.roundId)) {
        try {
          const prevRound = (BigInt(snap.roundId) - 1n).toString();
          prevCaptured = roundsSnapshotRef.current.some(
            (r) => r.source === 'SCREEN_VISION' && r.roundId === prevRound
          );
        } catch {
          prevCaptured = false;
        }
      }

      const targetGapMs = prevCaptured
        ? Math.max(6000, scanIntervalSec * 1000)
        : Math.max(1800, scanIntervalSec * 1000);
      scheduleNext(Math.max(400, targetGapMs - tookMs));
    };

    scanTimerRef.current = window.setTimeout(loop, 500);

    // Wake up scan loop 1.2s after every 30s round rollover so the new draw is recorded immediately
    const rolloverWatcher = window.setInterval(() => {
      if (cancelled) return;
      const curRound = liveSnapshotRef.current.roundId;
      if (curRound && curRound !== lastKnownRound && /^\d+$/.test(curRound)) {
        lastKnownRound = curRound;
        scheduleNext(1200);
      }
    }, 300);

    return () => {
      cancelled = true;
      window.clearInterval(rolloverWatcher);
      if (scanTimerRef.current) {
        window.clearTimeout(scanTimerRef.current);
        scanTimerRef.current = null;
      }
    };
  }, [watchingScreen, scanIntervalSec, captureAndScanFrame]);

  useEffect(() => {
    return () => {
      stopScreenWatch();
    };
  }, [stopScreenWatch]);

  async function toggleSimulation() {
    await fetch('/api/mode', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ simulationRunning: !simulationRunning }),
    });
  }

  async function switchMode(nextMode: DataSourceMode) {
    await fetch('/api/mode', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mode: nextMode }),
    });
  }

  async function handleClearHistory(sourceToClear: string = 'ALL') {
    await fetch('/api/mode', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ clearSource: sourceToClear }),
    });
  }

  // Live postMessage Bridge Relay: receives real-time packets from tiranagam.ai script popup/opener with 0 CORS & 0 F5
  const pendingBridgePacketRef = useRef<{ token: string; payload: unknown } | null>(null);

  const forwardBridgePacket = useCallback(async (token: string, payload: unknown, sourceWin?: Window | null) => {
    const activeToken = bridgeTokenRef.current;
    if (!activeToken) {
      pendingBridgePacketRef.current = { token, payload };
      return;
    }
    if (token !== activeToken) return;

    try {
      const res = await fetch('/api/ingest', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-bridge-token': activeToken,
        },
        body: JSON.stringify(payload),
      });
      if (res.ok && sourceWin && typeof sourceWin.postMessage === 'function') {
        const rid =
          typeof payload === 'object' && payload !== null && 'roundId' in payload
            ? String((payload as { roundId?: unknown }).roundId ?? '')
            : '';
        sourceWin.postMessage({ type: 'WINGO_BRIDGE_ACK', roundId: rid }, '*');
      }
    } catch {
      // ignore transient network failure
    }
  }, []);

  useEffect(() => {
    if (bridgeToken && pendingBridgePacketRef.current) {
      const queued = pendingBridgePacketRef.current;
      pendingBridgePacketRef.current = null;
      forwardBridgePacket(queued.token, queued.payload);
    }
  }, [bridgeToken, forwardBridgePacket]);

  useEffect(() => {
    function handleWindowMessage(ev: MessageEvent) {
      const data = ev.data as { type?: string; token?: string; payload?: unknown } | null;
      if (!data || data.type !== 'WINGO_BRIDGE_PACKET' || !data.payload || !data.token) {
        return;
      }
      forwardBridgePacket(
        String(data.token),
        data.payload,
        ev.source && 'postMessage' in ev.source ? (ev.source as Window) : null
      );
    }

    window.addEventListener('message', handleWindowMessage);
    try {
      if (window.opener && !window.opener.closed) {
        window.opener.postMessage({ type: 'WINGO_DASHBOARD_READY' }, '*');
      }
    } catch {
      // ignore opener access issue
    }
    return () => window.removeEventListener('message', handleWindowMessage);
  }, [forwardBridgePacket]);

  // Global Ctrl+V sync: accepts tiranagam.ai copied page text (Ctrl+A/C), bridge JSON, or screenshots
  useEffect(() => {
    async function handleGlobalPaste(e: ClipboardEvent) {
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA')) {
        return;
      }

      const text = e.clipboardData?.getData('text/plain')?.trim() ?? '';
      if (text) {
        const token = bridgeTokenRef.current;
        if (text.startsWith('WINGO_BRIDGE_JSON:') && token) {
          try {
            const payload = JSON.parse(text.slice('WINGO_BRIDGE_JSON:'.length));
            const res = await fetch('/api/ingest', {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
                'x-bridge-token': token,
              },
              body: JSON.stringify(payload),
            });
            if (res.ok) {
              setPasteNotice(`Synced pasted Bridge packet (Round ${payload.roundId}).`);
              window.setTimeout(() => setPasteNotice(null), 5000);
              return;
            }
          } catch {
            // ignore malformed JSON
          }
        }

        const flat = text.replace(/\s+/g, ' ');
        const allIds = flat.match(/\b20\d{11,16}\b/g) || [];
        if (allIds.length > 0 && token) {
          const recent: Array<{ roundId: string; number?: number; side: 'BIG' | 'SMALL' }> = [];
          const seen = new Set<string>();
          const rx1 = /\b(20\d{6}10005\d{4}|20\d{11,16})\s+([0-9])\s+(Big|Small)\b/gi;
          const rx2 = /\b(20\d{6}10005\d{4}|20\d{11,16})\s+(Big|Small)\s+([0-9])\b/gi;
          let m: RegExpExecArray | null;
          while ((m = rx1.exec(flat)) !== null && recent.length < 20) {
            const rid = m[1];
            const num = parseInt(m[2], 10);
            const sideWord = m[3].toUpperCase() as 'BIG' | 'SMALL';
            if (sideWord === (num >= 5 ? 'BIG' : 'SMALL') && !seen.has(rid)) {
              seen.add(rid);
              recent.push({ roundId: rid, number: num, side: sideWord });
            }
          }
          while ((m = rx2.exec(flat)) !== null && recent.length < 20) {
            const rid = m[1];
            const sideWord = m[2].toUpperCase() as 'BIG' | 'SMALL';
            const num = parseInt(m[3], 10);
            if (sideWord === (num >= 5 ? 'BIG' : 'SMALL') && !seen.has(rid)) {
              seen.add(rid);
              recent.push({ roundId: rid, number: num, side: sideWord });
            }
          }

          const wingo30Ids = allIds.filter((id) => /^20\d{6}10005\d{4}$/.test(id));
          const roundId = (wingo30Ids.length > 0 ? wingo30Ids : allIds).sort().pop()!;
          const timerMatch = flat.match(/\b0\s*0\s*:\s*([0-5])\s*(\d)\b/);
          const countdownSeconds = timerMatch
            ? parseInt(timerMatch[1] + timerMatch[2], 10)
            : 0;

          try {
            const res = await fetch('/api/ingest', {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
                'x-bridge-token': token,
              },
              body: JSON.stringify({
                roundId,
                countdownSeconds,
                settledRoundId: recent[0]?.roundId,
                winningNumber: recent[0]?.number ?? null,
                winningSide: recent[0]?.side ?? null,
                recentRounds: recent,
                note: `Pasted live text from tiranagam.ai (${recent.length} draws parsed, 0 API quota)`,
              }),
            });
            if (res.ok) {
              setPasteNotice(
                `Synced Round ${roundId} + ${recent.length} Game History draws from clipboard (0 quota).`
              );
              window.setTimeout(() => setPasteNotice(null), 5000);
              return;
            }
          } catch {
            // fall through
          }
        }
      }

      if (activeTab !== 'chrome') {
        const items = e.clipboardData?.items;
        if (!items) return;
        for (const item of Array.from(items)) {
          if (item.type.startsWith('image/')) {
            const file = item.getAsFile();
            if (!file) continue;
            const reader = new FileReader();
            reader.onload = () => {
              if (typeof reader.result === 'string') {
                scanImageDataUrl(reader.result, file.type || 'image/png');
              }
            };
            reader.readAsDataURL(file);
            break;
          }
        }
      }
    }

    window.addEventListener('paste', handleGlobalPaste);
    return () => window.removeEventListener('paste', handleGlobalPaste);
  }, [activeTab, scanImageDataUrl]);

  const navItems: Array<{
    id: ActiveTab;
    label: string;
    icon: typeof Activity;
  }> = [
    { id: 'dashboard', label: 'Live Dashboard', icon: Activity },
    { id: 'history', label: 'Round History', icon: Database },
    { id: 'chrome', label: 'Chrome Connect', icon: Chrome },
    { id: 'blueprint', label: 'FastAPI & Schema', icon: Code2 },
  ];

  const sectionBreadcrumb =
    activeTab === 'dashboard'
      ? 'Analytics / Live WinGo 30s Monitor'
      : activeTab === 'history'
        ? 'Analytics / Historical SQLite Ledger'
        : activeTab === 'chrome'
          ? 'Integrations / Chrome Window Live Sync'
          : 'Reference / Python FastAPI & SQLite Kit';

  const progressPct = Math.min(
    100,
    Math.max(0, ((30 - preciseSecondsRemaining) / 30) * 100)
  );
  const stakesAvailable =
    live.stakesVisibleOnSource !== false ||
    live.bigStake > 0 ||
    live.smallStake > 0;

  const sourceScopedRounds =
    live.source !== 'SIMULATED'
      ? rounds.filter((r) => r.source === live.source)
      : rounds;
  const windowedRounds =
    distWindow === 'ALL'
      ? sourceScopedRounds
      : sourceScopedRounds.slice(0, distWindow);
  const scopedBigWins = windowedRounds.filter(
    (r) => r.winningSide === 'BIG'
  ).length;
  const scopedSmallWins = windowedRounds.filter(
    (r) => r.winningSide === 'SMALL'
  ).length;
  const scopedTotal = scopedBigWins + scopedSmallWins;
  const displayBigPct = stakesAvailable
    ? live.bigPct
    : scopedTotal > 0
      ? Number(((scopedBigWins / scopedTotal) * 100).toFixed(2))
      : 50;
  const displaySmallPct = stakesAvailable
    ? live.smallPct
    : Number((100 - displayBigPct).toFixed(2));

  const lastSyncIso =
    mode === 'CHROME_BRIDGE' ? bridgeStats?.lastIngestAt ?? null : lastVisionScanAt;
  const lastSyncMs = lastSyncIso ? Date.parse(lastSyncIso) : NaN;
  const lastSyncAgeSec = Number.isFinite(lastSyncMs)
    ? Math.max(0, Math.floor((nowTickMs - lastSyncMs) / 1000))
    : null;
  const hasActiveLiveFeed =
    mode === 'SIMULATED' ||
    watchingScreen ||
    Boolean(remoteStream) ||
    (lastSyncAgeSec !== null && lastSyncAgeSec <= 45);

  return (
    <div className="min-h-screen flex bg-slate-50 text-slate-900">
      {/* Persistent hidden video element so screen capture keeps scanning across all tabs */}
      <video
        ref={videoRef}
        autoPlay
        muted
        playsInline
        className="sr-only"
      />
      {/* Desktop Sidebar (240px) */}
      <aside className="hidden lg:flex lg:w-60 lg:flex-col lg:fixed lg:inset-y-0 bg-white border-r border-slate-200 z-20">
        <div className="h-16 px-5 flex items-center border-b border-slate-200">
          <span className="font-display text-base font-bold tracking-tight text-slate-900 whitespace-nowrap">
            WinGo 30s Analytics
          </span>
        </div>

        <nav className="flex-1 p-3 space-y-1">
          {navItems.map((item) => {
            const Icon = item.icon;
            const active = activeTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setActiveTab(item.id)}
                className={`w-full flex items-center gap-3 px-3 py-2.5 text-sm font-medium rounded-lg transition-colors whitespace-nowrap cursor-pointer ${
                  active
                    ? 'bg-slate-900 text-white'
                    : 'text-slate-600 hover:text-slate-900 hover:bg-slate-100'
                }`}
              >
                <Icon className="w-4 h-4 shrink-0" />
                <span>{item.label}</span>
              </button>
            );
          })}
        </nav>

        <div className="p-4 border-t border-slate-200 space-y-2 text-xs">
          <div className="flex items-center justify-between text-slate-600">
            <span>WebSocket</span>
            <span className="font-mono font-medium text-slate-900 flex items-center gap-1.5">
              <span
                className={`w-1.5 h-1.5 rounded-full ${
                  wsConnected ? 'bg-emerald-600' : 'bg-amber-500'
                }`}
              />
              {wsConnected ? 'Connected' : 'Reconnecting'}
            </span>
          </div>
          <div className="flex items-center justify-between text-slate-600">
            <span>BroadcastChannel</span>
            <span className="font-mono text-slate-900">
              {bcActive
                ? siblingTabs > 0
                  ? `${siblingTabs} Tab(s) <1ms`
                  : 'Ready (<1ms)'
                : 'Unavailable'}
            </span>
          </div>
          <div className="flex items-center justify-between text-slate-600">
            <span>WebRTC P2P</span>
            <span className="font-mono text-slate-900">
              {remoteStream
                ? 'Receiving Media'
                : rtcConnectedPeers > 0
                  ? `${rtcConnectedPeers} Peer(s)`
                  : 'Mesh Ready'}
            </span>
          </div>
          <div className="flex items-center justify-between text-slate-600">
            <span>Active Feed</span>
            <span className="font-mono text-slate-900">
              {mode === 'SIMULATED'
                ? 'Simulated'
                : mode === 'CHROME_BRIDGE'
                  ? 'Chrome Bridge'
                  : 'Screen Watch'}
            </span>
          </div>
          {summary && (
            <div className="flex items-center justify-between text-slate-600">
              <span>SQLite Records</span>
              <span className="font-mono text-slate-900">
                {summary.totalRounds}
              </span>
            </div>
          )}
        </div>
      </aside>

      {/* Mobile Drawer */}
      {mobileMenuOpen && (
        <div className="fixed inset-0 z-40 lg:hidden flex">
          <div
            className="fixed inset-0 bg-slate-900/40"
            onClick={() => setMobileMenuOpen(false)}
          />
          <div className="relative w-64 max-w-xs bg-white h-full border-r border-slate-200 p-4 flex flex-col">
            <div className="flex items-center justify-between pb-4 border-b border-slate-200">
              <span className="font-display text-base font-bold text-slate-900">
                WinGo 30s Analytics
              </span>
              <button
                type="button"
                onClick={() => setMobileMenuOpen(false)}
                className="p-1.5 text-slate-500 hover:text-slate-900"
                aria-label="Close navigation"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <nav className="mt-4 space-y-1">
              {navItems.map((item) => {
                const Icon = item.icon;
                const active = activeTab === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => {
                      setActiveTab(item.id);
                      setMobileMenuOpen(false);
                    }}
                    className={`w-full flex items-center gap-3 px-3 py-2.5 text-sm font-medium rounded-lg transition-colors ${
                      active
                        ? 'bg-slate-900 text-white'
                        : 'text-slate-600 hover:bg-slate-100'
                    }`}
                  >
                    <Icon className="w-4 h-4" />
                    <span>{item.label}</span>
                  </button>
                );
              })}
            </nav>
          </div>
        </div>
      )}

      {/* Main Content Area */}
      <div className="flex-1 lg:pl-60 flex flex-col min-w-0">
        {/* Top Bar Contract: Single row, breadcrumb on left, 1 primary CTA on right */}
        <header className="h-16 bg-white border-b border-slate-200 px-4 sm:px-6 lg:px-8 flex items-center justify-between gap-8 sticky top-0 z-10">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              className="lg:hidden p-2 -ml-2 text-slate-600 hover:text-slate-900"
              aria-label="Open menu"
            >
              <Menu className="w-5 h-5" />
            </button>
            <span className="text-sm font-medium text-slate-700 truncate">
              {sectionBreadcrumb}
            </span>
          </div>

          <div className="shrink-0">
            {watchingScreen ? (
              <button
                type="button"
                onClick={stopScreenWatch}
                className="inline-flex items-center gap-2 px-4 py-2 text-xs font-medium text-white bg-red-600 hover:bg-red-700 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                <Square className="w-3.5 h-3.5" />
                Stop Chrome Watch
              </button>
            ) : (
              <button
                type="button"
                onClick={startScreenWatch}
                className="inline-flex items-center gap-2 px-4 py-2 text-xs font-medium text-white bg-blue-600 hover:bg-blue-700 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                <Eye className="w-3.5 h-3.5" />
                Watch Chrome Window
              </button>
            )}
          </div>
        </header>

        <main className="flex-1 p-4 sm:p-6 lg:p-8 max-w-[1440px] w-full mx-auto space-y-6">
          {activeTab === 'dashboard' && (
            <>
              {/* #1 Priority Hero: Real-Time Percentage Distribution & Live Round */}
              <section className="bg-white border border-slate-200 rounded-xl p-5 sm:p-6 space-y-5">
                <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
                  <div className="space-y-1">
                    <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
                      <span>
                        {live.source === 'SIMULATED'
                          ? 'Simulated WinGo 30s · Live 1s Stream'
                          : live.source === 'CHROME_BRIDGE'
                            ? 'Chrome Bridge · tiranagam.ai'
                            : 'Chrome Screen Watch · tiranagam.ai'}
                      </span>
                      <span aria-hidden="true">·</span>
                      <span
                        className={
                          !hasActiveLiveFeed
                            ? 'text-amber-700 font-medium'
                            : live.status === 'LOCKED'
                              ? 'text-amber-700 font-medium'
                              : 'text-emerald-700 font-medium'
                        }
                      >
                        {!hasActiveLiveFeed
                          ? 'Awaiting Live Chrome Connection'
                          : live.status === 'LOCKED'
                            ? 'Betting Locked (Drawing)'
                            : live.status === 'OBSERVING'
                              ? 'Observing Live Tab'
                              : 'Betting Open'}
                      </span>
                      <span aria-hidden="true">·</span>
                      <span className="font-mono text-slate-700">
                        Round {live.roundId}
                      </span>
                      {mode !== 'SIMULATED' && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span className="font-mono text-slate-600">
                            {lastSyncAgeSec !== null
                              ? `Synced ${lastSyncAgeSec}s ago`
                              : 'No packets yet'}
                          </span>
                        </>
                      )}
                    </div>
                    <h1 className="text-lg sm:text-xl font-bold tracking-tight text-slate-900">
                      {stakesAvailable
                        ? 'Real-Time Percentage Distribution (BIG vs SMALL)'
                        : 'Observed Win Percentage Distribution (BIG vs SMALL)'}
                    </h1>
                  </div>

                  <div className="flex flex-wrap items-center gap-4">
                    <div className="text-right">
                      <div className="text-[11px] font-medium text-slate-500">
                        Round Timer (ms)
                      </div>
                      <div
                        className={`text-2xl font-bold font-mono tabular-nums ${
                          preciseSecondsRemaining <= 5
                            ? 'text-red-600'
                            : 'text-slate-900'
                        }`}
                      >
                        00:
                        {String(Math.floor(preciseSecondsRemaining)).padStart(
                          2,
                          '0'
                        )}
                        <span className="text-sm text-slate-500">
                          .
                          {Math.floor((preciseSecondsRemaining % 1) * 10)}
                        </span>
                      </div>
                    </div>

                    <div className="h-8 w-px bg-slate-200 hidden sm:block" />

                    <div className="flex items-center gap-2">
                      {mode === 'SIMULATED' ? (
                        <button
                          type="button"
                          onClick={toggleSimulation}
                          className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                        >
                          {simulationRunning ? (
                            <>
                              <Pause className="w-3.5 h-3.5" />
                              Pause Sim
                            </>
                          ) : (
                            <>
                              <Play className="w-3.5 h-3.5" />
                              Resume Sim
                            </>
                          )}
                        </button>
                      ) : (
                        <>
                          <button
                            type="button"
                            onClick={() => handleClearHistory(mode)}
                            className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                          >
                            Reset Live
                          </button>
                          <button
                            type="button"
                            onClick={() => switchMode('SIMULATED')}
                            className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                          >
                            Switch to 1s Sim
                          </button>
                        </>
                      )}

                      <button
                        type="button"
                        onClick={() => setActiveTab('chrome')}
                        className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                      >
                        <Chrome className="w-3.5 h-3.5" />
                        Chrome Setup
                      </button>
                    </div>
                  </div>
                </div>

                {/* Actionable Alert when Live Mode has no active Chrome feed */}
                {!hasActiveLiveFeed && (
                  <div className="p-3.5 bg-amber-50 border border-amber-200 rounded-lg flex flex-col md:flex-row md:items-center justify-between gap-3">
                    <div className="space-y-0.5 text-xs text-amber-950">
                      <div className="font-semibold">
                        Live Chrome feed disconnected ({scopedTotal} draws stored)
                      </div>
                      <p className="text-amber-900">
                        {inIframe
                          ? 'Preview iframe blocks Watch Chrome Window. Open in a New Tab, run Option B Bridge / Ctrl+V paste from tiranagam.ai, or switch to 1s Live Sim for continuous 1-second updates.'
                          : 'Start Watch Chrome Window, paste tiranagam.ai text (Ctrl+V), or switch to 1s Live Sim for continuous 1-second percentage updates.'}
                      </p>
                    </div>
                    <div className="flex flex-wrap items-center gap-2 shrink-0">
                      {inIframe ? (
                        <a
                          href={typeof window !== 'undefined' ? window.location.origin : '/'}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="px-3 py-1.5 text-xs font-medium text-white bg-blue-600 hover:bg-blue-700 rounded-lg transition-colors whitespace-nowrap"
                        >
                          Open Full Tab
                        </a>
                      ) : (
                        <button
                          type="button"
                          onClick={startScreenWatch}
                          className="px-3 py-1.5 text-xs font-medium text-white bg-blue-600 hover:bg-blue-700 rounded-lg transition-colors whitespace-nowrap cursor-pointer"
                        >
                          Start Screen Watch
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => setActiveTab('chrome')}
                        className="px-3 py-1.5 text-xs font-medium text-amber-950 bg-white border border-amber-300 hover:bg-amber-100 rounded-lg transition-colors whitespace-nowrap cursor-pointer"
                      >
                        Option B (0-Quota)
                      </button>
                      <button
                        type="button"
                        onClick={() => switchMode('SIMULATED')}
                        className="px-3 py-1.5 text-xs font-medium text-white bg-slate-900 hover:bg-slate-800 rounded-lg transition-colors whitespace-nowrap cursor-pointer"
                      >
                        Run 1s Live Sim
                      </button>
                    </div>
                  </div>
                )}

                {pasteNotice && (
                  <div className="p-2.5 bg-emerald-50 border border-emerald-200 rounded-lg text-xs text-emerald-800 font-medium">
                    {pasteNotice}
                  </div>
                )}

                {/* Primary Live Percentage Distribution Display */}
                <div className="pt-2 border-t border-slate-100 space-y-3">
                  {!stakesAvailable && (
                    <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                      <span className="text-slate-500">
                        Live pool stakes are hidden by tiranagam.ai — showing real draw win split (updates every 30s settlement; timer updates every 50ms)
                      </span>
                      <div className="flex items-center gap-1 bg-slate-100 p-0.5 rounded-lg">
                        {(['ALL', 10, 20] as const).map((winOpt) => (
                          <button
                            key={String(winOpt)}
                            type="button"
                            onClick={() => setDistWindow(winOpt)}
                            className={`px-2 py-1 text-[11px] font-medium rounded-md transition-colors cursor-pointer ${
                              distWindow === winOpt
                                ? 'bg-white text-slate-900 shadow-xs'
                                : 'text-slate-600 hover:text-slate-900'
                            }`}
                          >
                            {winOpt === 'ALL' ? `All (${sourceScopedRounds.length})` : `Last ${winOpt}`}
                          </button>
                        ))}
                      </div>
                    </div>
                  )}

                  <div className="grid grid-cols-1 sm:grid-cols-3 items-end gap-3">
                    <div>
                      <div className="text-xs font-medium text-slate-500">
                        BIG Share (5–9)
                      </div>
                      <div className="text-3xl sm:text-4xl font-bold font-mono text-blue-700 mt-0.5">
                        {displayBigPct.toFixed(2)}%
                      </div>
                      <div className="text-xs font-mono text-slate-600 mt-1">
                        {stakesAvailable
                          ? `${formatCurrency(live.bigStake)} · ${live.bigParticipants.toLocaleString()} users`
                          : `${scopedBigWins} wins out of ${scopedTotal} draws`}
                      </div>
                    </div>

                    <div className="sm:text-center">
                      <div className="text-[11px] font-medium text-slate-500">
                        Current Spread
                      </div>
                      <div
                        className={`text-sm sm:text-base font-bold font-mono mt-0.5 ${
                          displayBigPct > displaySmallPct
                            ? 'text-blue-700'
                            : displaySmallPct > displayBigPct
                              ? 'text-amber-700'
                              : 'text-slate-700'
                        }`}
                      >
                        {Math.abs(displayBigPct - displaySmallPct) < 0.05
                          ? 'Balanced 50 / 50'
                          : displayBigPct > displaySmallPct
                            ? `BIG +${(displayBigPct - displaySmallPct).toFixed(2)}%`
                            : `SMALL +${(displaySmallPct - displayBigPct).toFixed(2)}%`}
                      </div>
                      {!stakesAvailable && live.lastWinningSide && (
                        <div className="text-[11px] font-mono text-slate-500 mt-0.5">
                          Last Draw: {live.lastWinningSide}
                          {live.lastWinningNumber !== null ? ` (${live.lastWinningNumber})` : ''}
                        </div>
                      )}
                    </div>

                    <div className="sm:text-right">
                      <div className="text-xs font-medium text-slate-500">
                        SMALL Share (0–4)
                      </div>
                      <div className="text-3xl sm:text-4xl font-bold font-mono text-amber-700 mt-0.5">
                        {displaySmallPct.toFixed(2)}%
                      </div>
                      <div className="text-xs font-mono text-slate-600 mt-1">
                        {stakesAvailable
                          ? `${formatCurrency(live.smallStake)} · ${live.smallParticipants.toLocaleString()} users`
                          : `${scopedSmallWins} wins out of ${scopedTotal} draws`}
                      </div>
                    </div>
                  </div>

                  {/* Full-Width Live Distribution Split Bar */}
                  <div className="h-4 w-full bg-amber-500 rounded-full overflow-hidden flex">
                    <div
                      className="h-full bg-blue-600 transition-all duration-300"
                      style={{ width: `${displayBigPct}%` }}
                    />
                  </div>
                </div>

                {/* 30-second countdown progress rail */}
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between text-[11px] text-slate-500">
                    <span>30s Round Progress (50ms Tick)</span>
                    <span className="font-mono">
                      {progressPct.toFixed(1)}% elapsed
                    </span>
                  </div>
                  <div className="h-1.5 w-full bg-slate-100 rounded-full overflow-hidden">
                    <div
                      className={`h-full transition-[width] duration-75 ease-linear ${
                        preciseSecondsRemaining <= 5
                          ? 'bg-amber-600'
                          : 'bg-slate-900'
                      }`}
                      style={{ width: `${progressPct}%` }}
                    />
                  </div>
                  {live.note && (
                    <p className="text-xs text-slate-500">{live.note}</p>
                  )}
                  {scanError && (
                    <div className="p-2.5 bg-red-50 border border-red-200 rounded-lg flex items-center justify-between gap-3 text-xs text-red-700">
                      <span>{scanError}</span>
                      {watchingScreen && (
                        <button
                          type="button"
                          onClick={captureAndScanFrame}
                          disabled={scanningNow}
                          className="px-2.5 py-1 font-medium bg-white border border-red-200 rounded text-red-800 hover:bg-red-100 whitespace-nowrap shrink-0 cursor-pointer"
                        >
                          Retry Now
                        </button>
                      )}
                    </div>
                  )}
                </div>

                {/* Side-by-Side Live Chrome Feed Strip (Local Screen Watch or WebRTC Remote Media Relay) */}
                {(watchingScreen || Boolean(remoteStream)) && (
                  <div className="pt-3 border-t border-slate-100 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                    <div className="flex items-center gap-3 min-w-0">
                      <video
                        ref={dashboardPreviewRef}
                        autoPlay
                        muted
                        playsInline
                        className="w-28 h-16 object-cover rounded-lg border border-slate-200 bg-slate-950 shrink-0"
                      />
                      <div className="min-w-0 space-y-1">
                        <div className="text-xs font-semibold text-slate-900 flex items-center gap-2">
                          <span>
                            {watchingScreen
                              ? `Live Chrome Mirror (Every ${scanIntervalSec}s)`
                              : 'WebRTC Live Chrome Mirror (Peer Stream)'}
                          </span>
                          {scanningNow && (
                            <span className="font-mono text-[11px] text-blue-600">
                              Reading...
                            </span>
                          )}
                        </div>
                        {lastScanResult?.recentNumbers &&
                        lastScanResult.recentNumbers.length > 0 ? (
                          <div className="flex flex-wrap items-center gap-2.5 font-mono text-xs">
                            {lastScanResult.recentNumbers
                              .slice(0, 8)
                              .map((item, idx) => (
                                <span
                                  key={idx}
                                  className={
                                    item.side === 'BIG'
                                      ? 'text-blue-700 font-semibold'
                                      : 'text-amber-700 font-semibold'
                                  }
                                >
                                  {item.side}·{item.number}
                                </span>
                              ))}
                          </div>
                        ) : (
                          <p className="text-xs text-slate-500 truncate">
                            {watchingScreen
                              ? 'Synced with shared Chrome window.'
                              : 'Receiving live WebRTC video & data from capturing tab.'}
                          </p>
                        )}
                      </div>
                    </div>

                    {watchingScreen && (
                      <button
                        type="button"
                        onClick={captureAndScanFrame}
                        disabled={scanningNow}
                        className="px-3 py-1.5 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50"
                      >
                        Sync Now
                      </button>
                    )}
                  </div>
                )}
              </section>

              {/* 4-Column Supporting KPI Strip */}
              <section className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-5">
                {stakesAvailable ? (
                  <>
                    {/* BIG Total Stake & Participants */}
                    <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-3">
                      <div className="flex items-center justify-between">
                        <span className="text-xs font-medium text-slate-500">
                          BIG Total Stake
                        </span>
                        <span className="font-mono text-xs font-semibold text-blue-700">
                          BIG (5–9)
                        </span>
                      </div>
                      <div className="text-2xl font-bold font-mono text-slate-900">
                        {formatCurrency(live.bigStake)}
                      </div>
                      <div className="pt-2 border-t border-slate-100 flex items-center justify-between text-xs text-slate-600">
                        <span>BIG Participants</span>
                        <span className="font-mono font-semibold text-slate-900">
                          {live.bigParticipants.toLocaleString()}
                        </span>
                      </div>
                    </div>

                    {/* SMALL Total Stake & Participants */}
                    <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-3">
                      <div className="flex items-center justify-between">
                        <span className="text-xs font-medium text-slate-500">
                          SMALL Total Stake
                        </span>
                        <span className="font-mono text-xs font-semibold text-amber-700">
                          SMALL (0–4)
                        </span>
                      </div>
                      <div className="text-2xl font-bold font-mono text-slate-900">
                        {formatCurrency(live.smallStake)}
                      </div>
                      <div className="pt-2 border-t border-slate-100 flex items-center justify-between text-xs text-slate-600">
                        <span>SMALL Participants</span>
                        <span className="font-mono font-semibold text-slate-900">
                          {live.smallParticipants.toLocaleString()}
                        </span>
                      </div>
                    </div>

                    {/* Difference & Higher Amount Side */}
                    <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-3">
                      <div className="flex items-center justify-between">
                        <span className="text-xs font-medium text-slate-500">
                          Higher Amount Side
                        </span>
                        <span
                          className={`font-mono text-xs font-semibold ${
                            live.leadingSide === 'BIG'
                              ? 'text-blue-700'
                              : live.leadingSide === 'SMALL'
                                ? 'text-amber-700'
                                : 'text-slate-700'
                          }`}
                        >
                          {live.leadingSide === 'TIED'
                            ? 'Equal Pool'
                            : `${live.leadingSide} Higher`}
                        </span>
                      </div>
                      <div
                        className={`text-2xl font-bold font-mono ${
                          live.leadingSide === 'BIG'
                            ? 'text-blue-700'
                            : live.leadingSide === 'SMALL'
                              ? 'text-amber-700'
                              : 'text-slate-900'
                        }`}
                      >
                        {live.leadingSide === 'TIED'
                          ? 'Tied (₹0)'
                          : `${live.leadingSide} +${formatCurrency(live.difference)}`}
                      </div>
                      <div className="pt-2 border-t border-slate-100 flex items-center justify-between text-xs text-slate-600">
                        <span>Total Combined Pool</span>
                        <span className="font-mono font-semibold text-slate-900">
                          {formatCurrency(live.bigStake + live.smallStake)}
                        </span>
                      </div>
                    </div>

                    {/* Last Winning Draw */}
                    <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-3">
                      <div className="flex items-center justify-between">
                        <span className="text-xs font-medium text-slate-500">
                          Last Winning Draw
                        </span>
                        <BarChart3 className="w-4 h-4 text-slate-400" />
                      </div>
                      <div
                        className={`text-2xl font-bold font-mono ${
                          live.lastWinningSide === 'BIG'
                            ? 'text-blue-700'
                            : live.lastWinningSide === 'SMALL'
                              ? 'text-amber-700'
                              : 'text-slate-500'
                        }`}
                      >
                        {live.lastWinningSide
                          ? `${live.lastWinningSide} · ${live.lastWinningNumber ?? '—'}`
                          : 'Pending'}
                      </div>
                      <div className="pt-2 border-t border-slate-100 flex items-center justify-between text-xs text-slate-600">
                        <span>Total Participants</span>
                        <span className="font-mono font-semibold text-slate-900">
                          {(live.bigParticipants + live.smallParticipants).toLocaleString()}
                        </span>
                      </div>
                    </div>
                  </>
                ) : (
                  <>
                    {/* Latest Winning Outcome (Live Site Mode) */}
                    <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-3">
                      <div className="flex items-center justify-between">
                        <span className="text-xs font-medium text-slate-500">
                          Latest Winning Draw
                        </span>
                        <span className="font-mono text-xs text-slate-500">
                          Live Result
                        </span>
                      </div>
                      <div
                        className={`text-2xl font-bold font-mono ${
                          live.lastWinningSide === 'BIG'
                            ? 'text-blue-700'
                            : live.lastWinningSide === 'SMALL'
                              ? 'text-amber-700'
                              : 'text-slate-500'
                        }`}
                      >
                        {live.lastWinningSide
                          ? `${live.lastWinningSide} · ${live.lastWinningNumber ?? '—'}`
                          : 'Waiting...'}
                      </div>
                      <div className="pt-2 border-t border-slate-100 flex items-center justify-between text-xs text-slate-600">
                        <span>Pool Stakes</span>
                        <span className="font-mono text-slate-500">
                          Hidden by site
                        </span>
                      </div>
                    </div>

                    {/* BIG Wins Count */}
                    <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-3">
                      <div className="flex items-center justify-between">
                        <span className="text-xs font-medium text-slate-500">
                          BIG Wins Observed
                        </span>
                        <span className="font-mono text-xs font-semibold text-blue-700">
                          BIG (5–9)
                        </span>
                      </div>
                      <div className="text-2xl font-bold font-mono text-blue-700">
                        {scopedBigWins} Wins
                      </div>
                      <div className="pt-2 border-t border-slate-100 flex items-center justify-between text-xs text-slate-600">
                        <span>Total Observed</span>
                        <span className="font-mono font-semibold text-slate-900">
                          {scopedTotal} rounds
                        </span>
                      </div>
                    </div>

                    {/* SMALL Wins Count */}
                    <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-3">
                      <div className="flex items-center justify-between">
                        <span className="text-xs font-medium text-slate-500">
                          SMALL Wins Observed
                        </span>
                        <span className="font-mono text-xs font-semibold text-amber-700">
                          SMALL (0–4)
                        </span>
                      </div>
                      <div className="text-2xl font-bold font-mono text-amber-700">
                        {scopedSmallWins} Wins
                      </div>
                      <div className="pt-2 border-t border-slate-100 flex items-center justify-between text-xs text-slate-600">
                        <span>Observed Lead</span>
                        <span className="font-mono font-semibold text-slate-900">
                          {scopedBigWins === scopedSmallWins
                            ? 'Tied'
                            : scopedBigWins > scopedSmallWins
                              ? `BIG +${scopedBigWins - scopedSmallWins}`
                              : `SMALL +${scopedSmallWins - scopedBigWins}`}
                        </span>
                      </div>
                    </div>

                    {/* Active Streak */}
                    <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-3">
                      <div className="flex items-center justify-between">
                        <span className="text-xs font-medium text-slate-500">
                          Active Streak
                        </span>
                        <BarChart3 className="w-4 h-4 text-slate-400" />
                      </div>
                      <div
                        className={`text-2xl font-bold font-mono ${
                          summary?.currentStreakSide === 'BIG'
                            ? 'text-blue-700'
                            : summary?.currentStreakSide === 'SMALL'
                              ? 'text-amber-700'
                              : 'text-slate-900'
                        }`}
                      >
                        {summary?.currentStreakSide
                          ? `${summary.currentStreakCount}x ${summary.currentStreakSide}`
                          : '—'}
                      </div>
                      <div className="pt-2 border-t border-slate-100 flex items-center justify-between text-xs text-slate-600">
                        <span>Feed Mode</span>
                        <span className="font-mono font-semibold text-slate-900">
                          {live.source === 'CHROME_BRIDGE' ? 'Bridge' : 'Screen'}
                        </span>
                      </div>
                    </div>
                  </>
                )}
              </section>

              {/* Historical Summary Bar */}
              {summary && summary.totalRounds > 0 && (
                <section className="bg-white border border-slate-200 rounded-xl px-5 py-3.5 flex flex-wrap items-center justify-between gap-4 text-xs">
                  <div className="flex flex-wrap items-center gap-6">
                    <div>
                      <span className="text-slate-500">Recorded Rounds: </span>
                      <span className="font-mono font-semibold text-slate-900">
                        {summary.totalRounds}
                      </span>
                    </div>
                    <div>
                      <span className="text-slate-500">Win Split: </span>
                      <span className="font-mono font-semibold text-blue-700">
                        {summary.bigWins} BIG
                      </span>
                      <span className="text-slate-400 mx-1">/</span>
                      <span className="font-mono font-semibold text-amber-700">
                        {summary.smallWins} SMALL
                      </span>
                    </div>
                    <div>
                      <span className="text-slate-500">BIG Win Rate: </span>
                      <span className="font-mono font-semibold text-slate-900">
                        {summary.bigWinRate}%
                      </span>
                    </div>
                    {summary.currentStreakSide && (
                      <div>
                        <span className="text-slate-500">Active Streak: </span>
                        <span
                          className={`font-mono font-semibold ${
                            summary.currentStreakSide === 'BIG'
                              ? 'text-blue-700'
                              : 'text-amber-700'
                          }`}
                        >
                          {summary.currentStreakCount}x {summary.currentStreakSide}
                        </span>
                      </div>
                    )}
                  </div>
                  <div className="text-slate-500">
                    Tracked Volume:{' '}
                    <span className="font-mono font-semibold text-slate-900">
                      {formatCurrency(summary.totalVolume)}
                    </span>
                  </div>
                </section>
              )}

              {/* Chart.js Visual Analytics */}
              <ChartsPanel live={live} rounds={rounds} />

              {/* Recent Rounds Table */}
              <RoundsTable
                rounds={
                  mode === 'SIMULATED'
                    ? rounds
                    : rounds.filter((r) => r.source === mode)
                }
                loading={loading}
                compact
                onViewAll={() => setActiveTab('history')}
              />
            </>
          )}

          {activeTab === 'history' && (
            <RoundsTable
              rounds={rounds}
              loading={loading}
              onClearHistory={handleClearHistory}
            />
          )}

          {activeTab === 'chrome' && (
            <ChromeConnectView
              mode={mode}
              bridgeToken={bridgeToken}
              bridgeStats={bridgeStats}
              watchingScreen={watchingScreen || Boolean(remoteStream)}
              captureStream={effectiveMirrorStream}
              scanIntervalSec={scanIntervalSec}
              lastScanResult={lastScanResult}
              scanError={scanError}
              scanningNow={scanningNow}
              onStartScreenWatch={startScreenWatch}
              onStopScreenWatch={stopScreenWatch}
              onChangeScanInterval={setScanIntervalSec}
              onTriggerManualScan={captureAndScanFrame}
              onScanImageDataUrl={scanImageDataUrl}
              onSwitchMode={switchMode}
            />
          )}

          {activeTab === 'blueprint' && <FastApiBlueprintView />}
        </main>
      </div>
    </div>
  );
}
