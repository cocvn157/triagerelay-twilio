# TriageRelay Voice — Devpost Submission

## Project Title
**TriageRelay Voice**

## Tagline
Multilingual after-hours dental & urgent-care voice triage via Twilio ConversationRelay with deterministic ESI red-flag scoring, barge-in cancellation, DTMF routing, and PHI-redacted nurse handoffs.

## Track
Track 1: The Voice AI Agent (Twilio Voice AI Hackathon)

## Links
- **GitHub Repository:** https://github.com/cocvn157/triagerelay-twilio
- **Live Interactive Preview:** https://cocvn157.github.io/triagerelay-twilio/
- **Demo Video (MP4):** https://cdn.jsdelivr.net/gh/cocvn157/triagerelay-twilio@media/triagerelay-demo.mp4

## What It Does
Dental and urgent-care clinics lose critical minutes after hours when panicked callers hit rigid voicemail trees or speak Vietnamese or Spanish to English-only answering services. **TriageRelay Voice** connects Twilio `<ConversationRelay>` directly to a real-time clinical triage engine:

1. **Multilingual Voice Intake (`en-US`, `vi-VN`, `es-US`)**: Configured via `<Language>` TwiML tags and automatic utterance language detection.
2. **Deterministic Clinical Red-Flag & ESI Acuity Scoring (`ESI-1`–`ESI-5`)**: Immediately flags airway/throat compromise (`ESI-1` -> 911 directive + `<Hangup />`), uncontrolled bleeding, orbital/facial cellulitis with fever, and pediatric tooth avulsion (`ESI-2` -> immediate on-call clinician ringdown with tooth preservation instructions), while separating routine broken crowns (`ESI-4`) and handling symptom negations accurately.
3. **True Barge-In Interruption**: When a caller interrupts mid-sentence, Twilio sends an `interrupt` frame over WebSocket; the server aborts the active TTS token loop via `AbortController` within milliseconds.
4. **DTMF Touch-Tone Routing (`1`, `2`, `3`, `9`)**: Callers can press `1` for immediate nurse callback, `2` for pain/swelling triage, `3` for crown/trauma care, or `9` for 911 emergencies.
5. **PHI/PII Redaction & Audit (`POST /handoff`)**: Strips SSNs, payment card numbers, full DOBs, and raw caller phone numbers before any external webhook dispatch (`ONCALL_WEBHOOK_URL`).

## How We Built It
- **Backend (`server/`)**: Node.js + Express + `ws` WebSocket server (`POST /twiml`, `WS /ws/conversation-relay`, `WS /ws/ops-feed`, `POST /handoff`, `GET /health`), plus Twilio HMAC-SHA1 signature verification.
- **Clinical Engine (`shared/`)**: Zero-dependency TypeScript clinical scoring, negation filtering, localized spoken guidance, and PHI sanitization audit shared identically by the server and the standalone GitHub Pages browser simulator.
- **Clinical Daylight Console (`web/`)**: React + Vite + Lucide icons + bundled IBM Plex Sans/Mono in a calm clinical daylight palette (`#F8FAFC` / `#0F766E`) with live voice activity bars, transcript stream, ConversationRelay wire log, red-flag checklist, and redacted nurse handoff JSON drawer.
- **Verification**: 51 passing Vitest unit & live WebSocket integration tests, TypeScript strict check, Vite production bundle, and headless Chrome desktop (`1280x720`) & mobile (`390x844`) layout checks with zero console/page errors.
