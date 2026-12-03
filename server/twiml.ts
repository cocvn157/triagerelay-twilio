import { createHmac, timingSafeEqual } from "node:crypto";
import type { HandoffPayload, SupportedLanguage } from "../shared/protocol.js";
import { normalizeLanguage } from "../shared/triageEngine.js";

export function escapeXml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

export interface TwimlRelayOptions {
  wsUrl: string;
  handoffActionUrl: string;
  language?: string;
  clinicUnit?: string;
  welcomeGreeting?: string;
}

const DEFAULT_GREETINGS: Record<SupportedLanguage, string> = {
  "en-US":
    "TriageRelay after-hours dental and urgent-care desk. Describe your symptoms, or press 1 for nurse callback, 2 for pain triage, 3 for crown trauma, or 9 for emergencies.",
  "vi-VN":
    "Phòng khám Nha khoa và Cấp cứu Ngoài giờ TriageRelay xin nghe. Hãy mô tả triệu chứng, hoặc bấm phím 1 gặp điều dưỡng trực, phím 2 đau sưng, phím 3 gãy răng, phím 9 cấp cứu.",
  "es-US":
    "Clínica Dental y Urgencias TriageRelay fuera de horario. Describa sus síntomas, o presione 1 para enfermería, 2 para dolor, 3 para trauma dental o 9 para emergencias."
};

export function buildConversationRelayTwiml(opts: TwimlRelayOptions): string {
  const lang = normalizeLanguage(opts.language);
  const clinicUnit = opts.clinicUnit || "DENTAL-URGENT-AFTERHOURS";
  const greeting = opts.welcomeGreeting || DEFAULT_GREETINGS[lang];

  return `<?xml version="1.0" encoding="UTF-8"?>
<Response>
  <Connect action="${escapeXml(opts.handoffActionUrl)}">
    <ConversationRelay url="${escapeXml(opts.wsUrl)}" welcomeGreeting="${escapeXml(greeting)}" ttsProvider="Google" transcriptionProvider="Deepgram" language="${escapeXml(lang)}" interruptible="true" dtmfDetection="true">
      <Language code="en-US" ttsProvider="Google" transcriptionProvider="Deepgram" />
      <Language code="vi-VN" ttsProvider="Google" transcriptionProvider="Deepgram" />
      <Language code="es-US" ttsProvider="Google" transcriptionProvider="Deepgram" />
      <Parameter name="language" value="${escapeXml(lang)}" />
      <Parameter name="clinicUnit" value="${escapeXml(clinicUnit)}" />
    </ConversationRelay>
  </Connect>
</Response>`;
}

export function buildHandoffTwiml(
  handoff: HandoffPayload | null,
  onCallNumber: string
): string {
  const dialNumber = escapeXml(onCallNumber);
  if (!handoff) {
    return `<?xml version="1.0" encoding="UTF-8"?>
<Response>
  <Say voice="alice">Transferring you to the on-call triage nurse.</Say>
  <Dial>${dialNumber}</Dial>
</Response>`;
  }

  if (handoff.disposition === "CALL_911_IMMEDIATE") {
    return `<?xml version="1.0" encoding="UTF-8"?>
<Response>
  <Say voice="alice">Emergency airway or critical distress detected. Please hang up now and dial 911 or go to the nearest emergency department immediately.</Say>
  <Hangup />
</Response>`;
  }

  const acuity = escapeXml(handoff.acuity);
  const pathway = escapeXml(handoff.pathway.replace("_", " "));
  return `<?xml version="1.0" encoding="UTF-8"?>
<Response>
  <Say voice="alice">Connecting ${acuity} ${pathway} triage packet to the on-call clinician.</Say>
  <Dial>${dialNumber}</Dial>
</Response>`;
}

export function computeTwilioSignature(
  authToken: string,
  fullUrl: string,
  params: Record<string, string>
): string {
  const sortedKeys = Object.keys(params).sort();
  let data = fullUrl;
  for (const key of sortedKeys) {
    data += key + params[key];
  }
  return createHmac("sha1", authToken).update(data, "utf-8").digest("base64");
}

export function verifyTwilioSignature(
  authToken: string,
  fullUrl: string,
  params: Record<string, string>,
  headerSignature: string | undefined
): boolean {
  if (!authToken || !headerSignature) return false;
  const expected = computeTwilioSignature(authToken, fullUrl, params);
  const a = Buffer.from(expected, "utf-8");
  const b = Buffer.from(headerSignature.trim(), "utf-8");
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}
