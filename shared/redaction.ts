import type { HandoffPayload, RedactionAudit } from "./protocol.js";

function computeFingerprint(input: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < input.length; i++) {
    const c = input.charCodeAt(i);
    h1 ^= c;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= c + i;
    h2 = Math.imul(h2, 0x85ebca6b);
  }
  const partA = (h1 >>> 0).toString(16).padStart(8, "0");
  const partB = (h2 >>> 0).toString(16).padStart(8, "0");
  return `${partA}${partB}`;
}

const SSN_REGEX = /\b\d{3}[-\s]\d{2}[-\s]\d{4}\b|\b(?:ssn|social security)\s*[:#-]?\s*\d{9}\b/gi;
const CARD_REGEX = /\b(?:\d[ -]*?){13,19}\b/g;
const DOB_CONTEXT_REGEX =
  /\b(?:dob|date of birth|born|birth\s*date|ngày sinh|sinh ngày|fecha de nacimiento|nacido)\s*[:#-]?\s*(?:\d{1,2}[\/\-]\d{1,2}[\/\-](?:19|20)\d{2}|(?:19|20)\d{2}[\/\-]\d{1,2}[\/\-]\d{1,2})/gi;
const STANDALONE_DOB_REGEX =
  /\b(?:0?[1-9]|1[0-2])[\/\-](?:0?[1-9]|[12]\d|3[01])[\/\-](?:19\d{2}|20[0-2]\d)\b|\b(?:19\d{2}|20[0-2]\d)-(?:0?[1-9]|1[0-2])-(?:0?[1-9]|[12]\d|3[01])\b/g;
const PHONE_REGEX = /\+?\d[\d\s\-().]{7,}\d/g;

export interface RedactTextResult {
  redacted: string;
  counts: {
    ssn: number;
    card: number;
    dob: number;
    phone: number;
  };
}

export function maskPhoneNumber(rawPhone?: string): string {
  if (!rawPhone) return "***-***-0000";
  const digits = rawPhone.replace(/\D/g, "");
  if (digits.length < 4) return "***-***-0000";
  const last4 = digits.slice(-4);
  return `***-***-${last4}`;
}

export function redactPhiText(input: string): RedactTextResult {
  let ssn = 0;
  let card = 0;
  let dob = 0;
  let phone = 0;

  let text = input.replace(SSN_REGEX, () => {
    ssn += 1;
    return "[REDACTED-SSN]";
  });

  text = text.replace(CARD_REGEX, (match) => {
    const digitsOnly = match.replace(/\D/g, "");
    if (digitsOnly.length >= 13 && digitsOnly.length <= 19) {
      card += 1;
      return "[REDACTED-CARD]";
    }
    return match;
  });

  text = text.replace(DOB_CONTEXT_REGEX, () => {
    dob += 1;
    return "[REDACTED-DOB]";
  });

  text = text.replace(STANDALONE_DOB_REGEX, () => {
    dob += 1;
    return "[REDACTED-DOB]";
  });

  text = text.replace(PHONE_REGEX, (match) => {
    const digits = match.replace(/\D/g, "");
    if (digits.length >= 10 && digits.length <= 12) {
      phone += 1;
      return maskPhoneNumber(match);
    }
    return match;
  });

  return {
    redacted: text,
    counts: { ssn, card, dob, phone }
  };
}

export function buildRedactionAudit(
  counts: { ssn: number; card: number; dob: number; phone: number },
  serializedPayload: string
): RedactionAudit {
  const stillHasSsn = /\b\d{3}-\d{2}-\d{4}\b/.test(serializedPayload);
  const stillHasCard = /\b(?:\d[ -]*?){15,19}\b/.test(serializedPayload);
  const hash = computeFingerprint(serializedPayload);

  return {
    ssnRedacted: counts.ssn,
    cardRedacted: counts.card,
    dobRedacted: counts.dob,
    phoneMasked: counts.phone,
    safeForExternalDispatch: !stillHasSsn && !stillHasCard,
    redactionHash: `audit:${hash}`,
    auditedAt: new Date().toISOString()
  };
}

export function sanitizeHandoffPacket(
  packet: Omit<HandoffPayload, "redactionAudit">,
  rawCallerPhone?: string
): HandoffPayload {
  const summaryRes = redactPhiText(packet.redactedSummary);
  const careRes = redactPhiText(packet.homeCareGuidance);
  const actionRes = redactPhiText(packet.clinicianAction);

  const callerMasked = maskPhoneNumber(rawCallerPhone || packet.callerMasked);
  const counts = {
    ssn: summaryRes.counts.ssn + careRes.counts.ssn + actionRes.counts.ssn,
    card: summaryRes.counts.card + careRes.counts.card + actionRes.counts.card,
    dob: summaryRes.counts.dob + careRes.counts.dob + actionRes.counts.dob,
    phone: summaryRes.counts.phone + careRes.counts.phone + actionRes.counts.phone + (rawCallerPhone ? 1 : 0)
  };

  const basePacket: Omit<HandoffPayload, "redactionAudit"> = {
    ...packet,
    callerMasked,
    redactedSummary: summaryRes.redacted,
    homeCareGuidance: careRes.redacted,
    clinicianAction: actionRes.redacted
  };

  const serialized = JSON.stringify(basePacket);
  const redactionAudit = buildRedactionAudit(counts, serialized);

  return {
    ...basePacket,
    redactionAudit
  };
}
