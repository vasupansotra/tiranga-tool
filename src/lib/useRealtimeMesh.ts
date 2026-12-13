import { useCallback, useEffect, useRef, useState } from 'react';
import type {
  BridgeDiagnostics,
  DataSourceMode,
  LiveRoundState,
  RoundRecord,
  SummaryStats,
  VisionExtractResult,
  WsServerPayload,
} from '../types.ts';

export interface RealtimeStatePacket {
  mode?: DataSourceMode;
  simulationRunning?: boolean;
  bridgeToken?: string;
  bridgeStats?: BridgeDiagnostics;
  live?: LiveRoundState;
  rounds?: RoundRecord[];
  settledRound?: RoundRecord;
  summary?: SummaryStats;
  lastScanResult?: VisionExtractResult;
  emittedAtMs: number;
}

interface BcMessage {
  kind: 'hello' | 'bye' | 'state' | 'rtc-signal';
  senderTabId: string;
  targetTabId?: string;
  hasMedia?: boolean;
  packet?: RealtimeStatePacket;
  signalType?: 'offer' | 'answer' | 'ice';
  sdp?: RTCSessionDescriptionInit;
  candidate?: RTCIceCandidateInit;
}

interface UseRealtimeMeshOptions {
  wsRef: React.MutableRefObject<WebSocket | null>;
  myWsPeerId: string | null;
  localStream: MediaStream | null;
  onRemoteStatePacket: (packet: RealtimeStatePacket) => void;
}

const ICE_CONFIG: RTCConfiguration = {
  iceServers: [{ urls: 'stun:stun.l.google.com:19302' }],
};

