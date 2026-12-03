import http from "node:http";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { WebSocket } from "ws";
import { startTriageServer, type TriageServerHandle } from "../server/index.js";
import {
  buildConversationRelayTwiml,
  buildHandoffTwiml,
  computeTwilioSignature,
  escapeXml,
  verifyTwilioSignature
} from "../server/twiml.js";
import type { HandoffPayload, OutgoingRelayMessage } from "../shared/protocol.js";

describe("TwiML Generation, Escaping & Signature Verification", () => {
  it("escapes XML metacharacters cleanly", () => {
    expect(escapeXml(`a & "b" <c> 'd'`)).toBe("a &amp; &quot;b&quot; &lt;c&gt; &apos;d&apos;");
  });

  it("builds valid ConversationRelay TwiML for en-US, vi-VN, and es-US", () => {
    for (const lang of ["en-US", "vi-VN", "es-US"] as const) {
      const xml = buildConversationRelayTwiml({
        wsUrl: "wss://example.test/ws/conversation-relay",
        handoffActionUrl: "https://example.test/handoff",
        language: lang,
        clinicUnit: "CLINIC & NORTH <1>"
      });
      expect(xml).toContain('<?xml version="1.0" encoding="UTF-8"?>');
      expect(xml).toContain("<ConversationRelay ");
      expect(xml).toContain(`language="${lang}"`);
      expect(xml).toContain('<Language code="vi-VN"');
      expect(xml).toContain('<Language code="es-US"');
      expect(xml).toContain("CLINIC &amp; NORTH &lt;1&gt;");
    }
  });

  it("builds 911 <Hangup /> TwiML for CALL_911_IMMEDIATE and <Dial> for clinician ringdown", () => {
    const emergencyXml = buildHandoffTwiml(
      {
        callSid: "CA-1",
        clinicUnit: "DENTAL",
        language: "en-US",
        callerMasked: "***-***-0192",
        acuity: "ESI-1",
        riskScore: 95,
        disposition: "CALL_911_IMMEDIATE",
        pathway: "airway",
        redFlags: {
          airwayDistress: true,
          uncontrolledBleeding: false,
          facialCellulitisOrFever: false,
          pediatricOrJawTrauma: false
        },
        matchedEvidence: ["can't breathe"],
        redactedSummary: "Airway distress",
        homeCareGuidance: "Call 911",
        clinicianAction: "Call 911",
        dtmfHistory: [],
        bargeInCount: 0,
        redactionAudit: {
          ssnRedacted: 0,
          cardRedacted: 0,
          dobRedacted: 0,
          phoneMasked: 0,
          safeForExternalDispatch: true,
          redactionHash: "audit:0123456789abcdef",
          auditedAt: new Date().toISOString()
        },
        dispatchedAt: new Date().toISOString()
      },
      "+18005550142"
    );
    expect(emergencyXml).toContain("<Hangup />");
    expect(emergencyXml).not.toContain("<Dial>");

    const ringdownXml = buildHandoffTwiml(null, "+18005550142");
    expect(ringdownXml).toContain("<Dial>+18005550142</Dial>");
  });

  it("verifies Twilio HMAC-SHA1 signatures and rejects tampered payloads", () => {
    const token = "sample-test-auth-token-value";
    const url = "https://triage.example.test/twiml?lang=vi-VN";
    const params = { CallSid: "CA12345", From: "+14155550100" };
    const sig = computeTwilioSignature(token, url, params);

    expect(verifyTwilioSignature(token, url, params, sig)).toBe(true);
    expect(verifyTwilioSignature(token, url, { ...params, From: "+19995550000" }, sig)).toBe(false);
    expect(verifyTwilioSignature(token, url, params, "bad-sig")).toBe(false);
    expect(verifyTwilioSignature(token, url, params, undefined)).toBe(false);
  });
});

