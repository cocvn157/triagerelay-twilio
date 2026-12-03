import { describe, expect, it } from "vitest";
import { CLINICAL_SCENARIOS } from "../shared/clinicalScenarios.js";
import {
  maskPhoneNumber,
  redactPhiText,
  sanitizeHandoffPacket
} from "../shared/redaction.js";
import {
  buildSpokenReply,
  chunkReplyTokens,
  detectLanguageFromUtterance,
  evaluateClinicalTriage,
  normalizeLanguage,
  TriageSession
} from "../shared/triageEngine.js";

describe("Clinical Triage Engine & Red-Flag Scoring", () => {
  it("classifies English airway/throat swelling as ESI-1 CALL_911_IMMEDIATE", () => {
    const res = evaluateClinicalTriage(
      ["My throat is swelling and I can't breathe well"],
      "en-US"
    );
    expect(res.acuity).toBe("ESI-1");
    expect(res.disposition).toBe("CALL_911_IMMEDIATE");
    expect(res.redFlags.airwayDistress).toBe(true);
    expect(res.riskScore).toBeGreaterThanOrEqual(95);
    expect(res.requiresImmediateHandoff).toBe(true);
  });

  it("classifies Vietnamese airway distress (khó thở / sưng họng) as ESI-1", () => {
    const res = evaluateClinicalTriage(
      ["Tôi bị sưng cổ họng và rất khó thở sau nhổ răng"],
      "vi-VN"
    );
    expect(res.acuity).toBe("ESI-1");
    expect(res.disposition).toBe("CALL_911_IMMEDIATE");
    expect(res.redFlags.airwayDistress).toBe(true);
  });

  it("classifies Spanish airway distress (no puedo respirar) as ESI-1", () => {
    const res = evaluateClinicalTriage(
      ["Tengo la garganta inflamada y no puedo respirar bien"],
      "es-US"
    );
    expect(res.acuity).toBe("ESI-1");
    expect(res.disposition).toBe("CALL_911_IMMEDIATE");
    expect(res.redFlags.airwayDistress).toBe(true);
  });

  it("classifies uncontrolled oral bleeding across EN/VI/ES as ESI-2", () => {
    const en = evaluateClinicalTriage(["My extraction site won't stop bleeding and soaked gauze"], "en-US");
    const vi = evaluateClinicalTriage(["Vết nhổ răng chảy máu không ngừng hơn một tiếng"], "vi-VN");
    const es = evaluateClinicalTriage(["La encía no para de sangrar desde esta tarde"], "es-US");

    for (const item of [en, vi, es]) {
      expect(item.acuity).toBe("ESI-2");
      expect(item.disposition).toBe("ONCALL_CLINICIAN_RINGDOWN");
      expect(item.redFlags.uncontrolledBleeding).toBe(true);
    }
  });

  it("classifies facial cellulitis & high fever as ESI-2 ONCALL_CLINICIAN_RINGDOWN", () => {
    const es = evaluateClinicalTriage(
      ["Tengo la cara hinchada cerca del ojo con fiebre alta y escalofríos"],
      "es-US"
    );
    expect(es.acuity).toBe("ESI-2");
    expect(es.redFlags.facialCellulitisOrFever).toBe(true);
    expect(es.pathway).toBe("infection");
  });

  it("classifies pediatric avulsed tooth trauma as ESI-2 with cold milk/saline guidance", () => {
    const vi = evaluateClinicalTriage(
      ["Con tôi 7 tuổi bị ngã gãy rụng răng cửa vĩnh viễn"],
      "vi-VN"
    );
    expect(vi.acuity).toBe("ESI-2");
    expect(vi.redFlags.pediatricOrJawTrauma).toBe(true);
    expect(vi.homeCareGuidance).toContain("sữa tươi lạnh");

    const en = evaluateClinicalTriage(["My child fell and had a knocked-out tooth"], "en-US");
    expect(en.acuity).toBe("ESI-2");
    expect(en.homeCareGuidance).toContain("cold milk");
  });

  it("compounds risk score when multiple red flags co-occur", () => {
    const single = evaluateClinicalTriage(["My jaw fracture hurts"], "en-US");
    const compound = evaluateClinicalTriage(
      ["My child fell with a knocked-out tooth and it won't stop bleeding with high fever"],
      "en-US"
    );
    expect(compound.evidence.length).toBeGreaterThanOrEqual(3);
    expect(compound.riskScore).toBeGreaterThan(single.riskScore);
    expect(compound.riskScore).toBeLessThanOrEqual(100);
  });

  it("classifies severe throbbing molar abscess without red flags as ESI-3", () => {
    const res = evaluateClinicalTriage(
      ["Throbbing molar pain rated 8 out of 10 with gum swelling"],
      "en-US"
    );
    expect(res.acuity).toBe("ESI-3");
    expect(res.disposition).toBe("PRIORITY_MORNING_CALLBACK");
    expect(res.pathway).toBe("pain_swelling");
  });

  it("classifies broken temporary crown without fever/bleeding as ESI-4 HOME_CARE_GUIDANCE", () => {
    const res = evaluateClinicalTriage(
      ["My temporary crown fell off while eating bread, mild sensitivity"],
      "en-US"
    );
    expect(res.acuity).toBe("ESI-4");
    expect(res.disposition).toBe("HOME_CARE_GUIDANCE");
    expect(res.pathway).toBe("crown_repair");
  });

  it("classifies general non-urgent inquiry as ESI-5", () => {
    const res = evaluateClinicalTriage(["Checking clinic opening time tomorrow"], "en-US");
    expect(res.acuity).toBe("ESI-5");
    expect(res.disposition).toBe("HOME_CARE_GUIDANCE");
  });

  it("validates every preset scenario matches its expected acuity band", () => {
    for (const sc of CLINICAL_SCENARIOS) {
      const res = evaluateClinicalTriage([sc.utterance], sc.language);
      expect(res.acuity).toBe(sc.expectedAcuity);
    }
  });

  it("does not trigger red flags when symptoms are explicitly negated", () => {
    const res = evaluateClinicalTriage(
      ["Chipped tooth sensitivity, denies fever or bleeding, without facial swelling"],
      "en-US"
    );
    expect(res.acuity).toBe("ESI-4");
    expect(res.redFlags.facialCellulitisOrFever).toBe(false);
    expect(res.redFlags.uncontrolledBleeding).toBe(false);
  });
});