export function useRealtimeMesh({
  wsRef,
  myWsPeerId,
  localStream,
  onRemoteStatePacket,
}: UseRealtimeMeshOptions) {
  const tabIdRef = useRef<string>(
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID()
      : `tab-${Math.random().toString(36).slice(2)}`
  );

  const bcRef = useRef<BroadcastChannel | null>(null);
  const peersRef = useRef<Map<string, RTCPeerConnection>>(new Map());
  const dataChannelsRef = useRef<Map<string, RTCDataChannel>>(new Map());
  const localStreamRef = useRef<MediaStream | null>(localStream);
  const onPacketRef = useRef(onRemoteStatePacket);

  const [bcActive, setBcActive] = useState(false);
  const [siblingTabs, setSiblingTabs] = useState(0);
  const [rtcConnectedPeers, setRtcConnectedPeers] = useState(0);
  const [remoteStream, setRemoteStream] = useState<MediaStream | null>(null);
  const [lastTransportLatencyMs, setLastTransportLatencyMs] = useState<number | null>(null);

  const siblingSetRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    onPacketRef.current = onRemoteStatePacket;
  }, [onRemoteStatePacket]);

  const refreshRtcCount = useCallback(() => {
    let openCount = 0;
    for (const pc of peersRef.current.values()) {
      if (pc.connectionState === 'connected' || pc.iceConnectionState === 'connected') {
        openCount += 1;
      }
    }
    setRtcConnectedPeers(openCount);
  }, []);

  const sendSignal = useCallback(
    (
      remoteId: string,
      signalType: 'offer' | 'answer' | 'ice',
      payload: { sdp?: RTCSessionDescriptionInit; candidate?: RTCIceCandidateInit }
    ) => {
      if (remoteId.startsWith('tab:')) {
        bcRef.current?.postMessage({
          kind: 'rtc-signal',
          senderTabId: tabIdRef.current,
          targetTabId: remoteId.slice(4),
          signalType,
          sdp: payload.sdp,
          candidate: payload.candidate,
        } satisfies BcMessage);
      } else if (remoteId.startsWith('ws:')) {
        const ws = wsRef.current;
        if (ws && ws.readyState === WebSocket.OPEN) {
          ws.send(
            JSON.stringify({
              type: 'rtc:signal',
              toPeerId: remoteId.slice(3),
              signalType,
              sdp: payload.sdp,
              candidate: payload.candidate,
            })
          );
        }
      }
    },
    [wsRef]
  );

  const wireDataChannel = useCallback((remoteKey: string, dc: RTCDataChannel) => {
    dataChannelsRef.current.set(remoteKey, dc);
    dc.onmessage = (ev) => {
      try {
        const packet = JSON.parse(String(ev.data)) as RealtimeStatePacket;
        if (typeof packet.emittedAtMs === 'number') {
          setLastTransportLatencyMs(Math.max(0, Date.now() - packet.emittedAtMs));
        }
        onPacketRef.current(packet);
      } catch {
        // ignore malformed data channel payload
      }
    };
    dc.onclose = () => {
      dataChannelsRef.current.delete(remoteKey);
      refreshRtcCount();
    };
    dc.onopen = () => {
      refreshRtcCount();
    };
  }, [refreshRtcCount]);

  const closePeer = useCallback((remoteKey: string) => {
    const dc = dataChannelsRef.current.get(remoteKey);
    if (dc) {
      dc.close();
      dataChannelsRef.current.delete(remoteKey);
    }
    const pc = peersRef.current.get(remoteKey);
    if (pc) {
      pc.close();
      peersRef.current.delete(remoteKey);
    }
    refreshRtcCount();
  }, [refreshRtcCount]);

  const getOrCreatePeer = useCallback(
    (remoteKey: string, isInitiator: boolean): RTCPeerConnection => {
      const existing = peersRef.current.get(remoteKey);
      if (existing && existing.signalingState !== 'closed') {
        return existing;
      }

      const pc = new RTCPeerConnection(ICE_CONFIG);
      peersRef.current.set(remoteKey, pc);

      // Attach local shared Chrome screen stream tracks if we are actively capturing
      const activeLocal = localStreamRef.current;
      if (activeLocal) {
        for (const track of activeLocal.getTracks()) {
          pc.addTrack(track, activeLocal);
        }
      }

      pc.onicecandidate = (event) => {
        if (event.candidate) {
          sendSignal(remoteKey, 'ice', { candidate: event.candidate.toJSON() });
        }
      };

      pc.onconnectionstatechange = () => {
        refreshRtcCount();
        if (pc.connectionState === 'failed' || pc.connectionState === 'closed') {
          closePeer(remoteKey);
        }
      };

      pc.ontrack = (event) => {
        const [inboundStream] = event.streams;
        if (inboundStream) {
          setRemoteStream(inboundStream);
          event.track.onended = () => {
            setRemoteStream(null);
          };
        }
      };

      pc.ondatachannel = (event) => {
        wireDataChannel(remoteKey, event.channel);
      };

      if (isInitiator) {
        const dc = pc.createDataChannel('wingo-realtime', { ordered: true });
        wireDataChannel(remoteKey, dc);
      }

      return pc;
    },
    [closePeer, refreshRtcCount, sendSignal, wireDataChannel]
  );

  const initiateOffer = useCallback(
    async (remoteKey: string) => {
      try {
        const pc = getOrCreatePeer(remoteKey, true);
        const offer = await pc.createOffer();
        await pc.setLocalDescription(offer);
        if (pc.localDescription) {
          sendSignal(remoteKey, 'offer', { sdp: pc.localDescription.toJSON() });
        }
      } catch {
        // Ignore transient offer race
      }
    },
    [getOrCreatePeer, sendSignal]
  );

  const handleIncomingSignal = useCallback(
    async (
      remoteKey: string,
      signalType: 'offer' | 'answer' | 'ice',
      sdp?: RTCSessionDescriptionInit,
      candidate?: RTCIceCandidateInit
    ) => {
      try {
        const pc = getOrCreatePeer(remoteKey, false);
        if (signalType === 'offer' && sdp) {
          await pc.setRemoteDescription(new RTCSessionDescription(sdp));
          const answer = await pc.createAnswer();
          await pc.setLocalDescription(answer);
          if (pc.localDescription) {
            sendSignal(remoteKey, 'answer', { sdp: pc.localDescription.toJSON() });
          }
        } else if (signalType === 'answer' && sdp) {
          if (pc.signalingState === 'have-local-offer') {
            await pc.setRemoteDescription(new RTCSessionDescription(sdp));
          }
        } else if (signalType === 'ice' && candidate) {
          await pc.addIceCandidate(new RTCIceCandidate(candidate));
        }
      } catch {
        // Ignore out-of-order signaling frames
      }
    },
    [getOrCreatePeer, sendSignal]
  );

  // Keep localStreamRef synced & re-negotiate tracks across active WebRTC peers when screen watch starts/stops
  useEffect(() => {
    localStreamRef.current = localStream;

    if (!localStream) {
      for (const pc of peersRef.current.values()) {
        for (const sender of pc.getSenders()) {
          if (sender.track) {
            try {
              pc.removeTrack(sender);
            } catch {
              // ignore
            }
          }
        }
      }
    } else {
      for (const [remoteKey, pc] of peersRef.current.entries()) {
        const existingTracks = new Set(
          pc.getSenders().map((s) => s.track?.id).filter(Boolean)
        );
        let added = false;
        for (const track of localStream.getTracks()) {
          if (!existingTracks.has(track.id)) {
            pc.addTrack(track, localStream);
            added = true;
          }
        }
        if (added) {
          pc.createOffer()
            .then((offer) => pc.setLocalDescription(offer))
            .then(() => {
              if (pc.localDescription) {
                sendSignal(remoteKey, 'offer', {
                  sdp: pc.localDescription.toJSON(),
                });
              }
            })
            .catch(() => {});
        }
      }
    }

    const ws = wsRef.current;
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(
        JSON.stringify({
          type: 'rtc:announce',
          hasMedia: Boolean(localStream),
        })
      );
    }

    bcRef.current?.postMessage({
      kind: 'hello',
      senderTabId: tabIdRef.current,
      hasMedia: Boolean(localStream),
    } satisfies BcMessage);
  }, [localStream, sendSignal, wsRef]);

  // Setup BroadcastChannel for sub-millisecond same-browser tab sync & local WebRTC signaling
  useEffect(() => {
    if (typeof BroadcastChannel === 'undefined') return;
    const channel = new BroadcastChannel('wingo_30s_realtime_bc');
    bcRef.current = channel;
    setBcActive(true);

    channel.onmessage = (ev: MessageEvent<BcMessage>) => {
      const msg = ev.data;
      if (!msg || msg.senderTabId === tabIdRef.current) return;

      const remoteKey = `tab:${msg.senderTabId}`;

      if (msg.kind === 'hello') {
        const alreadyKnown = siblingSetRef.current.has(msg.senderTabId);
        siblingSetRef.current.add(msg.senderTabId);
        setSiblingTabs(siblingSetRef.current.size);

        if (!alreadyKnown) {
          channel.postMessage({
            kind: 'hello',
            senderTabId: tabIdRef.current,
            hasMedia: Boolean(localStreamRef.current),
          } satisfies BcMessage);
        }

        // Deterministic tie-breaker so only one tab initiates WebRTC offer
        if (tabIdRef.current < msg.senderTabId || msg.hasMedia) {
          if (!peersRef.current.has(remoteKey) || msg.hasMedia) {
            initiateOffer(remoteKey);
          }
        }
      } else if (msg.kind === 'bye') {
        siblingSetRef.current.delete(msg.senderTabId);
        setSiblingTabs(siblingSetRef.current.size);
        closePeer(remoteKey);
      } else if (msg.kind === 'state' && msg.packet) {
        if (typeof msg.packet.emittedAtMs === 'number') {
          setLastTransportLatencyMs(
            Math.max(0, Date.now() - msg.packet.emittedAtMs)
          );
        }
        onPacketRef.current(msg.packet);
      } else if (
        msg.kind === 'rtc-signal' &&
        msg.targetTabId === tabIdRef.current &&
        msg.signalType
      ) {
        handleIncomingSignal(
          remoteKey,
          msg.signalType,
          msg.sdp,
          msg.candidate
        );
      }
    };

    channel.postMessage({
      kind: 'hello',
      senderTabId: tabIdRef.current,
      hasMedia: Boolean(localStreamRef.current),
    } satisfies BcMessage);

    const handleUnload = () => {
      channel.postMessage({
        kind: 'bye',
        senderTabId: tabIdRef.current,
      } satisfies BcMessage);
    };
    window.addEventListener('beforeunload', handleUnload);

    return () => {
      window.removeEventListener('beforeunload', handleUnload);
      handleUnload();
      channel.close();
      bcRef.current = null;
      for (const key of Array.from(peersRef.current.keys())) {
        closePeer(key);
      }
    };
  }, [closePeer, handleIncomingSignal, initiateOffer]);

  // Handle WebSocket WebRTC signaling messages for cross-browser / remote peers
  const handleWsSignaling = useCallback(
    (msg: WsServerPayload) => {
      if (!msg.fromPeerId) return;
      const remoteKey = `ws:${msg.fromPeerId}`;
      if (msg.type === 'rtc:peer-joined') {
        if (
          (myWsPeerId && myWsPeerId < msg.fromPeerId) ||
          Boolean(localStreamRef.current)
        ) {
          initiateOffer(remoteKey);
        }
      } else if (msg.type === 'rtc:peer-left') {
        closePeer(remoteKey);
      } else if (msg.type === 'rtc:signal' && msg.signalType) {
        handleIncomingSignal(
          remoteKey,
          msg.signalType,
          msg.sdp,
          msg.candidate
        );
      }
    },
    [closePeer, handleIncomingSignal, initiateOffer, myWsPeerId]
  );

  // Broadcast state packet instantaneously over both BroadcastChannel & all open WebRTC DataChannels
  const publishPacket = useCallback((packet: Omit<RealtimeStatePacket, 'emittedAtMs'>) => {
    const fullPacket: RealtimeStatePacket = {
      ...packet,
      emittedAtMs: Date.now(),
    };
    const serialized = JSON.stringify(fullPacket);

    try {
      bcRef.current?.postMessage({
        kind: 'state',
        senderTabId: tabIdRef.current,
        packet: fullPacket,
      } satisfies BcMessage);
    } catch {
      // ignore closed BroadcastChannel
    }

    for (const dc of dataChannelsRef.current.values()) {
      if (dc.readyState === 'open') {
        try {
          dc.send(serialized);
        } catch {
          // ignore transient DataChannel buffer issue
        }
      }
    }
  }, []);

  return {
    bcActive,
    siblingTabs,
    rtcConnectedPeers,
    remoteStream,
    lastTransportLatencyMs,
    handleWsSignaling,
    publishPacket,
  };
}