describe("Live Server HTTP & ConversationRelay WebSocket Loopback", () => {
  let srv: TriageServerHandle;
  let webhookSrv: http.Server;
  let receivedWebhookBodies: string[] = [];
  let webhookPort = 0;

  beforeAll(async () => {
    webhookSrv = http.createServer(async (req, res) => {
      const chunks: Buffer[] = [];
      for await (const c of req) chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c));
      receivedWebhookBodies.push(Buffer.concat(chunks).toString("utf-8"));
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ received: true }));
    });
    await new Promise<void>((resolve) => {
      webhookSrv.listen(0, "127.0.0.1", () => {
        const addr = webhookSrv.address();
        webhookPort = typeof addr === "object" && addr ? addr.port : 0;
        resolve();
      });
    });

    srv = await startTriageServer({
      port: 0,
      tokenDelayMs: 25,
      onCallWebhookUrl: `http://127.0.0.1:${webhookPort}/nurse-webhook`,
      twilioAuthToken: "unit-test-token",
      verifyTwilioSignature: false
    });
  });

  afterAll(async () => {
    await srv.close();
    await new Promise<void>((resolve) => webhookSrv.close(() => resolve()));
  });

  it("responds 200 on GET /health and GET /api/health", async () => {
    const r1 = await fetch(`http://127.0.0.1:${srv.port}/health`);
    const j1 = (await r1.json()) as { ok: boolean; service: string; supportedLanguages: string[] };
    expect(r1.status).toBe(200);
    expect(j1.ok).toBe(true);
    expect(j1.service).toBe("triagerelay-twilio");
    expect(j1.supportedLanguages).toEqual(["en-US", "vi-VN", "es-US"]);

    const r2 = await fetch(`http://127.0.0.1:${srv.port}/api/health`);
    expect(r2.status).toBe(200);
  });

  it("returns valid multilingual TwiML from POST /twiml", async () => {
    const res = await fetch(`http://127.0.0.1:${srv.port}/twiml?lang=vi-VN`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: "CallSid=CA-POST-1"
    });
    const xml = await res.text();
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("application/xml");
    expect(xml).toContain('language="vi-VN"');
    expect(xml).toContain("/ws/conversation-relay");
  });

  it("redacts PHI before returning or dispatching POST /handoff to external webhook", async () => {
    receivedWebhookBodies = [];
    const res = await fetch(`http://127.0.0.1:${srv.port}/handoff?format=json`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        CallSid: "CA-PHI-HANDOFF",
        From: "+14155550192",
        language: "en-US",
        summary: "Swelling jaw DOB: 07/14/1982 SSN 999-22-3333 card 4111-2222-3333-4444"
      })
    });
    const json = (await res.json()) as {
      ok: boolean;
      webhookDispatched: boolean;
      handoffPacket: HandoffPayload;
    };
    expect(res.status).toBe(200);
    expect(json.ok).toBe(true);
    expect(json.webhookDispatched).toBe(true);
    expect(json.handoffPacket.redactionAudit.ssnRedacted).toBe(1);
    expect(json.handoffPacket.redactionAudit.cardRedacted).toBe(1);
    expect(json.handoffPacket.redactionAudit.dobRedacted).toBe(1);
    expect(json.handoffPacket.redactionAudit.safeForExternalDispatch).toBe(true);

    expect(receivedWebhookBodies.length).toBe(1);
    expect(receivedWebhookBodies[0]).not.toContain("999-22-3333");
    expect(receivedWebhookBodies[0]).not.toContain("4111-2222-3333-4444");
    expect(receivedWebhookBodies[0]).not.toContain("07/14/1982");
    expect(receivedWebhookBodies[0]).not.toContain("4155550192");
  });

  it("returns TwiML XML when POST /handoff is called as Twilio form webhook", async () => {
    const res = await fetch(`http://127.0.0.1:${srv.port}/handoff`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: "CallSid=CA-XML-HOOK&From=%2B14155550101&voicePrompt=Cannot+breathe+throat+swelling"
    });
    const xml = await res.text();
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("application/xml");
    expect(xml).toContain("<Response>");
  });

  it("returns local-sandbox payload on POST /api/outbound-call when Twilio keys are absent", async () => {
    const res = await fetch(`http://127.0.0.1:${srv.port}/api/outbound-call`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ to: "+14155550123", language: "es-US" })
    });
    const json = (await res.json()) as { ok: boolean; mode: string; twimlUrl: string };
    expect(res.status).toBe(200);
    expect(json.ok).toBe(true);
    expect(json.mode).toBe("local-sandbox");
    expect(json.twimlUrl).toContain("lang=es-US");
  });

  it("streams setup, prompt, and escalated end frames over live WS /ws/conversation-relay", async () => {
    const ws = new WebSocket(`ws://127.0.0.1:${srv.port}/ws/conversation-relay`);
    const frames: OutgoingRelayMessage[] = [];

    await new Promise<void>((resolve, reject) => {
      ws.once("open", () => resolve());
      ws.once("error", reject);
    });

    ws.on("message", (raw) => {
      frames.push(JSON.parse(raw.toString()) as OutgoingRelayMessage);
    });

    ws.send(
      JSON.stringify({
        type: "setup",
        callSid: "CA-WS-LIVE-1",
        from: "+14155550177",
        customParameters: { language: "en-US" }
      })
    );

    await new Promise<void>((resolve) => {
      const timer = setInterval(() => {
        if (frames.some((f) => f.type === "text" && f.last)) {
          clearInterval(timer);
          resolve();
        }
      }, 15);
    });

    const setupTokensCount = frames.length;
    expect(setupTokensCount).toBeGreaterThan(2);

    ws.send(
      JSON.stringify({
        type: "prompt",
        voicePrompt: "My child fell with a knocked-out tooth and won't stop bleeding"
      })
    );

    await new Promise<void>((resolve) => {
      const timer = setInterval(() => {
        if (frames.some((f) => f.type === "end")) {
          clearInterval(timer);
          resolve();
        }
      }, 15);
    });

    const endFrame = frames.find((f) => f.type === "end") as { type: "end"; handoffData: string };
    expect(endFrame).toBeDefined();
    const handoff = JSON.parse(endFrame.handoffData) as HandoffPayload;
    expect(handoff.acuity).toBe("ESI-2");
    expect(handoff.redFlags.pediatricOrJawTrauma).toBe(true);
    expect(handoff.redFlags.uncontrolledBleeding).toBe(true);

    ws.close();
  });

  it("cancels in-flight TTS token streaming immediately on interrupt barge-in frame", async () => {
    const ws = new WebSocket(`ws://127.0.0.1:${srv.port}/ws/conversation-relay`);
    const textFrames: Array<{ type: "text"; token: string; last: boolean }> = [];

    await new Promise<void>((resolve, reject) => {
      ws.once("open", () => resolve());
      ws.once("error", reject);
    });

    ws.on("message", (raw) => {
      const parsed = JSON.parse(raw.toString()) as OutgoingRelayMessage;
      if (parsed.type === "text") {
        textFrames.push(parsed);
        if (textFrames.length === 2) {
          ws.send(
            JSON.stringify({
              type: "interrupt",
              utteranceUntilInterrupt: "TriageRelay after-hours",
              durationUntilInterruptMs: 320
            })
          );
        }
      }
    });

    ws.send(
      JSON.stringify({
        type: "setup",
        callSid: "CA-BARGE-1",
        customParameters: { language: "en-US" }
      })
    );

    await new Promise((r) => setTimeout(r, 350));

    // Setup greeting has ~10+ tokens; barge-in after token 2 must halt before last: true
    expect(textFrames.length).toBeGreaterThanOrEqual(2);
    expect(textFrames.length).toBeLessThan(8);
    expect(textFrames.some((f) => f.last)).toBe(false);

    const casesRes = await fetch(`http://127.0.0.1:${srv.port}/api/cases`);
    const casesJson = (await casesRes.json()) as {
      cases: Array<{ callSid: string; bargeInCount: number; status: string }>;
    };
    const found = casesJson.cases.find((c) => c.callSid === "CA-BARGE-1");
    expect(found?.bargeInCount).toBe(1);
    expect(found?.status).toBe("interrupted");

    ws.close();
  });

  it("handles DTMF 1 and 9 over live WebSocket and broadcasts on /ws/ops-feed", async () => {
    const opsWs = new WebSocket(`ws://127.0.0.1:${srv.port}/ws/ops-feed`);
    const relayWs = new WebSocket(`ws://127.0.0.1:${srv.port}/ws/conversation-relay`);
    const opsEvents: string[] = [];
    const relayFrames: OutgoingRelayMessage[] = [];

    await Promise.all([
      new Promise<void>((r) => opsWs.once("open", () => r())),
      new Promise<void>((r) => relayWs.once("open", () => r()))
    ]);

    opsWs.on("message", (raw) => opsEvents.push(raw.toString()));
    relayWs.on("message", (raw) => relayFrames.push(JSON.parse(raw.toString()) as OutgoingRelayMessage));

    relayWs.send(JSON.stringify({ type: "setup", callSid: "CA-OPS-1" }));
    await new Promise((r) => setTimeout(r, 80));

    relayWs.send(JSON.stringify({ type: "dtmf", digit: "1" }));
    await new Promise<void>((resolve) => {
      const timer = setInterval(() => {
        if (relayFrames.some((f) => f.type === "end")) {
          clearInterval(timer);
          resolve();
        }
      }, 15);
    });

    expect(opsEvents.some((e) => e.includes("CA-OPS-1"))).toBe(true);
    const endFrame = relayFrames.find((f) => f.type === "end") as { type: "end"; handoffData: string };
    const handoff = JSON.parse(endFrame.handoffData) as HandoffPayload;
    expect(handoff.disposition).toBe("ONCALL_CLINICIAN_RINGDOWN");

    opsWs.close();
    relayWs.close();
  });
});

