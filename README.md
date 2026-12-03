# TriageRelay Voice

**Multilingual After-Hours Dental & Urgent-Care Voice Triage Agent powered by Twilio ConversationRelay**

TriageRelay Voice answers after-hours clinic calls in English (`en-US`), Vietnamese (`vi-VN`), and Spanish (`es-US`), screens caller utterances against a deterministic clinical red-flag ESI scoring engine, supports true mid-utterance voice barge-in interruption via `AbortController`, handles immediate DTMF clinical routing (`1` / `2` / `3` / `9`), and dispatches PHI-redacted nurse/dentist handoff packets.

- **Live Interactive Simulator (GitHub Pages):** https://cocvn157.github.io/triagerelay-twilio/
- **Demo Video (1280x720 MP4):** https://cdn.jsdelivr.net/gh/cocvn157/triagerelay-twilio@media/triagerelay-demo.mp4
- **Track:** Twilio Voice AI Hackathon — Track 1: The Voice AI Agent

![TriageRelay Voice Console](demo/screenshot.png)

## Architecture

1. **Twilio ConversationRelay Webhook (`POST /twiml`)**
   - Generates `<Response><Connect action="..."><ConversationRelay .../></Connect></Response>` XML with `en-US`, `vi-VN`, and `es-US` language bindings, `interruptible="true"`, `dtmfDetection="true"`, and optional HMAC-SHA1 `X-Twilio-Signature` validation (`VERIFY_TWILIO_SIGNATURE=true`).
2. **Low-Latency Bidirectional Voice Loop (`WS /ws/conversation-relay`)**
   - Handles `setup`, `prompt`, `interrupt`, and `dtmf` events in real time.
   - Cancels active token streaming immediately via per-stream `AbortController` when a caller barges in (`interrupt`).
   - Broadcasts live wire telemetry and triage state updates to connected clinician dashboards via `WS /ws/ops-feed`.
3. **Deterministic Clinical Red-Flag & ESI Decision Engine (`shared/triageEngine.ts`)**
   - Screens multilingual symptoms (with negation filtering so phrases like *"no fever or bleeding"* do not false-trigger) across four high-risk clinical axes:
     - **Airway or breathing compromise** (`ESI-1` / `CALL_911_IMMEDIATE`)
     - **Uncontrolled oral or facial bleeding** (`ESI-2` / `ONCALL_CLINICIAN_RINGDOWN`)
     - **Facial cellulitis, orbital swelling, or high fever** (`ESI-2` / `ONCALL_CLINICIAN_RINGDOWN`)
     - **Pediatric dental avulsion or jaw trauma** (`ESI-2` / `ONCALL_CLINICIAN_RINGDOWN`, with cold milk/saline preservation guidance)
   - Routes non-emergent acute pain (`ESI-3`), broken temporary crowns (`ESI-4`), and routine inquiries (`ESI-5`) to safe home-care protocols or morning priority callbacks.
4. **PHI/PII Redaction & Safe-Storage Audit (`shared/redaction.ts` & `POST /handoff`)**
   - Strips Social Security numbers, payment card digits, and full dates of birth (`[REDACTED-SSN]`, `[REDACTED-CARD]`, `[REDACTED-DOB]`) and masks caller phone numbers (`***-***-0192`) before storing or forwarding packets to `ONCALL_WEBHOOK_URL`.
   - Generates a deterministic `RedactionAudit` verification record (`safeForExternalDispatch`, redaction counts, and content digest).

## DTMF Routing Table

| Key | Pathway | Acuity / Action |
| --- | --- | --- |
| `1` | Immediate nurse callback | Elevates to `ONCALL_CLINICIAN_RINGDOWN` and emits redacted handoff |
| `2` | Pain & swelling triage | Prompts caller for pain scale (1–10), fever, or facial swelling |
| `3` | Broken crown & trauma | Delivers temporary crown / avulsed tooth preservation guidance |
| `9` | Emergency airway / distress | Issues immediate 911 / ED directive (`ESI-1` + `<Hangup />`) |

## Local Setup & Verification

```bash
npm install
npx tsc --noEmit
npm test
npm run build
npm start
```

Open `http://127.0.0.1:8787` to run the Clinical Daylight Console against the live Express + WebSocket server. When deployed statically (e.g. GitHub Pages), the UI detects the absence of `/health` and switches cleanly into its standalone browser ConversationRelay simulator using the exact same `shared/` clinical engine and PHI redaction module.

## Environment Variables

See `.env.example` for optional `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `TWILIO_PHONE_NUMBER`, `ONCALL_CLINICIAN_NUMBER`, `ONCALL_WEBHOOK_URL`, `VERIFY_TWILIO_SIGNATURE`, and optional `GEMINI_API_KEY` configuration.

## License

MIT License — Copyright (c) 2026 Luu Quoc Trung (`@cocvn157`).
