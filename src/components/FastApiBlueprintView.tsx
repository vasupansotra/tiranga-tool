import { Check, Copy } from 'lucide-react';
import { useState } from 'react';

const SQLITE_SCHEMA = `-- WinGo 30s Analytics SQLite Schema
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
  big_pct REAL NOT NULL DEFAULT 50.0,
  small_pct REAL NOT NULL DEFAULT 50.0,
  winning_number INTEGER,
  winning_side TEXT,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_rounds_created_at ON rounds(created_at DESC);`;

const FASTAPI_MAIN = `# main.py — Python FastAPI + SQLite + WebSocket WinGo 30s Backend
import asyncio
import json
import random
import sqlite3
from datetime import datetime, timezone
from typing import List
from fastapi import FastAPI, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import HTMLResponse

DB_PATH = "wingo_analytics.db"
app = FastAPI(title="WinGo 30s Analytics")
app.add_middleware(CORSMiddleware, allow_origins=["*"], allow_methods=["*"], allow_headers=["*"])

def init_db():
    with sqlite3.connect(DB_PATH) as conn:
        conn.execute("""
            CREATE TABLE IF NOT EXISTS rounds (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                round_id TEXT NOT NULL UNIQUE,
                big_stake REAL NOT NULL,
                small_stake REAL NOT NULL,
                big_participants INTEGER NOT NULL,
                small_participants INTEGER NOT NULL,
                difference REAL NOT NULL,
                big_pct REAL NOT NULL,
                small_pct REAL NOT NULL,
                winning_number INTEGER,
                winning_side TEXT,
                created_at TEXT NOT NULL
            )
        """)

init_db()
clients: List[WebSocket] = []
seq = 1001

async def broadcast(payload: dict):
    msg = json.dumps(payload)
    for ws in list(clients):
        try:
            await ws.send_text(msg)
        except Exception:
            clients.remove(ws)

async def wingo_loop():
    global seq
    while True:
        round_id = f"{datetime.now(timezone.utc).strftime('%Y%m%d')}30{seq:04d}"
        seq += 1
        big_stake, small_stake = 1500.0, 1400.0
        big_users, small_users = 10, 9

        for sec in range(30, 0, -1):
            if sec > 5:
                big_stake += random.randint(600, 3200)
                small_stake += random.randint(550, 3100)
                big_users += random.randint(1, 8)
                small_users += random.randint(1, 8)
            total = big_stake + small_stake
            big_pct = round((big_stake / total) * 100, 2) if total else 50.0
            await broadcast({
                "type": "tick",
                "round_id": round_id,
                "seconds_remaining": sec,
                "big_stake": big_stake,
                "small_stake": small_stake,
                "big_participants": big_users,
                "small_participants": small_users,
                "difference": abs(big_stake - small_stake),
                "big_pct": big_pct,
                "small_pct": round(100 - big_pct, 2),
            })
            await asyncio.sleep(1)

        win_num = random.randint(0, 9)
        win_side = "BIG" if win_num >= 5 else "SMALL"
        total = big_stake + small_stake
        big_pct = round((big_stake / total) * 100, 2) if total else 50.0
        created_at = datetime.now(timezone.utc).isoformat()
        with sqlite3.connect(DB_PATH) as conn:
            conn.execute(
                "INSERT OR REPLACE INTO rounds (round_id, big_stake, small_stake, big_participants, small_participants, difference, big_pct, small_pct, winning_number, winning_side, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                (round_id, big_stake, small_stake, big_users, small_users, abs(big_stake - small_stake), big_pct, round(100 - big_pct, 2), win_num, win_side, created_at),
            )
        await broadcast({"type": "settled", "round_id": round_id, "winning_number": win_num, "winning_side": win_side})

@app.on_event("startup")
async def startup_event():
    asyncio.create_task(wingo_loop())

@app.get("/api/rounds")
def get_rounds():
    with sqlite3.connect(DB_PATH) as conn:
        conn.row_factory = sqlite3.Row
        rows = conn.execute("SELECT * FROM rounds ORDER BY id DESC LIMIT 50").fetchall()
    return [dict(r) for r in rows]

@app.websocket("/ws")
async def ws_endpoint(ws: WebSocket):
    await ws.accept()
    clients.append(ws)
    try:
        while True:
            await ws.receive_text()
    except WebSocketDisconnect:
        if ws in clients:
            clients.remove(ws)`;

export function FastApiBlueprintView() {
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  async function copyBlock(key: string, content: string) {
    await navigator.clipboard.writeText(content);
    setCopiedKey(key);
    setTimeout(() => setCopiedKey(null), 1800);
  }

  return (
    <div className="space-y-6">
      <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-2">
        <h2 className="text-base font-semibold text-slate-900">
          Python FastAPI + SQLite + Chart.js Reference Kit
        </h2>
        <p className="text-sm text-slate-600">
          Complete standalone source files and setup instructions if you want to run a local Python FastAPI + SQLite instance on your machine alongside Chrome.
        </p>
        <div className="pt-2 font-mono text-xs bg-slate-50 border border-slate-200 rounded-lg p-3 text-slate-700">
          pip install fastapi uvicorn websockets &amp;&amp; uvicorn main:app --host 0.0.0.0 --port 8000 --reload
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <div className="lg:col-span-5 bg-white border border-slate-200 rounded-xl p-5 space-y-3">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-semibold text-slate-900">
              SQLite Database Schema (schema.sql)
            </h3>
            <button
              type="button"
              onClick={() => copyBlock('schema', SQLITE_SCHEMA)}
              className="inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-md transition-colors cursor-pointer"
            >
              {copiedKey === 'schema' ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
              {copiedKey === 'schema' ? 'Copied' : 'Copy'}
            </button>
          </div>
          <pre className="bg-slate-950 text-slate-200 font-mono text-[11px] leading-relaxed p-4 rounded-lg overflow-x-auto">
            {SQLITE_SCHEMA}
          </pre>
        </div>

        <div className="lg:col-span-7 bg-white border border-slate-200 rounded-xl p-5 space-y-3">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-semibold text-slate-900">
              Python FastAPI WebSocket Server (main.py)
            </h3>
            <button
              type="button"
              onClick={() => copyBlock('fastapi', FASTAPI_MAIN)}
              className="inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-md transition-colors cursor-pointer"
            >
              {copiedKey === 'fastapi' ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
              {copiedKey === 'fastapi' ? 'Copied' : 'Copy'}
            </button>
          </div>
          <pre className="bg-slate-950 text-slate-200 font-mono text-[11px] leading-relaxed p-4 rounded-lg overflow-x-auto max-h-96">
            {FASTAPI_MAIN}
          </pre>
        </div>
      </div>
    </div>
  );
}