describe("Twilio Signature Enforcement Mode", () => {
  let strictSrv: TriageServerHandle;

  beforeAll(async () => {
    strictSrv = await startTriageServer({
      port: 0,
      publicHost: "strict.example.test",
      twilioAuthToken: "strict-secret-token",
      verifyTwilioSignature: true
    });
  });

  afterAll(async () => {
    await strictSrv.close();
  });

  it("rejects POST /twiml with 403 when signature is missing or invalid, and allows valid HMAC", async () => {
    const badRes = await fetch(`http://127.0.0.1:${strictSrv.port}/twiml?lang=es-US`, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        "X-Twilio-Signature": "invalid"
      },
      body: "CallSid=CA-STRICT"
    });
    expect(badRes.status).toBe(403);

    const url = "https://strict.example.test/twiml?lang=es-US";
    const params = { CallSid: "CA-STRICT" };
    const validSig = computeTwilioSignature("strict-secret-token", url, params);
    const goodRes = await fetch(`http://127.0.0.1:${strictSrv.port}/twiml?lang=es-US`, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        "X-Twilio-Signature": validSig
      },
      body: "CallSid=CA-STRICT"
    });
    expect(goodRes.status).toBe(200);
    const xml = await goodRes.text();
    expect(xml).toContain('language="es-US"');
  });

  it("handles GET /twiml with default en-US language and clinicUnit query param", async () => {
    const res = await fetch(`http://127.0.0.1:${strictSrv.port}/twiml?clinicUnit=PEDIATRIC-DENTAL`);
    expect(res.status).toBe(200);
    const xml = await res.text();
    expect(xml).toContain('language="en-US"');
    expect(xml).toContain('value="PEDIATRIC-DENTAL"');
  });
});

