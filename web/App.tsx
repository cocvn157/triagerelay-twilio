import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Activity,
  AlertTriangle,
  FileJson,
  MicOff,
  PhoneCall,
  RotateCcw,
  Send,
  ShieldCheck,
  Stethoscope,
  X
} from "lucide-react";
import { CLINICAL_SCENARIOS, LANGUAGE_LABELS } from "../shared/clinicalScenarios.js";
import type {
  AcuityLevel,
  HandoffPayload,
  IncomingRelayMessage,
  OutgoingRelayMessage,
  RedFlagChecklist,
  SupportedLanguage,
  TriageCaseReceipt,
  WireFrameEvent
} from "../shared/protocol.js";
import { TriageSession } from "../shared/triageEngine.js";
import { VoiceActivityBar } from "./components/VoiceActivityBar.js";

function formatClock(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "00:00:00.000";
  const hh = String(d.getHours()).padStart(2, "0");
  const mm = String(d.getMinutes()).padStart(2, "0");
  const ss = String(d.getSeconds()).padStart(2, "0");
  const ms = String(d.getMilliseconds()).padStart(3, "0");
  return `${hh}:${mm}:${ss}.${ms}`;
}

function acuityBadgeClass(acuity: AcuityLevel): string {
  if (acuity === "ESI-1" || acuity === "ESI-2") return "esi-pill critical";
  if (acuity === "ESI-3") return "esi-pill urgent";
  return "esi-pill routine";
}

const RED_FLAG_ITEMS: Array<{ key: keyof RedFlagChecklist; label: string }> = [
  { key: "airwayDistress", label: "Airway or breathing compromise" },
  { key: "uncontrolledBleeding", label: "Uncontrolled oral or facial bleeding" },
  { key: "facialCellulitisOrFever", label: "Facial cellulitis, eye swelling, or fever" },
  { key: "pediatricOrJawTrauma", label: "Pediatric dental avulsion or jaw trauma" }
];

const DTMF_BUTTONS = [
  { digit: "1", label: "Nurse callback", emergency: false },
  { digit: "2", label: "Pain & swelling", emergency: false },
  { digit: "3", label: "Crown & trauma", emergency: false },
  { digit: "9", label: "Emergency 911", emergency: true }
];

