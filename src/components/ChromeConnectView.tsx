import {
  Check,
  Copy,
  Download,
  ExternalLink,
  Eye,
  Play,
  Radio,
  Square,
  Terminal,
  Upload,
} from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type {
  BridgeDiagnostics,
  DataSourceMode,
  VisionExtractResult,
} from '../types.ts';

interface ChromeConnectViewProps {
  mode: DataSourceMode;
  bridgeToken: string;
  bridgeStats: BridgeDiagnostics | null;
  watchingScreen: boolean;
  captureStream: MediaStream | null;
  scanIntervalSec: number;
  lastScanResult: VisionExtractResult | null;
  scanError: string | null;
  scanningNow: boolean;
  onStartScreenWatch: () => void;
  onStopScreenWatch: () => void;
  onChangeScanInterval: (sec: number) => void;
  onTriggerManualScan: () => void;
  onScanImageDataUrl: (imageBase64: string, mimeType: string) => void;
  onSwitchMode: (mode: DataSourceMode) => void;
}

export function ChromeConnectView({
  mode,
  bridgeToken,
  bridgeStats,
  watchingScreen,
  captureStream,
  scanIntervalSec,
  lastScanResult,
  scanError,
  scanningNow,
  onStartScreenWatch,
  onStopScreenWatch,
  onChangeScanInterval,
  onTriggerManualScan,
  onScanImageDataUrl,
  onSwitchMode,
}: ChromeConnectViewProps) {
  const previewVideoRef = useRef<HTMLVideoElement | null>(null);
  const [copiedScript, setCopiedScript] = useState(false);
  const [copiedConsole, setCopiedConsole] = useState(false);
  const [testSending, setTestSending] = useState(false);
  const [testResult, setTestResult] = useState<string | null>(null);
  const [inIframe, setInIframe] = useState(false);

  useEffect(() => {
    try {
      setInIframe(window.self !== window.top);
    } catch {
      setInIframe(true);
    }
  }, []);

  useEffect(() => {
    if (previewVideoRef.current) {
      previewVideoRef.current.srcObject = captureStream;
      if (captureStream) {
        previewVideoRef.current.play().catch(() => {});
      }
    }
  }, [captureStream]);

  // Support Ctrl+V pasting a screenshot directly on this view
  useEffect(() => {
    function handlePaste(e: ClipboardEvent) {
      const items = e.clipboardData?.items;
      if (!items) return;
      for (const item of Array.from(items)) {
        if (item.type.startsWith('image/')) {
          const file = item.getAsFile();
          if (!file) continue;
          const reader = new FileReader();
          reader.onload = () => {
            if (typeof reader.result === 'string') {
              onScanImageDataUrl(reader.result, file.type || 'image/png');
            }
          };
          reader.readAsDataURL(file);
          break;
        }
      }
    }
    window.addEventListener('paste', handlePaste);
    return () => window.removeEventListener('paste', handlePaste);
  }, [onScanImageDataUrl]);

  const appOrigin =
    typeof window !== 'undefined' ? window.location.origin : 'http://localhost:3000';
  const ingestUrl = `${appOrigin}/api/ingest`;

  // v1.5: Real-time zero-refresh bridge (works via Console OR Tampermonkey, with postMessage popup relay to bypass Cloud Run cookie/CORS)
  const bridgeCoreBody = `
  const DASHBOARD_ORIGIN = ${JSON.stringify(appOrigin)};
  const DASHBOARD_INGEST = ${JSON.stringify(ingestUrl)};
  const BRIDGE_TOKEN = ${JSON.stringify(bridgeToken)};
  const pageWin = typeof unsafeWindow !== 'undefined' ? unsafeWindow : window;

  if (pageWin.__WINGO_BRIDGE_ACTIVE__) {
    if (typeof pageWin.__WINGO_BRIDGE_LINK__ === 'function') {
      pageWin.__WINGO_BRIDGE_LINK__();
    }
    return;
  }
  pageWin.__WINGO_BRIDGE_ACTIVE__ = true;

  let lastPayloadSig = '';
  let lastPayloadObj = null;
  let lastPayloadJson = '';
  let statusEl = null;
  let dashWin = pageWin.opener || null;
  let needsLinkClick = false;

  function setStatus(msg, tone) {
    if (window.top !== window.self) return;
    if (!statusEl && document.body) {
      statusEl = document.createElement('div');
      statusEl.style.cssText =
        'position:fixed;bottom:10px;right:10px;z-index:2147483647;padding:8px 12px;' +
        'border-radius:8px;font:600 11px/1.35 monospace;color:#fff;cursor:pointer;' +
        'box-shadow:0 4px 14px rgba(0,0,0,0.35);transition:background 0.2s;';
      statusEl.title = 'Click to link Live Dashboard tab (no refresh) or re-sync';
      statusEl.addEventListener('click', () => {
        linkDashboardWindow();
      });
      document.body.appendChild(statusEl);
    }
    if (statusEl) {
      statusEl.style.background =
        tone === 'error' ? '#DC2626' : tone === 'link' ? '#2563EB' : tone === 'ok' ? '#059669' : '#0F172A';
      statusEl.textContent = '[WinGo Bridge] ' + msg;
    }
  }

  function linkDashboardWindow() {
    try {
      dashWin = window.open(DASHBOARD_ORIGIN + '/?bridge=popup', 'wingo_live_dashboard');
      if (dashWin) {
        needsLinkClick = false;
        setStatus('Linking Dashboard tab (real-time, no refresh)...', 'link');
        if (lastPayloadObj) {
          lastPayloadSig = '';
          dashWin.postMessage(
            { type: 'WINGO_BRIDGE_PACKET', token: BRIDGE_TOKEN, payload: lastPayloadObj },
            DASHBOARD_ORIGIN
          );
        }
      } else {
        setStatus('Allow popup for tiranagam.ai, then click this box again', 'error');
      }
    } catch (_) {
      setStatus('Could not open Dashboard tab—check popup blocker', 'error');
    }
  }
  pageWin.__WINGO_BRIDGE_LINK__ = linkDashboardWindow;

  window.addEventListener('message', (ev) => {
    if (ev.origin !== DASHBOARD_ORIGIN || !ev.data) return;
    if (ev.data.type === 'WINGO_DASHBOARD_READY') {
      dashWin = ev.source || dashWin;
      needsLinkClick = false;
      if (lastPayloadObj) {
        lastPayloadSig = '';
        pushUpdate(lastPayloadObj);
      }
    } else if (ev.data.type === 'WINGO_BRIDGE_ACK') {
      const draws = Array.isArray(lastPayloadObj?.recentRounds) ? lastPayloadObj.recentRounds.length : 0;
      setStatus(
        'LIVE ' +
          (ev.data.roundId || lastPayloadObj?.roundId || '') +
          (lastPayloadObj?.countdownSeconds ? ' (' + lastPayloadObj.countdownSeconds + 's)' : '') +
          (draws ? ' · ' + draws + ' draws' : ''),
        'ok'
      );
    }
  });

  function parseTextNumber(txt) {
    if (!txt) return 0;
    const cleaned = String(txt).replace(/[^0-9.]/g, '');
    const n = parseFloat(cleaned);
    return Number.isFinite(n) ? n : 0;
  }

  let lastSentAtMs = 0;

  function pushUpdate(payload) {
    if (!payload || !payload.roundId) return;
    lastPayloadObj = payload;
    const sig = JSON.stringify(payload);
    lastPayloadJson = sig;
    const nowMs = Date.now();
    if (sig === lastPayloadSig && !(dashWin && !dashWin.closed && nowMs - lastSentAtMs > 3000)) return;
    lastPayloadSig = sig;
    lastSentAtMs = nowMs;

    // 1) Fastest real-time path: direct postMessage to linked Dashboard tab (0 CORS, 0 cookie partitioning, 0 F5!)
    if (dashWin && !dashWin.closed) {
      try {
        dashWin.postMessage(
          { type: 'WINGO_BRIDGE_PACKET', token: BRIDGE_TOKEN, payload },
          DASHBOARD_ORIGIN
        );
        return;
      } catch (_) {
        dashWin = null;
      }
    }

    if (needsLinkClick) {
      setStatus('Click here once to Link Live Dashboard (No Refresh!)', 'link');
      return;
    }

    // 2) Tampermonkey background path (when installed & authenticated)
    if (typeof GM_xmlhttpRequest === 'function') {
      GM_xmlhttpRequest({
        method: 'POST',
        url: DASHBOARD_INGEST,
        headers: {
          'Content-Type': 'application/json',
          'x-bridge-token': BRIDGE_TOKEN,
        },
        data: sig,
        onload: (res) => {
          const finalUrl = res.finalUrl || '';
          if (res.status >= 200 && res.status < 300 && !finalUrl.includes('accounts.google.com') && !finalUrl.includes('__cookie_check')) {
            const draws = Array.isArray(payload.recentRounds) ? payload.recentRounds.length : 0;
            setStatus('LIVE ' + payload.roundId + (payload.countdownSeconds ? ' (' + payload.countdownSeconds + 's)' : '') + (draws ? ' · ' + draws + ' draws' : ''), 'ok');
          } else {
            needsLinkClick = true;
            setStatus('Click here once to Link Live Dashboard (No Refresh!)', 'link');
          }
        },
        onerror: () => {
          needsLinkClick = true;
          setStatus('Click here once to Link Live Dashboard (No Refresh!)', 'link');
        },
      });
      return;
    }

    // 3) Direct same-session fetch (works on public URLs; falls back cleanly to 1-click Live Link on IAP/CORS)
    fetch(DASHBOARD_INGEST, {
      method: 'POST',
      credentials: 'include',
      headers: {
        'Content-Type': 'application/json',
        'x-bridge-token': BRIDGE_TOKEN,
      },
      body: sig,
    })
      .then((r) => {
        if (!r.ok || (r.redirected && (r.url.includes('accounts.google.com') || r.url.includes('__cookie_check')))) {
          needsLinkClick = true;
          setStatus('Click here once to Link Live Dashboard (No Refresh!)', 'link');
          return;
        }
        const draws = Array.isArray(payload.recentRounds) ? payload.recentRounds.length : 0;
        setStatus(
          'LIVE ' + payload.roundId + (payload.countdownSeconds ? ' (' + payload.countdownSeconds + 's)' : '') + (draws ? ' · ' + draws + ' draws' : ''),
          'ok'
        );
      })
      .catch(() => {
        needsLinkClick = true;
        setStatus('Click here once to Link Live Dashboard (No Refresh!)', 'link');
      });
  }

  function extractFromJson(obj) {
    if (!obj || typeof obj !== 'object') return;
    const d = obj.data && typeof obj.data === 'object' ? obj.data : obj;
    const roundId = d.issueNumber || d.period || d.roundId || d.issue || d.gameNo || d.periodNo;
    if (roundId) {
      pushUpdate({
        roundId: String(roundId),
        countdownSeconds: Number(d.countdown ?? d.seconds ?? d.leftTime ?? d.timeLeft ?? 0),
        bigStake: Number(d.bigAmount ?? d.bigStake ?? d.bigBetAmount ?? 0),
        smallStake: Number(d.smallAmount ?? d.smallStake ?? d.smallBetAmount ?? 0),
        bigParticipants: Number(d.bigCount ?? d.bigUsers ?? 0),
        smallParticipants: Number(d.smallCount ?? d.smallUsers ?? 0),
        note: 'Live API/WS packet from tiranagam.ai (0 quota)',
      });
    }
    if (Array.isArray(d.list)) {
      const recent = d.list
        .filter((x) => x && (x.issueNumber || x.period) && x.number !== undefined)
        .slice(0, 15)
        .map((x) => ({
          roundId: String(x.issueNumber || x.period),
          number: Number(x.number),
        }));
      if (recent.length > 0) {
        let activeId = recent[0].roundId;
        try { activeId = (BigInt(recent[0].roundId) + 1n).toString(); } catch (_) {}
        pushUpdate({
          roundId: activeId,
          settledRoundId: recent[0].roundId,
          winningNumber: recent[0].number,
          recentRounds: recent,
          note: 'Live history sync from tiranagam.ai (0 quota)',
        });
      }
    }
  }

  function collectDocs() {
    const docs = [];
    if (document.body) docs.push(document);
    try {
      document.querySelectorAll('iframe').forEach((f) => {
        try {
          if (f.contentDocument && f.contentDocument.body) docs.push(f.contentDocument);
        } catch (_) {}
      });
    } catch (_) {}
    return docs;
  }

  function scanDom() {
    const docs = collectDocs();
    if (docs.length === 0) return;
    const raw = docs.map((d) => d.body.innerText || '').join(' ');
    const flat = raw.replace(/\\s+/g, ' ');

    // 1) Parse visible Game History rows ("2026121310005XXXX 5 Big" or "2026121310005XXXX Big 5")
    const recent = [];
    const seenHist = new Set();
    const rowRegex1 = /\\b(20\\d{6}10005\\d{4}|20\\d{11,16})\\s+([0-9])\\s+(Big|Small)\\b/gi;
    const rowRegex2 = /\\b(20\\d{6}10005\\d{4}|20\\d{11,16})\\s+(Big|Small)\\s+([0-9])\\b/gi;
    let m;
    while ((m = rowRegex1.exec(flat)) !== null && recent.length < 15) {
      const rid = m[1];
      const num = parseInt(m[2], 10);
      const sideWord = m[3].toUpperCase();
      if (sideWord === (num >= 5 ? 'BIG' : 'SMALL') && !seenHist.has(rid)) {
        seenHist.add(rid);
        recent.push({ roundId: rid, number: num, side: sideWord });
      }
    }
    while ((m = rowRegex2.exec(flat)) !== null && recent.length < 15) {
      const rid = m[1];
      const sideWord = m[2].toUpperCase();
      const num = parseInt(m[3], 10);
      if (sideWord === (num >= 5 ? 'BIG' : 'SMALL') && !seenHist.has(rid)) {
        seenHist.add(rid);
        recent.push({ roundId: rid, number: num, side: sideWord });
      }
    }

    // 2) Fallback: scan row elements in case winning digit is rendered as an SVG/image
    if (recent.length === 0) {
      docs.forEach((doc) => {
        const rowEls = doc.querySelectorAll('tr, [class*="row"], [class*="item"], [class*="record"]');
        rowEls.forEach((el) => {
          if (recent.length >= 15) return;
          const txt = (el.textContent || '').replace(/\\s+/g, ' ').trim();
          if (txt.length > 140) return;
          const idMatch = txt.match(/\\b(20\\d{6}10005\\d{4}|20\\d{11,16})\\b/);
          const sideMatch = txt.match(/\\b(Big|Small)\\b/i);
          if (idMatch && sideMatch && !seenHist.has(idMatch[1])) {
            const rid = idMatch[1];
            const sideWord = sideMatch[1].toUpperCase();
            const numMatch = txt.replace(rid, '').match(/\\b([0-9])\\b/);
            const num = numMatch ? parseInt(numMatch[1], 10) : undefined;
            seenHist.add(rid);
            recent.push({
              roundId: rid,
              number: num !== undefined && (num >= 5 ? 'BIG' : 'SMALL') === sideWord ? num : undefined,
              side: sideWord,
            });
          }
        });
      });
    }

    const allIds = flat.match(/\\b20\\d{11,16}\\b/g) || [];
    const wingo30Ids = allIds.filter((id) => /^20\\d{6}10005\\d{4}$/.test(id));
    const candidates = wingo30Ids.length > 0 ? wingo30Ids : allIds;
    let roundId = candidates.sort().pop() || null;

    if (!roundId && recent.length > 0) {
      try { roundId = (BigInt(recent[0].roundId) + 1n).toString(); } catch (_) {}
    }
    if (!roundId) {
      setStatus('Waiting for WinGo round ID on page...', 'idle');
      return;
    }

    let countdownSeconds = 0;
    const timerMatch = flat.match(/\\b0\\s*0\\s*:\\s*([0-5])\\s*(\\d)\\b/);
    if (timerMatch) {
      countdownSeconds = parseInt(timerMatch[1] + timerMatch[2], 10);
    }

    const bigEl = document.querySelector('[data-side="big"], .big-amount, .big-stake');
    const smallEl = document.querySelector('[data-side="small"], .small-amount, .small-stake');

    pushUpdate({
      roundId,
      countdownSeconds,
      settledRoundId: recent[0]?.roundId,
      winningNumber: recent[0]?.number ?? null,
      winningSide: recent[0]?.side ?? null,
      recentRounds: recent,
      bigStake: parseTextNumber(bigEl?.textContent),
      smallStake: parseTextNumber(smallEl?.textContent),
      note: 'Live DOM sync from tiranagam.ai (0 Gemini quota)',
    });
  }

  const NativeWS = pageWin.WebSocket;
  pageWin.WebSocket = function (...args) {
    const ws = new NativeWS(...args);
    ws.addEventListener('message', (ev) => {
      try {
        if (typeof ev.data === 'string' && ev.data.includes('{')) {
          const jsonText = ev.data.slice(ev.data.indexOf('{'));
          extractFromJson(JSON.parse(jsonText));
        }
      } catch (_) {}
    });
    return ws;
  };
  pageWin.WebSocket.prototype = NativeWS.prototype;

  const NativeFetch = pageWin.fetch;
  pageWin.fetch = async function (...args) {
    const res = await NativeFetch.apply(this, args);
    try {
      res.clone().json().then(extractFromJson).catch(() => {});
    } catch (_) {}
    return res;
  };

  const origOpen = pageWin.XMLHttpRequest.prototype.open;
  pageWin.XMLHttpRequest.prototype.open = function (...args) {
    this.addEventListener('load', () => {
      try {
        if (this.responseText && this.responseText.trim().startsWith('{')) {
          extractFromJson(JSON.parse(this.responseText));
        }
      } catch (_) {}
    });
    return origOpen.apply(this, args);
  };

  scanDom();
  setInterval(scanDom, 500);
`;

  const bridgeUserscript = `// ==UserScript==
// @name         WinGo 30s Real-Time Dashboard Bridge (tiranagam.ai)
// @namespace    wingo-analytics-bridge
// @version      1.5
// @description  Streams live WinGo 30s Round ID, timer, and history draws from tiranagam.ai (0 API quota, no F5)
// @match        https://tiranagam.ai/*
// @match        https://*.tiranagam.ai/*
// @grant        GM_xmlhttpRequest
// @grant        unsafeWindow
// @connect      *
// @run-at       document-idle
// ==/UserScript==

(function () {${bridgeCoreBody}})();`;

  const noRefreshConsoleSnippet = `(function () {${bridgeCoreBody}})();`;

  async function handleCopyScript() {
    await navigator.clipboard.writeText(bridgeUserscript);
    setCopiedScript(true);
    setTimeout(() => setCopiedScript(false), 2000);
  }

  async function handleCopyConsoleSnippet() {
    await navigator.clipboard.writeText(noRefreshConsoleSnippet);
    setCopiedConsole(true);
    setTimeout(() => setCopiedConsole(false), 2000);
  }

  function handleDownloadUserscript() {
    const blob = new Blob([bridgeUserscript], { type: 'text/javascript;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'tiranagam-wingo-bridge.user.js';
    a.click();
    URL.revokeObjectURL(url);
  }

  function handleFileUpload(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        onScanImageDataUrl(reader.result, file.type || 'image/png');
      }
    };
    reader.readAsDataURL(file);
  }

  async function handleSendTestBridgeEvent() {
    setTestSending(true);
    setTestResult(null);
    try {
      const nowId = `${new Date().toISOString().slice(0, 10).replace(/-/g, '')}30${Math.floor(1000 + Math.random() * 8999)}`;
      const big = Math.round(35000 + Math.random() * 25000);
      const small = Math.round(31000 + Math.random() * 25000);
      const num = Math.floor(Math.random() * 10);

      const res = await fetch('/api/ingest', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-bridge-token': bridgeToken,
        },
        body: JSON.stringify({
          roundId: nowId,
          countdownSeconds: 22,
          bigStake: big,
          smallStake: small,
          bigParticipants: Math.round(big / 400),
          smallParticipants: Math.round(small / 410),
          winningNumber: num,
          note: 'Verified Chrome Bridge ingest event',
        }),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      setTestResult(
        `Synced round ${nowId} (${num >= 5 ? 'BIG' : 'SMALL'} · ${num}) to SQLite & WebSocket.`
      );
    } catch (err) {
      setTestResult(err instanceof Error ? err.message : 'Test failed');
    } finally {
      setTestSending(false);
    }
  }

  return (
    <div className="space-y-6">
      {/* Iframe Permissions Policy Banner when inside AI Studio preview */}
      {inIframe && (
        <div className="bg-amber-50 border border-amber-200 rounded-xl p-5 flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div className="space-y-1">
            <h2 className="text-sm font-semibold text-amber-950">
              Preview Frame Blocks Screen Capture — Open in a Full Tab for Live Window Watch
            </h2>
            <p className="text-xs text-amber-900 leading-relaxed">
              Chrome blocks <span className="font-mono">getDisplayMedia</span> inside embedded preview iframes. Click{' '}
              <strong>Open Dashboard in New Tab</strong> to run the exact same app in its own browser tab where Chrome Window Watch works directly, or use{' '}
              <strong>Option B (Tampermonkey Bridge)</strong> below.
            </p>
          </div>
          <a
            href={appOrigin}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-2 px-4 py-2.5 text-xs font-medium text-white bg-slate-900 hover:bg-slate-800 rounded-lg transition-colors whitespace-nowrap shrink-0"
          >
            <ExternalLink className="w-3.5 h-3.5" />
            Open Dashboard in New Tab
          </a>
        </div>
      )}

      {/* Overview Header */}
      <div className="bg-white border border-slate-200 rounded-xl p-5">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div className="space-y-1 max-w-3xl">
            <h2 className="text-base font-semibold text-slate-900">
              Connect Logged-In Chrome Window (tiranagam.ai)
            </h2>
            <p className="text-sm text-slate-600 leading-relaxed">
              Stream live round data from <span className="font-mono text-slate-900">https://tiranagam.ai/</span> using either{' '}
              <strong>Chrome Window Screen Watch</strong> (in a standalone browser tab) or the{' '}
              <strong>Tampermonkey Bridge v1.2</strong> running inside your logged-in game tab.
            </p>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => onSwitchMode('SIMULATED')}
              className={`px-3 py-2 text-xs font-medium rounded-lg border transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                mode === 'SIMULATED'
                  ? 'bg-slate-900 text-white border-slate-900'
                  : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
              }`}
            >
              Use Simulated 30s Feed
            </button>
          </div>
        </div>
      </div>

      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
        {/* Option A: Chrome Window Screen Watch + Instant Screenshot Paste */}
        <div className="xl:col-span-6 bg-white border border-slate-200 rounded-xl p-5 space-y-4">
          <div>
            <div className="flex items-center gap-2">
              <Eye className="w-4 h-4 text-blue-600" />
              <h3 className="text-sm font-semibold text-slate-900">
                Option A · Watch Chrome Window (Standalone Tab)
              </h3>
            </div>
            <p className="text-xs text-slate-500 mt-1">
              Open this dashboard in a full Chrome tab, click <strong>Watch Chrome Window</strong>, and select your <span className="font-mono">tiranagam.ai</span> window. You can also paste (<span className="font-mono">Ctrl+V</span>) or upload a screenshot anytime.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            {!watchingScreen ? (
              <button
                type="button"
                onClick={onStartScreenWatch}
                className="inline-flex items-center gap-2 px-4 py-2 text-xs font-medium text-white bg-blue-600 hover:bg-blue-700 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                <Play className="w-3.5 h-3.5" />
                Watch Chrome Window
              </button>
            ) : (
              <button
                type="button"
                onClick={onStopScreenWatch}
                className="inline-flex items-center gap-2 px-4 py-2 text-xs font-medium text-white bg-red-600 hover:bg-red-700 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                <Square className="w-3.5 h-3.5" />
                Stop Watching
              </button>
            )}

            <select
              value={scanIntervalSec}
              onChange={(e) => onChangeScanInterval(Number(e.target.value))}
              aria-label="Scan frequency"
              className="px-3 py-2 text-xs bg-white border border-slate-200 rounded-lg text-slate-700"
            >
              <option value={1}>Scan every 1s (Fast)</option>
              <option value={2}>Scan every 2s</option>
              <option value={3}>Scan every 3s</option>
              <option value={5}>Scan every 5s</option>
            </select>

            <label className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-lg transition-colors cursor-pointer whitespace-nowrap shrink-0">
              <Upload className="w-3.5 h-3.5" />
              <span>{scanningNow ? 'Reading...' : 'Scan Screenshot'}</span>
              <input
                type="file"
                accept="image/*"
                onChange={handleFileUpload}
                className="sr-only"
              />
            </label>

            {watchingScreen && (
              <button
                type="button"
                onClick={onTriggerManualScan}
                disabled={scanningNow}
                className="px-3 py-2 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-lg transition-colors disabled:opacity-50 whitespace-nowrap shrink-0 cursor-pointer"
              >
                {scanningNow ? 'Reading frame...' : 'Scan Frame Now'}
              </button>
            )}
          </div>

          {scanError && (
            <div className="p-3 bg-red-50 border border-red-200 rounded-lg text-xs text-red-700 space-y-2">
              <p>{scanError}</p>
              {inIframe && (
                <a
                  href={appOrigin}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1.5 font-medium text-red-900 underline"
                >
                  Open in New Tab to enable screen capture
                  <ExternalLink className="w-3 h-3" />
                </a>
              )}
            </div>
          )}

          <div className="bg-slate-950 rounded-lg overflow-hidden border border-slate-800 aspect-video relative flex items-center justify-center">
            <video
              ref={previewVideoRef}
              autoPlay
              muted
              playsInline
              className={`w-full h-full object-contain ${watchingScreen ? 'block' : 'hidden'}`}
            />
            {!watchingScreen && (
              <div className="text-center px-6">
                <p className="text-xs font-medium text-slate-300">
                  {inIframe
                    ? 'Open in New Tab for live Chrome Window Watch, or press Ctrl+V to scan a screenshot'
                    : 'No Chrome window shared yet'}
                </p>
                <p className="text-[11px] text-slate-500 mt-1">
                  Select your Chrome tab or window logged into tiranagam.ai to read rounds automatically.
                </p>
              </div>
            )}
          </div>

          {lastScanResult && (
            <div className="p-3.5 bg-slate-50 border border-slate-200 rounded-lg space-y-2 text-xs">
              <div className="flex items-center justify-between text-slate-700 font-medium">
                <span>Latest Screen Reading</span>
                <span className="font-mono text-slate-500">
                  {lastScanResult.roundId || 'Round ID pending'}
                </span>
              </div>
              <p className="text-slate-600 leading-relaxed">
                {lastScanResult.rawSummary}
              </p>
              {lastScanResult.recentNumbers.length > 0 && (
                <div className="flex flex-wrap gap-3 pt-1 font-mono text-[11px]">
                  {lastScanResult.recentNumbers.slice(0, 8).map((item, i) => (
                    <span
                      key={i}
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
              )}
            </div>
          )}
        </div>

        {/* Option B: Zero-Quota Chrome Tab Bridge (No Refresh Console + Tampermonkey) */}
        <div className="xl:col-span-6 bg-white border border-slate-200 rounded-xl p-5 space-y-4">
          <div>
            <div className="flex items-center gap-2">
              <Terminal className="w-4 h-4 text-slate-700" />
              <h3 className="text-sm font-semibold text-slate-900">
                Option B · Free Unlimited Script Bridge v1.5 (Real-Time · No Refresh)
              </h3>
            </div>
            <p className="text-xs text-slate-500 mt-1">
              Runs live inside your already-open <span className="font-mono">tiranagam.ai</span> tab with <strong>zero page refresh (no F5)</strong> and <strong>zero API quota</strong>. Streams updates every 500ms via direct <span className="font-mono">postMessage</span> relay so Cloud Run cookies/CORS never block it.
            </p>
          </div>

          {/* Live Bridge Packet Telemetry */}
          <div className="p-3.5 bg-slate-50 border border-slate-200 rounded-lg grid grid-cols-3 gap-3 text-xs">
            <div>
              <div className="text-slate-500">Packets Received</div>
              <div className="font-mono font-semibold text-slate-900 mt-0.5">
                {bridgeStats?.ingestCount ?? 0}
              </div>
            </div>
            <div>
              <div className="text-slate-500">Last Synced Round</div>
              <div className="font-mono font-semibold text-slate-900 mt-0.5 truncate">
                {bridgeStats?.lastRoundId || 'Waiting...'}
              </div>
            </div>
            <div>
              <div className="text-slate-500">Last Packet Time</div>
              <div className="font-mono font-semibold text-slate-900 mt-0.5">
                {bridgeStats?.lastIngestAt
                  ? new Date(bridgeStats.lastIngestAt).toLocaleTimeString([], {
                      hour12: false,
                    })
                  : '—'}
              </div>
            </div>
          </div>

          <ol className="text-xs text-slate-600 space-y-1.5 list-decimal list-inside">
            <li>
              Click <strong>Copy No-Refresh Console Bridge</strong> below, switch to your open <span className="font-mono">tiranagam.ai</span> tab (<strong>F5 mat dabayein</strong>), press <span className="font-mono">Ctrl+Shift+J</span> (Console), type <span className="font-mono">allow pasting</span> if asked once, then paste (<span className="font-mono">Ctrl+V</span>) and press <span className="font-mono">Enter</span>.
            </li>
            <li>
              Bottom-right par ek blue badge dikhega: <span className="font-mono">[WinGo Bridge] Click here once to Link Live Dashboard</span>. Us par <strong>1 baar click</strong> karein — linked Dashboard tab khulte hi badge green (<span className="font-mono">LIVE ...</span>) ho jayega aur har second real-time data stream hoga (bina game refresh kiye).
            </li>
            <li>
              Agli baar jab aap naya tab kholein toh <strong>v1.5 Tampermonkey</strong> automatic run karega (ya kabhi bhi bina F5 ke <span className="font-mono">Ctrl+A</span> → <span className="font-mono">Ctrl+C</span> → Dashboard par <span className="font-mono">Ctrl+V</span> bhi chalega).
            </li>
          </ol>

          <div className="flex flex-wrap items-center gap-2.5">
            <button
              type="button"
              onClick={handleCopyConsoleSnippet}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-white bg-blue-600 hover:bg-blue-700 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              {copiedConsole ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
              {copiedConsole ? 'Copied No-Refresh Bridge' : 'Copy No-Refresh Console Bridge'}
            </button>

            <button
              type="button"
              onClick={handleCopyScript}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-white bg-slate-900 hover:bg-slate-800 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              {copiedScript ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
              {copiedScript ? 'Copied v1.5 Tampermonkey' : 'Copy v1.5 Tampermonkey'}
            </button>

            <button
              type="button"
              onClick={handleDownloadUserscript}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Download className="w-3.5 h-3.5" />
              Download .user.js
            </button>

            <button
              type="button"
              onClick={handleSendTestBridgeEvent}
              disabled={testSending}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Radio className="w-3.5 h-3.5" />
              {testSending ? 'Sending...' : 'Test Ingest'}
            </button>
          </div>

          {testResult && (
            <div className="p-3 bg-emerald-50 border border-emerald-200 rounded-lg text-xs text-emerald-800">
              {testResult}
            </div>
          )}

          <div className="bg-slate-950 border border-slate-800 rounded-lg p-3.5 overflow-x-auto max-h-72">
            <pre className="font-mono text-[11px] leading-relaxed text-slate-200 whitespace-pre">
              {bridgeUserscript}
            </pre>
          </div>

          <div className="flex items-center justify-between text-xs text-slate-500 pt-1">
            <span>Persistent Bridge Token</span>
            <span className="font-mono text-slate-800">{bridgeToken}</span>
          </div>
        </div>
      </div>
    </div>
  );
}