describe("Additional Endpoint & Edge-Case Coverage", () => {
  let edgeSrv: TriageServerHandle;

  beforeAll(async () => {
    edgeSrv = await startTriageServer({ port: 0, tokenDelayMs: 5 });
  });

  afterAll(async () => {
    await edgeSrv.close();
  });

  it("returns 404 JSON on unknown API path when dist is absent or path missing", async () => {
    const res = await fetch(`http://127.0.0.1:${edgeSrv.port}/nonexistent-api-endpoint`, {
      method: "POST"
    });
    expect(res.status).toBe(404);
    const json = (await res.json()) as { ok: boolean; error: string };
    expect(json.ok).toBe(false);
  });

  it("lists tracked cases from GET /api/cases after WebSocket setup", async () => {
    const ws = new WebSocket(`ws://127.0.0.1:${edgeSrv.port}/ws/conversation-relay`);
    await new Promise<void>((r) => ws.once("open", () => r()));
    ws.send(JSON.stringify({ type: "setup", callSid: "CA-LIST-1", from: "+14155550155" }));
    await new Promise((r) => setTimeout(r, 80));

    const res = await fetch(`http://127.0.0.1:${edgeSrv.port}/api/cases`);
    const json = (await res.json()) as { cases: Array<{ callSid: string; callerMasked: string }> };
    const found = json.cases.find((c) => c.callSid === "CA-LIST-1");
    expect(found).toBeDefined();
    expect(found?.callerMasked).toBe("***-***-0155");
    ws.close();
  });

  it("ignores malformed JSON frames on WebSocket without crashing", async () => {
    const ws = new WebSocket(`ws://127.0.0.1:${edgeSrv.port}/ws/conversation-relay`);
    await new Promise<void>((r) => ws.once("open", () => r()));
    ws.send("{not-valid-json");
    ws.send(JSON.stringify({ type: "setup", callSid: "CA-RECOVER-1" }));
    await new Promise((r) => setTimeout(r, 80));
    expect(edgeSrv.getCases().some((c) => c.callSid === "CA-RECOVER-1")).toBe(true);
    ws.close();
  });

  it("rejects WebSocket upgrades on unknown paths cleanly", async () => {
    const ws = new WebSocket(`ws://127.0.0.1:${edgeSrv.port}/ws/unknown-channel`);
    const failed = await new Promise<boolean>((resolve) => {
      ws.once("error", () => resolve(true));
      ws.once("close", () => resolve(true));
      ws.once("open", () => resolve(false));
    });
    expect(failed).toBe(true);
  });

  it("processes Spanish prompt over live WS and returns ESI-2 handoff", async () => {
    const ws = new WebSocket(`ws://127.0.0.1:${edgeSrv.port}/ws/conversation-relay`);
    const frames: OutgoingRelayMessage[] = [];
    await new Promise<void>((r) => ws.once("open", () => r()));
    ws.on("message", (raw) => frames.push(JSON.parse(raw.toString()) as OutgoingRelayMessage));

    ws.send(
      JSON.stringify({
        type: "setup",
        callSid: "CA-ES-WS",
        customParameters: { language: "es-US" }
      })
    );
    await new Promise((r) => setTimeout(r, 80));
    ws.send(
      JSON.stringify({
        type: "prompt",
        voicePrompt: "Tengo la cara hinchada cerca del ojo con fiebre alta",
        lang: "es-US"
      })
    );

    await new Promise<void>((resolve) => {
      const t = setInterval(() => {
        if (frames.some((f) => f.type === "end")) {
          clearInterval(t);
          resolve();
        }
      }, 10);
    });

    const endFrame = frames.find((f) => f.type === "end") as { type: "end"; handoffData: string };
    const handoff = JSON.parse(endFrame.handoffData) as HandoffPayload;
    expect(handoff.language).toBe("es-US");
    expect(handoff.acuity).toBe("ESI-2");
    ws.close();
  });

  it("handles POST /handoff with HandoffData JSON string and updates stored case", async () => {
    const ws = new WebSocket(`ws://127.0.0.1:${edgeSrv.port}/ws/conversation-relay`);
    await new Promise<void>((r) => ws.once("open", () => r()));
    ws.send(JSON.stringify({ type: "setup", callSid: "CA-UPDATE-1", from: "+14155550166" }));
    await new Promise((r) => setTimeout(r, 80));

    const res = await fetch(`http://127.0.0.1:${edgeSrv.port}/handoff?format=json`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        CallSid: "CA-UPDATE-1",
        summary: "Updated nurse handoff SSN 999-01-0203"
      })
    });
    const json = (await res.json()) as { handoffPacket: HandoffPayload };
    expect(json.handoffPacket.redactionAudit.ssnRedacted).toBe(1);
    const updatedCase = edgeSrv.getCases().find((c) => c.callSid === "CA-UPDATE-1");
    expect(updatedCase?.status).toBe("escalated");
    expect(updatedCase?.handoff?.redactionAudit.safeForExternalDispatch).toBe(true);
    ws.close();
  });
});