export default function App() {
  const [serverAvailable, setServerAvailable] = useState(false);
  const [language, setLanguage] = useState<SupportedLanguage>("en-US");
  const [activeScenarioId, setActiveScenarioId] = useState<string>("airway-en");
  const [utteranceInput, setUtteranceInput] = useState<string>("");
  const [receipt, setReceipt] = useState<TriageCaseReceipt>(() =>
    new TriageSession().getReceipt()
  );
  const [wireEvents, setWireEvents] = useState<WireFrameEvent[]>([]);
  const [isStreaming, setIsStreaming] = useState(false);
  const [streamBuffer, setStreamBuffer] = useState("");
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [handoffPacket, setHandoffPacket] = useState<HandoffPayload | null>(null);
  const [handoffNote, setHandoffNote] = useState<string>("");

  const wsRef = useRef<WebSocket | null>(null);
  const simSessionRef = useRef<TriageSession>(new TriageSession());
  const simAbortRef = useRef<AbortController | null>(null);
  const transcriptRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (transcriptRef.current) {
      transcriptRef.current.scrollTop = transcriptRef.current.scrollHeight;
    }
  }, [receipt.transcript.length, streamBuffer]);

  const pushWireEvent = useCallback((evt: WireFrameEvent) => {
    setWireEvents((prev) => [evt, ...prev].slice(0, 40));
  }, []);

  const connectOrInitSession = useCallback(
    async (targetLang: SupportedLanguage, tryServer: boolean) => {
      if (simAbortRef.current) {
        simAbortRef.current.abort();
        simAbortRef.current = null;
      }
      setIsStreaming(false);
      setStreamBuffer("");
      setHandoffPacket(null);
      setHandoffNote("");
      setWireEvents([]);

      const callSid = `CA-TR-${Math.random().toString(16).slice(2, 8).toUpperCase()}`;
      const setupMsg: IncomingRelayMessage = {
        type: "setup",
        callSid,
        from: "+14155550192",
        to: "+18005550142",
        customParameters: {
          language: targetLang,
          clinicUnit: "DENTAL-URGENT-AFTERHOURS"
        }
      };

      if (tryServer) {
        if (wsRef.current) {
          wsRef.current.close();
          wsRef.current = null;
        }
        const proto = window.location.protocol === "https:" ? "wss" : "ws";
        const ws = new WebSocket(`${proto}://${window.location.host}/ws/conversation-relay`);
        wsRef.current = ws;

        ws.onopen = () => {
          ws.send(JSON.stringify(setupMsg));
        };

        ws.onmessage = (event) => {
          const frame = JSON.parse(String(event.data)) as OutgoingRelayMessage;
          if (frame.type === "text") {
            setIsStreaming(!frame.last);
            setStreamBuffer((prev) => (frame.last ? "" : prev + frame.token));
            if (frame.last) {
              fetch(`/api/cases`)
                .then((r) => r.json())
                .then((data: { cases: TriageCaseReceipt[] }) => {
                  const found = data.cases.find((c) => c.callSid === callSid);
                  if (found) {
                    setReceipt(found);
                    if (found.handoff) setHandoffPacket(found.handoff);
                  }
                })
                .catch(() => {});
            }
          } else if (frame.type === "end" && frame.handoffData) {
            setIsStreaming(false);
            try {
              const parsed = JSON.parse(frame.handoffData) as HandoffPayload;
              setHandoffPacket(parsed);
            } catch {
              // ignore parse issue
            }
          }
        };

        ws.onerror = () => {
          ws.close();
        };
        return;
      }

      // Standalone GitHub Pages Simulation Mode
      const session = new TriageSession();
      simSessionRef.current = session;
      const out = await session.handleMessage(setupMsg);
      setReceipt(out.receipt);
      out.events.forEach(pushWireEvent);
      await streamSimulatedTokens(out.tokens, out.receipt);
    },
    [pushWireEvent]
  );

  const streamSimulatedTokens = async (
    tokens: string[],
    nextReceipt: TriageCaseReceipt,
    handoff?: HandoffPayload | null
  ) => {
    if (simAbortRef.current) {
      simAbortRef.current.abort();
    }
    const controller = new AbortController();
    simAbortRef.current = controller;
    setIsStreaming(tokens.length > 0);
    setStreamBuffer("");

    for (let i = 0; i < tokens.length; i++) {
      if (controller.signal.aborted) {
        setIsStreaming(false);
        return;
      }
      setStreamBuffer((prev) => prev + tokens[i]);
      const isLast = i === tokens.length - 1;
      if (!isLast) {
        await new Promise<void>((resolve) => {
          const t = window.setTimeout(resolve, 28);
          controller.signal.addEventListener(
            "abort",
            () => {
              window.clearTimeout(t);
              resolve();
            },
            { once: true }
          );
        });
      }
    }

    if (!controller.signal.aborted) {
      setIsStreaming(false);
      setStreamBuffer("");
      setReceipt(nextReceipt);
      if (handoff) {
        setHandoffPacket(handoff);
      }
    }
  };

  useEffect(() => {
    let active = true;
    const isStaticHost =
      window.location.hostname.endsWith("github.io") ||
      window.location.protocol === "file:";

    if (isStaticHost) {
      setServerAvailable(false);
      connectOrInitSession("en-US", false);
      return () => {
        active = false;
      };
    }

    fetch("/health")
      .then((res) => (res.ok ? res.json() : Promise.reject(new Error("no server"))))
      .then((data: { ok?: boolean; service?: string }) => {
        if (!active) return;
        const live = Boolean(data?.ok && data?.service === "triagerelay-twilio");
        setServerAvailable(live);
        if (live) {
          const proto = window.location.protocol === "https:" ? "wss" : "ws";
          const ops = new WebSocket(`${proto}://${window.location.host}/ws/ops-feed`);
          ops.onmessage = (e) => {
            try {
              const msg = JSON.parse(String(e.data)) as {
                type: "wire" | "receipt";
                event?: WireFrameEvent;
                receipt?: TriageCaseReceipt;
              };
              if (msg.type === "wire" && msg.event) {
                pushWireEvent(msg.event);
              } else if (msg.type === "receipt" && msg.receipt) {
                setReceipt(msg.receipt);
                if (msg.receipt.handoff) setHandoffPacket(msg.receipt.handoff);
              }
            } catch {
              // ignore malformed ops frame
            }
          };
          connectOrInitSession("en-US", true);
        } else {
          connectOrInitSession("en-US", false);
        }
      })
      .catch(() => {
        if (!active) return;
        setServerAvailable(false);
        connectOrInitSession("en-US", false);
      });

    return () => {
      active = false;
      wsRef.current?.close();
    };
  }, [connectOrInitSession, pushWireEvent]);

  const sendRelayFrame = async (msg: IncomingRelayMessage) => {
    if (serverAvailable && wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
      wsRef.current.send(JSON.stringify(msg));
      return;
    }

    if (msg.type === "interrupt" && simAbortRef.current) {
      simAbortRef.current.abort();
      simAbortRef.current = null;
      setIsStreaming(false);
      setStreamBuffer("");
    }

    const out = await simSessionRef.current.handleMessage(msg);
    out.events.forEach(pushWireEvent);
    setReceipt(out.receipt);
    if (out.tokens.length > 0) {
      await streamSimulatedTokens(out.tokens, out.receipt, out.handoff);
    } else if (out.handoff) {
      setHandoffPacket(out.handoff);
    }
  };

  const handleLanguageChange = (nextLang: SupportedLanguage) => {
    setLanguage(nextLang);
    connectOrInitSession(nextLang, serverAvailable);
  };

  const handleRunScenario = async (scenarioId: string) => {
    const found = CLINICAL_SCENARIOS.find((s) => s.id === scenarioId);
    if (!found) return;
    setActiveScenarioId(found.id);
    setLanguage(found.language);
    setUtteranceInput(found.utterance);
    await sendRelayFrame({
      type: "prompt",
      voicePrompt: found.utterance,
      lang: found.language
    });
  };

  const handleSendUtterance = async (e: React.FormEvent) => {
    e.preventDefault();
    const text = utteranceInput.trim();
    if (!text) return;
    setUtteranceInput("");
    await sendRelayFrame({
      type: "prompt",
      voicePrompt: text,
      lang: language
    });
  };

  const handleInterrupt = async () => {
    await sendRelayFrame({
      type: "interrupt",
      utteranceUntilInterrupt: streamBuffer || "Active TTS segment",
      durationUntilInterruptMs: 640
    });
  };

  const handleDtmf = async (digit: string) => {
    await sendRelayFrame({
      type: "dtmf",
      digit
    });
  };

  const handleDispatchHandoff = async () => {
    if (serverAvailable) {
      try {
        const res = await fetch("/handoff?format=json", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            CallSid: receipt.callSid,
            From: "+14155550192",
            language: receipt.language,
            summary:
              receipt.transcript
                .filter((t) => t.role === "caller")
                .map((t) => t.text)
                .join(" | ") || "Manual clinician handoff requested"
          })
        });
        if (res.ok) {
          const data = (await res.json()) as {
            handoffPacket: HandoffPayload;
            webhookDispatched: boolean;
          };
          setHandoffPacket(data.handoffPacket);
          setHandoffNote(
            data.webhookDispatched
              ? "Dispatched PHI-redacted packet to on-call webhook"
              : "Generated PHI-redacted handoff packet via POST /handoff"
          );
          setDrawerOpen(true);
          return;
        }
      } catch {
        // fall through to local sanitization
      }
    }

    const packet = simSessionRef.current.buildHandoffPacket();
    setHandoffPacket(packet);
    setHandoffNote("Generated PHI-redacted handoff packet locally");
    setDrawerOpen(true);
  };

  const activeScenario = useMemo(
    () => CLINICAL_SCENARIOS.find((s) => s.id === activeScenarioId) || CLINICAL_SCENARIOS[0],
    [activeScenarioId]
  );

  const voiceLabel = isStreaming
    ? "Agent speaking (TTS streaming)"
    : receipt.status === "interrupted"
      ? "Interrupted by caller barge-in"
      : receipt.status === "escalated"
        ? `Escalated (${receipt.assessment.disposition})`
        : "Listening on ConversationRelay";

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="brand-group">
          <span className="brand-mark" aria-hidden="true">
            <Stethoscope size={18} strokeWidth={1.75} />
          </span>
          <div className="brand-title-wrap">
            <h1 className="brand-wordmark">TriageRelay Voice</h1>
            <span className="brand-subtitle">
              After-hours dental &amp; urgent-care triage console
            </span>
          </div>
        </div>

        <div className="topbar-controls">
          <span className="mode-chip" title="Connection mode">
            <span className={serverAvailable ? "live-dot" : "live-dot sim"} />
            {serverAvailable ? "Live WebSocket" : "Standalone simulator"}
          </span>

          <label htmlFor="lang-select" className="sr-only" style={{ position: "absolute", width: 1, height: 1, overflow: "hidden" }}>
            Triage language
          </label>
          <select
            id="lang-select"
            className="lang-select"
            value={language}
            onChange={(e) => handleLanguageChange(e.target.value as SupportedLanguage)}
            aria-label="Triage language"
          >
            {(Object.keys(LANGUAGE_LABELS) as SupportedLanguage[]).map((code) => (
              <option key={code} value={code}>
                {LANGUAGE_LABELS[code]}
              </option>
            ))}
          </select>

          <button
            type="button"
            className="btn btn-sm"
            onClick={() => setDrawerOpen(true)}
          >
            <FileJson size={16} strokeWidth={1.5} />
            <span>Handoff packet</span>
          </button>
        </div>
      </header>

      <main className="workspace">
        {/* Left Column: Caller Simulator, Transcript & WebSocket Stream */}
        <section className="column" aria-label="Caller simulator and ConversationRelay stream">
          <div className="card">
            <div className="card-header">
              <div className="card-title-row">
                <span className="card-title-icon">
                  <PhoneCall size={16} strokeWidth={1.5} />
                </span>
                <h2 className="card-title">Live caller session</h2>
              </div>
              <div className="topbar-controls">
                <span className="card-meta mono">{receipt.callSid}</span>
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() => connectOrInitSession(language, serverAvailable)}
                >
                  <RotateCcw size={14} strokeWidth={1.5} />
                  <span>Reset call</span>
                </button>
              </div>
            </div>

            <div className="card-body">
              <div>
                <div className="dtmf-header" style={{ marginBottom: 8 }}>
                  <span className="section-label">Clinical test scenarios</span>
                  <span className="card-meta">{activeScenario.notes}</span>
                </div>
                <div className="scenario-grid">
                  {CLINICAL_SCENARIOS.map((sc) => (
                    <button
                      key={sc.id}
                      type="button"
                      className={`scenario-btn ${activeScenarioId === sc.id ? "active" : ""}`}
                      onClick={() => handleRunScenario(sc.id)}
                    >
                      <span className="scenario-esi">{sc.expectedAcuity}</span>
                      <span>{sc.title}</span>
                    </button>
                  ))}
                </div>
              </div>

              <div className="voice-strip">
                <div className="voice-status-left">
                  <VoiceActivityBar
                    isStreaming={isStreaming}
                    isInterrupted={receipt.status === "interrupted"}
                    isEscalated={receipt.status === "escalated"}
                  />
                  <div>
                    <div className="voice-state-label">{voiceLabel}</div>
                    <div className="voice-state-sub mono">
                      Barge-ins: {receipt.bargeInCount} | DTMF: {receipt.dtmfHistory.join(",") || "none"}
                    </div>
                  </div>
                </div>

                <button
                  type="button"
                  className="btn btn-danger btn-sm"
                  onClick={handleInterrupt}
                >
                  <MicOff size={15} strokeWidth={1.5} />
                  <span>Interrupt AI</span>
                </button>
              </div>

              <div className="transcript-box" ref={transcriptRef} aria-live="polite">
                {receipt.transcript.length === 0 ? (
                  <div className="transcript-empty">
                    Select a scenario or enter patient symptoms below to start triage
                  </div>
                ) : (
                  receipt.transcript.map((item) => (
                    <div key={item.id} className={`msg-row ${item.role}`}>
                      <div className="msg-meta">
                        <span className="msg-role">
                          {item.role === "caller"
                            ? `Caller (${item.language})`
                            : item.role === "agent"
                              ? `TriageRelay (${item.language})`
                              : "System event"}
                          {item.interrupted ? (
                            <span className="msg-interrupted-tag">INTERRUPTED</span>
                          ) : null}
                        </span>
                        <span className="mono">{formatClock(item.timestamp)}</span>
                      </div>
                      <p className="msg-text">{item.text}</p>
                    </div>
                  ))
                )}

                {isStreaming && streamBuffer ? (
                  <div className="msg-row agent">
                    <div className="msg-meta">
                      <span className="msg-role">TriageRelay (streaming)</span>
                      <span className="mono">LIVE</span>
                    </div>
                    <p className="msg-text">{streamBuffer}</p>
                  </div>
                ) : null}
              </div>

              <form className="composer-row" onSubmit={handleSendUtterance}>
                <input
                  type="text"
                  className="text-input"
                  value={utteranceInput}
                  onChange={(e) => setUtteranceInput(e.target.value)}
                  placeholder="Describe patient symptoms in English, Vietnamese, or Spanish"
                  aria-label="Patient utterance"
                />
                <button type="submit" className="btn btn-primary">
                  <Send size={15} strokeWidth={1.5} />
                  <span>Send</span>
                </button>
              </form>

              <div className="dtmf-section">
                <div className="dtmf-header">
                  <span className="section-label">Keypad DTMF routing</span>
                  <span className="card-meta">Immediate interruptible touch-tone signals</span>
                </div>
                <div className="dtmf-shortcuts">
                  {DTMF_BUTTONS.map((b) => (
                    <button
                      key={b.digit}
                      type="button"
                      className={`dtmf-key ${b.emergency ? "emergency" : ""}`}
                      onClick={() => handleDtmf(b.digit)}
                    >
                      <span className="dtmf-key-digit">Key {b.digit}</span>
                      <span className="dtmf-key-desc">{b.label}</span>
                    </button>
                  ))}
                </div>
              </div>
            </div>
          </div>

          <div className="card">
            <div className="card-header">
              <div className="card-title-row">
                <span className="card-title-icon">
                  <Activity size={16} strokeWidth={1.5} />
                </span>
                <h2 className="card-title">ConversationRelay wire log</h2>
              </div>
              <span className="card-meta mono">/ws/conversation-relay</span>
            </div>
            <div className="card-body">
              <div className="wire-log">
                {wireEvents.length === 0 ? (
                  <span className="card-meta">Awaiting WebSocket relay frames</span>
                ) : (
                  wireEvents.map((evt) => (
                    <div key={evt.id} className="wire-row">
                      <span className={`wire-dir ${evt.direction}`}>{evt.direction}</span>
                      <span className="wire-type">{evt.eventType}</span>
                      <span className="wire-summary">{evt.summary}</span>
                      <span className="wire-time">{formatClock(evt.timestamp)}</span>
                    </div>
                  ))
                )}
              </div>
            </div>
          </div>
        </section>

        {/* Right Column: Clinical Acuity, Red Flags, Guidance & Handoff */}
        <section className="column" aria-label="Clinical decision engine and PHI redaction">
          <div className="card">
            <div className="card-header">
              <div className="card-title-row">
                <span className="card-title-icon">
                  <AlertTriangle size={16} strokeWidth={1.5} />
                </span>
                <h2 className="card-title">Clinical acuity assessment</h2>
              </div>
              <span className={acuityBadgeClass(receipt.assessment.acuity)}>
                {receipt.assessment.acuity}
              </span>
            </div>

            <div className="card-body">
              <div className="acuity-band">
                <div className="stat-tile">
                  <span className="stat-label">Acuity band</span>
                  <span className="stat-value mono">{receipt.assessment.acuity}</span>
                </div>
                <div className="stat-tile">
                  <span className="stat-label">Risk score</span>
                  <span className="stat-value mono">{receipt.assessment.riskScore}/100</span>
                </div>
                <div className="stat-tile">
                  <span className="stat-label">Pathway</span>
                  <span className="stat-value" style={{ fontSize: 16 }}>
                    {receipt.assessment.pathway.replace("_", " ")}
                  </span>
                </div>
              </div>

              <div className="guidance-box">
                <span className="guidance-title">Disposition directive</span>
                <p className="guidance-text mono" style={{ fontSize: 12 }}>
                  {receipt.assessment.disposition}
                </p>
                <p className="guidance-text">{receipt.assessment.clinicianAction}</p>
              </div>

              <div>
                <div className="dtmf-header" style={{ marginBottom: 8 }}>
                  <span className="section-label">Red-flag screening checklist</span>
                  <span className="card-meta mono">
                    {receipt.assessment.evidence.length} triggered
                  </span>
                </div>
                <div className="checklist">
                  {RED_FLAG_ITEMS.map((item) => {
                    const triggered = receipt.assessment.redFlags[item.key];
                    const ev = receipt.assessment.evidence.find((e) => e.flag === item.key);
                    return (
                      <div
                        key={item.key}
                        className={`check-row ${triggered ? "triggered" : ""}`}
                      >
                        <div className="check-left">
                          <span className="check-dot" />
                          <div>
                            <div className="check-label">{item.label}</div>
                            {ev ? (
                              <div className="card-meta mono">
                                Matched: {ev.matchedTerms.join(", ")}
                              </div>
                            ) : null}
                          </div>
                        </div>
                        <span className="check-status">
                          {triggered ? `+${ev?.points ?? 0} PTS` : "CLEAR"}
                        </span>
                      </div>
                    );
                  })}
                </div>
              </div>

              <div className="guidance-box">
                <span className="guidance-title">
                  Patient home-care guidance ({receipt.language})
                </span>
                <p className="guidance-text">{receipt.assessment.homeCareGuidance}</p>
              </div>

              <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                <button
                  type="button"
                  className="btn btn-primary"
                  onClick={handleDispatchHandoff}
                  style={{ flex: 1 }}
                >
                  <ShieldCheck size={16} strokeWidth={1.5} />
                  <span>Generate &amp; inspect redacted handoff</span>
                </button>
              </div>
            </div>
          </div>
        </section>
      </main>

      {drawerOpen ? (
        <div
          className="drawer-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label="Redacted nurse handoff packet"
          onClick={(e) => {
            if (e.target === e.currentTarget) setDrawerOpen(false);
          }}
        >
          <div className="drawer-panel">
            <div className="drawer-header">
              <div className="card-title-row">
                <span className="card-title-icon">
                  <ShieldCheck size={16} strokeWidth={1.5} />
                </span>
                <h2 className="card-title">PHI-redacted nurse handoff</h2>
              </div>
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => setDrawerOpen(false)}
                aria-label="Close drawer"
              >
                <X size={16} strokeWidth={1.5} />
                <span>Close</span>
              </button>
            </div>

            <div className="drawer-body">
              {handoffNote ? (
                <div className="guidance-box">
                  <span className="guidance-title">Dispatch status</span>
                  <p className="guidance-text">{handoffNote}</p>
                </div>
              ) : null}

              {handoffPacket ? (
                <>
                  <div className="audit-grid">
                    <div className="audit-cell">
                      <span>SSN redacted</span>
                      <strong className="mono">{handoffPacket.redactionAudit.ssnRedacted}</strong>
                    </div>
                    <div className="audit-cell">
                      <span>Card redacted</span>
                      <strong className="mono">{handoffPacket.redactionAudit.cardRedacted}</strong>
                    </div>
                    <div className="audit-cell">
                      <span>DOB redacted</span>
                      <strong className="mono">{handoffPacket.redactionAudit.dobRedacted}</strong>
                    </div>
                    <div className="audit-cell">
                      <span>Safe dispatch</span>
                      <strong className="mono">
                        {handoffPacket.redactionAudit.safeForExternalDispatch ? "VERIFIED" : "BLOCKED"}
                      </strong>
                    </div>
                  </div>
                  <pre className="json-pre">{JSON.stringify(handoffPacket, null, 2)}</pre>
                </>
              ) : (
                <div className="guidance-box">
                  <span className="guidance-title">No handoff packet generated yet</span>
                  <p className="guidance-text">
                    Run a clinical scenario or click Generate redacted handoff to inspect the
                    sanitized JSON packet and PHI audit counters.
                  </p>
                </div>
              )}
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