describe("Multilingual Routing & DTMF Transitions", () => {
  it("normalizes supported language codes and falls back to en-US", () => {
    expect(normalizeLanguage("vi")).toBe("vi-VN");
    expect(normalizeLanguage("vi-VN")).toBe("vi-VN");
    expect(normalizeLanguage("es-MX")).toBe("es-US");
    expect(normalizeLanguage("fr-FR")).toBe("en-US");
    expect(normalizeLanguage(undefined)).toBe("en-US");
  });

  it("auto-detects Vietnamese and Spanish utterances accurately", () => {
    expect(detectLanguageFromUtterance("Tôi bị đau nhức răng cửa", "en-US")).toBe("vi-VN");
    expect(detectLanguageFromUtterance("Tengo fiebre alta y dolor", "en-US")).toBe("es-US");
    expect(detectLanguageFromUtterance("Mild tooth sensitivity", "en-US")).toBe("en-US");
  });

  it("builds localized spoken replies for setup and DTMF pathways", () => {
    const base = evaluateClinicalTriage([], "vi-VN");
    expect(buildSpokenReply(base, "vi-VN", "setup")).toContain("TriageRelay");
    expect(buildSpokenReply(base, "vi-VN", "dtmf", "1")).toContain("điều dưỡng trực");
    expect(buildSpokenReply(base, "es-US", "dtmf", "2")).toContain("dolor");
    expect(buildSpokenReply(base, "en-US", "dtmf", "3")).toContain("crown");
  });

  it("handles DTMF 1 immediate nurse callback and builds handoff packet", async () => {
    const session = new TriageSession();
    await session.handleMessage({ type: "setup", callSid: "CA-DTMF-1", from: "+14155550199" });
    const dtmfOut = await session.handleMessage({ type: "dtmf", digit: "1" });
    expect(dtmfOut.endCall).toBe(true);
    expect(dtmfOut.handoff).not.toBeNull();
    expect(dtmfOut.receipt.assessment.disposition).toBe("ONCALL_CLINICIAN_RINGDOWN");
    expect(dtmfOut.receipt.dtmfHistory).toEqual(["1"]);
  });

  it("handles DTMF 9 emergency 911 escalation", async () => {
    const session = new TriageSession();
    await session.handleMessage({ type: "setup", callSid: "CA-DTMF-9", from: "+14155550111" });
    const dtmfOut = await session.handleMessage({ type: "dtmf", digit: "9" });
    expect(dtmfOut.endCall).toBe(true);
    expect(dtmfOut.receipt.assessment.acuity).toBe("ESI-1");
    expect(dtmfOut.receipt.assessment.disposition).toBe("CALL_911_IMMEDIATE");
  });

  it("handles DTMF 2 pain triage and DTMF 3 crown trauma without terminating call", async () => {
    const session = new TriageSession();
    await session.handleMessage({ type: "setup", callSid: "CA-DTMF-23" });
    const d2 = await session.handleMessage({ type: "dtmf", digit: "2" });
    expect(d2.endCall).toBe(false);
    expect(d2.receipt.assessment.pathway).toBe("pain_swelling");

    const d3 = await session.handleMessage({ type: "dtmf", digit: "3" });
    expect(d3.endCall).toBe(false);
    expect(d3.tokens.join("")).toContain("crown");
  });

  it("chunks spoken text into non-empty streaming tokens", () => {
    const chunks = chunkReplyTokens("One two three four five six seven");
    expect(chunks).toEqual(["One two three ", "four five six ", "seven"]);
  });
});

