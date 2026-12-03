export type SupportedLanguage = "en-US" | "vi-VN" | "es-US";

export type AcuityLevel = "ESI-1" | "ESI-2" | "ESI-3" | "ESI-4" | "ESI-5";

export type TriageDisposition =
  | "CALL_911_IMMEDIATE"
  | "ONCALL_CLINICIAN_RINGDOWN"
  | "PRIORITY_MORNING_CALLBACK"
  | "HOME_CARE_GUIDANCE";

export type IncomingRelayMessage =
  | {
      type: "setup";
      callSid: string;
      from?: string;
      to?: string;
      customParameters?: Record<string, string>;
    }
  | {
      type: "prompt";
      voicePrompt: string;
      lang?: string;
    }
  | {
      type: "interrupt";
      utteranceUntilInterrupt?: string;
      durationUntilInterruptMs?: number;
    }
  | {
      type: "dtmf";
      digit: string;
    };

export interface OutgoingTextMessage {
  type: "text";
  token: string;
  last: boolean;
}

export interface OutgoingEndMessage {
  type: "end";
  handoffData?: string;
}

export interface OutgoingLanguageMessage {
  type: "language";
  ttsLanguage: SupportedLanguage;
  transcriptionLanguage: SupportedLanguage;
}

export type OutgoingRelayMessage =
  | OutgoingTextMessage
  | OutgoingEndMessage
  | OutgoingLanguageMessage;

export interface RedFlagChecklist {
  airwayDistress: boolean;
  uncontrolledBleeding: boolean;
  facialCellulitisOrFever: boolean;
  pediatricOrJawTrauma: boolean;
}

export interface RedFlagEvidence {
  flag: keyof RedFlagChecklist;
  label: string;
  matchedTerms: string[];
  points: number;
}

export interface TriageAssessment {
  acuity: AcuityLevel;
  riskScore: number;
  disposition: TriageDisposition;
  pathway: "general" | "airway" | "bleeding" | "infection" | "trauma" | "pain_swelling" | "crown_repair";
  redFlags: RedFlagChecklist;
  evidence: RedFlagEvidence[];
  homeCareGuidance: string;
  clinicianAction: string;
  requiresImmediateHandoff: boolean;
}

export interface RedactionAudit {
  ssnRedacted: number;
  cardRedacted: number;
  dobRedacted: number;
  phoneMasked: number;
  safeForExternalDispatch: boolean;
  redactionHash: string;
  auditedAt: string;
}

export interface HandoffPayload {
  callSid: string;
  clinicUnit: string;
  language: SupportedLanguage;
  callerMasked: string;
  acuity: AcuityLevel;
  riskScore: number;
  disposition: TriageDisposition;
  pathway: TriageAssessment["pathway"];
  redFlags: RedFlagChecklist;
  matchedEvidence: string[];
  redactedSummary: string;
  homeCareGuidance: string;
  clinicianAction: string;
  dtmfHistory: string[];
  bargeInCount: number;
  redactionAudit: RedactionAudit;
  dispatchedAt: string;
}

export interface TranscriptEntry {
  id: string;
  role: "caller" | "agent" | "system";
  text: string;
  language: SupportedLanguage;
  timestamp: string;
  interrupted?: boolean;
}

export interface WireFrameEvent {
  id: string;
  callSid: string;
  direction: "IN" | "OUT" | "SYS";
  eventType: string;
  summary: string;
  payload: unknown;
  timestamp: string;
}

export interface TriageCaseReceipt {
  callSid: string;
  language: SupportedLanguage;
  callerMasked: string;
  status: "active" | "interrupted" | "escalated" | "completed";
  assessment: TriageAssessment;
  dtmfHistory: string[];
  bargeInCount: number;
  transcript: TranscriptEntry[];
  handoff: HandoffPayload | null;
  updatedAt: string;
}