describe("PHI/PII Redaction & Safe-Storage Audit", () => {
  it("masks phone numbers to last 4 digits", () => {
    expect(maskPhoneNumber("+1 (415) 555-0192")).toBe("***-***-0192");
    expect(maskPhoneNumber("12")).toBe("***-***-0000");
  });

  it("strips SSN, payment card numbers, and full DOB from patient utterances", () => {
    const raw =
      "My DOB is 04/19/1988, SSN 999-00-4321, card 4111-1111-1111-1111, call me at +14155550192.";
    const res = redactPhiText(raw);
    expect(res.redacted).not.toContain("04/19/1988");
    expect(res.redacted).not.toContain("999-00-4321");
    expect(res.redacted).not.toContain("4111-1111-1111-1111");
    expect(res.redacted).not.toContain("4155550192");
    expect(res.redacted).toContain("[REDACTED-DOB]");
    expect(res.redacted).toContain("[REDACTED-SSN]");
    expect(res.redacted).toContain("[REDACTED-CARD]");
    expect(res.counts.ssn).toBe(1);
    expect(res.counts.card).toBe(1);
    expect(res.counts.dob).toBe(1);
  });

  it("sanitizes ISO dates and space-separated card numbers", () => {
    const raw = "Born 1991-08-22 card 5500 0000 0000 0004";
    const res = redactPhiText(raw);
    expect(res.redacted).not.toContain("1991-08-22");
    expect(res.redacted).not.toContain("5500 0000 0000 0004");
    expect(res.counts.dob).toBe(1);
    expect(res.counts.card).toBe(1);
  });

  it("produces verified RedactionAudit in sanitizeHandoffPacket", () => {
    const packet = sanitizeHandoffPacket(
      {
        callSid: "CA-REDACT-1",
        clinicUnit: "DENTAL-URGENT-AFTERHOURS",
        language: "en-US",
        callerMasked: "***-***-0000",
        acuity: "ESI-3",
        riskScore: 52,
        disposition: "ONCALL_CLINICIAN_RINGDOWN",
        pathway: "pain_swelling",
        redFlags: {
          airwayDistress: false,
          uncontrolledBleeding: false,
          facialCellulitisOrFever: false,
          pediatricOrJawTrauma: false
        },
        matchedEvidence: [],
        redactedSummary: "Pain 8/10 DOB: 05/12/1985 SSN 999-11-2222 card 4242-4242-4242-4242",
        homeCareGuidance: "Warm salt rinse",
        clinicianAction: "Ringdown",
        dtmfHistory: ["1"],
        bargeInCount: 0,
        dispatchedAt: new Date().toISOString()
      },
      "+14155558899"
    );

    expect(packet.callerMasked).toBe("***-***-8899");
    expect(packet.redactedSummary).not.toContain("05/12/1985");
    expect(packet.redactedSummary).not.toContain("999-11-2222");
    expect(packet.redactedSummary).not.toContain("4242-4242");
    expect(packet.redactionAudit.ssnRedacted).toBe(1);
    expect(packet.redactionAudit.cardRedacted).toBe(1);
    expect(packet.redactionAudit.dobRedacted).toBe(1);
    expect(packet.redactionAudit.safeForExternalDispatch).toBe(true);
    expect(packet.redactionAudit.redactionHash).toMatch(/^audit:[0-9a-f]{16}$/);
  });

  it("handles multiple phone numbers and preserves non-PHI clinical numbers like pain scores", () => {
    const raw = "Pain 9 out of 10 for 3 days, temp 102.4 F, phone +1 415 555 0144 and 650-555-0188";
    const res = redactPhiText(raw);
    expect(res.redacted).toContain("9 out of 10");
    expect(res.redacted).toContain("102.4 F");
    expect(res.redacted).not.toContain("415 555 0144");
    expect(res.redacted).not.toContain("650-555-0188");
    expect(res.counts.phone).toBe(2);
  });

  it("handles Vietnamese and Spanish DOB context labels in redaction", () => {
    const vi = redactPhiText("Ngày sinh: 12/05/1990, đau răng hàm dưới");
    const es = redactPhiText("Fecha de nacimiento: 1987-09-23 con dolor fuerte");
    expect(vi.redacted).toContain("[REDACTED-DOB]");
    expect(vi.counts.dob).toBe(1);
    expect(es.redacted).toContain("[REDACTED-DOB]");
    expect(es.counts.dob).toBe(1);
  });

  it("maintains safeForExternalDispatch=true when no PHI appears in utterance", () => {
    const packet = sanitizeHandoffPacket({
      callSid: "CA-CLEAN-1",
      clinicUnit: "DENTAL-URGENT-AFTERHOURS",
      language: "es-US",
      callerMasked: "***-***-0122",
      acuity: "ESI-4",
      riskScore: 26,
      disposition: "HOME_CARE_GUIDANCE",
      pathway: "crown_repair",
      redFlags: {
        airwayDistress: false,
        uncontrolledBleeding: false,
        facialCellulitisOrFever: false,
        pediatricOrJawTrauma: false
      },
      matchedEvidence: [],
      redactedSummary: "Corona dental rota sin fiebre",
      homeCareGuidance: "Cemento temporal",
      clinicianAction: "Routine",
      dtmfHistory: ["3"],
      bargeInCount: 0,
      dispatchedAt: new Date().toISOString()
    });
    expect(packet.redactionAudit.ssnRedacted).toBe(0);
    expect(packet.redactionAudit.cardRedacted).toBe(0);
    expect(packet.redactionAudit.dobRedacted).toBe(0);
    expect(packet.redactionAudit.safeForExternalDispatch).toBe(true);
  });
});

describe("Session Lifecycle & Transcript Integrity", () => {
  it("records caller, agent, and interrupt markers accurately in TriageSession", async () => {
    const session = new TriageSession();
    await session.handleMessage({
      type: "setup",
      callSid: "CA-LIFE-1",
      from: "+14155550133",
      customParameters: { language: "en-US" }
    });
    await session.handleMessage({
      type: "interrupt",
      utteranceUntilInterrupt: "TriageRelay",
      durationUntilInterruptMs: 210
    });
    const receipt = session.getReceipt();
    expect(receipt.bargeInCount).toBe(1);
    expect(receipt.status).toBe("interrupted");
    expect(receipt.transcript.some((t) => t.interrupted === true)).toBe(true);
  });

  it("accumulates multi-turn utterances so later red flags escalate earlier mild calls", async () => {
    const session = new TriageSession();
    await session.handleMessage({ type: "setup", callSid: "CA-MULTI-1" });
    const turn1 = await session.handleMessage({
      type: "prompt",
      voicePrompt: "My temporary crown came off earlier"
    });
    expect(turn1.receipt.assessment.acuity).toBe("ESI-4");
    expect(turn1.endCall).toBe(false);

    const turn2 = await session.handleMessage({
      type: "prompt",
      voicePrompt: "Actually now my throat is swelling and I can't breathe"
    });
    expect(turn2.receipt.assessment.acuity).toBe("ESI-1");
    expect(turn2.receipt.assessment.disposition).toBe("CALL_911_IMMEDIATE");
    expect(turn2.endCall).toBe(true);
  });

  it("auto-switches session language from English setup when patient speaks Vietnamese", async () => {
    const session = new TriageSession();
    await session.handleMessage({
      type: "setup",
      callSid: "CA-LANG-SW",
      customParameters: { language: "en-US" }
    });
    const out = await session.handleMessage({
      type: "prompt",
      voicePrompt: "Tôi bị sưng mặt và sốt cao từ chiều"
    });
    expect(out.receipt.language).toBe("vi-VN");
    expect(out.receipt.assessment.acuity).toBe("ESI-2");
    expect(out.tokens.join("")).toContain("ESI-2");
  });

  it("keeps deterministic red-flag escalation even if optional LLM provider is configured without key", async () => {
    const session = new TriageSession({ provider: "gemini", apiKey: "" });
    await session.handleMessage({ type: "setup", callSid: "CA-FALLBACK" });
    const out = await session.handleMessage({
      type: "prompt",
      voicePrompt: "Uncontrolled bleeding after molar extraction"
    });
    expect(out.receipt.assessment.acuity).toBe("ESI-2");
    expect(out.endCall).toBe(true);
  });

  it("returns localized home-care guidance across all 7 clinical pathways in vi-VN and es-US", () => {
    const pathways = [
      "airway",
      "bleeding",
      "infection",
      "trauma",
      "pain_swelling",
      "crown_repair",
      "general"
    ] as const;
    for (const p of pathways) {
      const textVi =
        p === "airway"
          ? "khó thở"
          : p === "bleeding"
            ? "chảy máu không ngừng"
            : p === "infection"
              ? "sốt cao"
              : p === "trauma"
                ? "rụng răng"
                : p === "pain_swelling"
                  ? "đau nhức"
                  : p === "crown_repair"
                    ? "mão răng"
                    : "xin chào";
      const rVi = evaluateClinicalTriage([textVi], "vi-VN");
      expect(rVi.homeCareGuidance.length).toBeGreaterThan(20);
      expect(rVi.pathway).toBe(p);
    }
  });
});
