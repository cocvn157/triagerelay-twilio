import { sanitizeHandoffPacket, maskPhoneNumber } from "./redaction.js";
import type {
  AcuityLevel,
  HandoffPayload,
  IncomingRelayMessage,
  RedFlagChecklist,
  RedFlagEvidence,
  SupportedLanguage,
  TranscriptEntry,
  TriageAssessment,
  TriageCaseReceipt,
  TriageDisposition,
  WireFrameEvent
} from "./protocol.js";

export interface LlmConfig {
  provider: "deterministic" | "gemini" | "openai";
  apiKey?: string;
  model?: string;
}

interface RedFlagRule {
  flag: keyof RedFlagChecklist;
  label: string;
  points: number;
  patterns: RegExp[];
}

const RED_FLAG_RULES: RedFlagRule[] = [
  {
    flag: "airwayDistress",
    label: "Airway or breathing compromise",
    points: 95,
    patterns: [
      /\bcan'?t breathe\b/i,
      /\bshort(ness)? of breath\b/i,
      /\bdifficulty (breathing|swallowing)\b/i,
      /\bthroat (is )?swelling\b/i,
      /\bairway\b/i,
      /\bstridor\b/i,
      /\bchoking\b/i,
      /khó thở/i,
      /nghẹt thở/i,
      /sưng (cổ )?họng/i,
      /khó nuốt/i,
      /no puedo respirar/i,
      /dificultad para (respirar|tragar)/i,
      /garganta (inflamada|hinchada)/i
    ]
  },
  {
    flag: "uncontrolledBleeding",
    label: "Uncontrolled oral or facial bleeding",
    points: 80,
    patterns: [
      /\b(won'?t|will not|doesn'?t) stop bleeding\b/i,
      /\buncontrolled bleeding\b/i,
      /\bheavy bleeding\b/i,
      /\bgushing blood\b/i,
      /\bsoaked gauze\b/i,
      /chảy máu không ngừng/i,
      /chảy máu nhiều/i,
      /máu chảy liên tục/i,
      /no para de sangrar/i,
      /sangrado (abundante|incontrolable|intenso)/i
    ]
  },
  {
    flag: "facialCellulitisOrFever",
    label: "Facial cellulitis, orbital swelling, or high fever",
    points: 72,
    patterns: [
      /\bfacial swelling\b/i,
      /\beye (is )?swelling\b/i,
      /\bswelling (near|around) (my )?eye\b/i,
      /\bcellulitis\b/i,
      /\bhigh fever\b/i,
      /\bfever\b/i,
      /\bchills\b/i,
      /\bpus\b/i,
      /sưng mặt/i,
      /sưng mắt/i,
      /sốt cao/i,
      /ớn lạnh/i,
      /cara hinchada/i,
      /cerca del ojo/i,
      /fiebre alta/i,
      /escalofr[ií]os/i
    ]
  },
  {
    flag: "pediatricOrJawTrauma",
    label: "Pediatric dental avulsion or jaw trauma",
    points: 75,
    patterns: [
      /\bknocked[- ]?out tooth\b/i,
      /\bavulsed\b/i,
      /\bbroken jaw\b/i,
      /\bjaw fracture\b/i,
      /\bchild fell\b/i,
      /\bpediatric\b/i,
      /\bpermanent tooth\b/i,
      /rụng răng/i,
      /gãy răng/i,
      /vỡ hàm/i,
      /con tôi\b/i,
      /trẻ em/i,
      /diente (arrancado|avulsionado|roto)/i,
      /mand[ií]bula rota/i,
      /mi hijo\b/i
    ]
  }
];

const SEVERE_PAIN_PATTERNS = [
  /\bthrobbing\b/i,
  /\babscess\b/i,
  /\bsevere pain\b/i,
  /\b8 out of 10\b/i,
  /\b9 out of 10\b/i,
  /\b10 out of 10\b/i,
  /\bswelling\b/i,
  /đau nhức/i,
  /áp xe/i,
  /sưng nướu/i,
  /dolor (severo|intenso|fuerte)/i,
  /absceso/i
];

const CROWN_PATTERNS = [
  /\bcrown\b/i,
  /\bfilling\b/i,
  /\bchipped tooth\b/i,
  /\bsensitivity\b/i,
  /mão răng/i,
  /miếng trám/i,
  /ê buốt/i,
  /corona/i,
  /empaste/i
];

export function normalizeLanguage(raw?: string): SupportedLanguage {
  if (!raw) return "en-US";
  const lower = raw.toLowerCase();
  if (lower.startsWith("vi")) return "vi-VN";
  if (lower.startsWith("es")) return "es-US";
  return "en-US";
}

export function detectLanguageFromUtterance(text: string, fallback: SupportedLanguage): SupportedLanguage {
  if (/[ăâđêôơưàáảãạằắẳẵặầấẩẫậèéẻẽẹềếểễệìíỉĩịòóỏõọồốổỗộờớởỡợùúủũụừứửữựỳýỷỹỵ]/i.test(text)) {
    return "vi-VN";
  }
  if (/[áéíóúñü¿¡]|\b(tengo|dolor|fiebre|sangrado|diente|cara hinchada)\b/i.test(text)) {
    return "es-US";
  }
  return fallback;
}

function stripNegatedClauses(text: string): string {
  return text
    .replace(
      /\b(?:no|not|without|denies|never had|negative for)\s+(?:[a-z]+\s+){0,3}(?:fever|bleeding|chills|pus|swelling|shortness of breath|difficulty breathing|difficulty swallowing|sore throat)(?:\s+(?:or|and)\s+(?:fever|bleeding|chills|pus|swelling))*/gi,
      " "
    )
    .replace(/(?:không|chưa)\s+(?:bị\s+)?(?:sốt|chảy máu|sưng|khó thở)/gi, " ")
    .replace(/\bsin\s+(?:fiebre|sangrado|hinchaz[oó]n|dificultad para respirar)/gi, " ");
}

export function evaluateClinicalTriage(
  utterances: string[],
  language: SupportedLanguage,
  dtmfHistory: string[] = []
): TriageAssessment {
  const combined = utterances.join(" ").trim();
  const positiveText = stripNegatedClauses(combined);
  const redFlags: RedFlagChecklist = {
    airwayDistress: false,
    uncontrolledBleeding: false,
    facialCellulitisOrFever: false,
    pediatricOrJawTrauma: false
  };
  const evidence: RedFlagEvidence[] = [];
  let score = 0;

  for (const rule of RED_FLAG_RULES) {
    const matchedTerms: string[] = [];
    for (const rx of rule.patterns) {
      const m = positiveText.match(rx);
      if (m && !matchedTerms.includes(m[0])) {
        matchedTerms.push(m[0]);
      }
    }
    if (matchedTerms.length > 0) {
      redFlags[rule.flag] = true;
      score = Math.max(score, rule.points);
      evidence.push({
        flag: rule.flag,
        label: rule.label,
        matchedTerms,
        points: rule.points
      });
    }
  }

  // Compound boost when multiple non-airway red flags co-occur (capped at 88 so ESI-1 stays airway/911-specific)
  if (evidence.length >= 2) {
    const cap = redFlags.airwayDistress ? 100 : 88;
    score = Math.min(cap, score + (evidence.length - 1) * 10);
  }

  let hasSeverePain = SEVERE_PAIN_PATTERNS.some((rx) => rx.test(positiveText));
  const hasCrownIssue = CROWN_PATTERNS.some((rx) => rx.test(positiveText));

  if (score === 0 && hasSeverePain) {
    score = 52;
  } else if (score === 0 && hasCrownIssue) {
    score = 26;
  } else if (score === 0 && combined.length > 0) {
    score = 15;
  }

  // DTMF overrides / boosts
  if (dtmfHistory.includes("9")) {
    score = Math.max(score, 96);
    redFlags.airwayDistress = true;
  } else if (dtmfHistory.includes("1")) {
    score = Math.max(score, 68);
  } else if (dtmfHistory.includes("2")) {
    hasSeverePain = true;
    score = Math.max(score, 52);
  } else if (dtmfHistory.includes("3")) {
    score = Math.max(score, 32);
  }

  let acuity: AcuityLevel = "ESI-5";
  let disposition: TriageDisposition = "HOME_CARE_GUIDANCE";

  if (score >= 95 || redFlags.airwayDistress) {
    acuity = "ESI-1";
    disposition = "CALL_911_IMMEDIATE";
  } else if (
    score >= 70 ||
    redFlags.uncontrolledBleeding ||
    redFlags.facialCellulitisOrFever ||
    redFlags.pediatricOrJawTrauma
  ) {
    acuity = "ESI-2";
    disposition = "ONCALL_CLINICIAN_RINGDOWN";
  } else if (score >= 45 || dtmfHistory.includes("1")) {
    acuity = "ESI-3";
    disposition = dtmfHistory.includes("1")
      ? "ONCALL_CLINICIAN_RINGDOWN"
      : "PRIORITY_MORNING_CALLBACK";
  } else if (score >= 24) {
    acuity = "ESI-4";
    disposition = "HOME_CARE_GUIDANCE";
  }

  const lastDtmf = dtmfHistory[dtmfHistory.length - 1];
  let pathway: TriageAssessment["pathway"] = "general";
  if (redFlags.airwayDistress) pathway = "airway";
  else if (redFlags.uncontrolledBleeding) pathway = "bleeding";
  else if (redFlags.facialCellulitisOrFever) pathway = "infection";
  else if (redFlags.pediatricOrJawTrauma) pathway = "trauma";
  else if (lastDtmf === "3") pathway = "crown_repair";
  else if (lastDtmf === "2") pathway = "pain_swelling";
  else if (hasSeverePain) pathway = "pain_swelling";
  else if (hasCrownIssue) pathway = "crown_repair";

  return {
    acuity,
    riskScore: score,
    disposition,
    pathway,
    redFlags,
    evidence,
    homeCareGuidance: buildHomeCareGuidance(pathway, language),
    clinicianAction: buildClinicianAction(disposition, acuity, pathway),
    requiresImmediateHandoff:
      disposition === "CALL_911_IMMEDIATE" || disposition === "ONCALL_CLINICIAN_RINGDOWN"
  };
}

function buildClinicianAction(
  disposition: TriageDisposition,
  acuity: AcuityLevel,
  pathway: TriageAssessment["pathway"]
): string {
  switch (disposition) {
    case "CALL_911_IMMEDIATE":
      return `${acuity} EMERGENCY: Direct caller to hang up and call 911 / go to nearest ED immediately (${pathway}).`;
    case "ONCALL_CLINICIAN_RINGDOWN":
      return `${acuity} URGENT RINGDOWN: Page on-call dentist/RN immediately with PHI-redacted chart.`;
    case "PRIORITY_MORNING_CALLBACK":
      return `${acuity} PRIORITY: Queue for 07:30 AM clinic opening triage callback and antibiotic/analgesic review.`;
    default:
      return `${acuity} ROUTINE: Provide home-care protocol and schedule next available clinic visit.`;
  }
}

function buildHomeCareGuidance(
  pathway: TriageAssessment["pathway"],
  lang: SupportedLanguage
): string {
  if (lang === "vi-VN") {
    switch (pathway) {
      case "airway":
        return "Ngừng cuộc gọi và gọi cấp cứu 115 hoặc 911 ngay lập tức. Không tự uống thuốc hoặc nằm ngửa nếu khó thở.";
      case "bleeding":
        return "Cắn chặt gạc sạch thấm ẩm lên vùng chảy máu trong 20 phút liên tục, giữ đầu cao và không súc miệng mạnh.";
      case "infection":
        return "Chườm mát bên ngoài má 15 phút, giữ đầu cao khi nghỉ và không tự ý chọc nặn ổ sưng. Bác sĩ trực sẽ gọi lại ngay.";
      case "trauma":
        return "Cầm răng ở phần thân răng, không chà rửa chân răng. Ngâm răng trong sữa tươi lạnh hoặc nước muối sinh lý và gặp nha sĩ trong 30 phút.";
      case "pain_swelling":
        return "Súc miệng nhẹ bằng nước muối ấm, chườm lạnh ngoài má và tránh nhai bên đau. Không đặt aspirin trực tiếp lên nướu.";
      case "crown_repair":
        return "Giữ sạch mão răng bị rơi, có thể dùng xi măng nha khoa tạm từ hiệu thuốc để gắn tạm và tránh nhai thức ăn cứng.";
      default:
        return "Theo dõi triệu chứng và bấm phím 1 nếu đau tăng, sốt cao hoặc sưng lan rộng.";
    }
  }

  if (lang === "es-US") {
    switch (pathway) {
      case "airway":
        return "Cuelgue y llame al 911 de inmediato o vaya a la sala de emergencias más cercana. Manténgase sentado e inclinado hacia adelante.";
      case "bleeding":
        return "Muerda firmemente una gasa limpia y húmeda durante 20 minutos sin enjuagarse ni escupir con fuerza.";
      case "infection":
        return "Aplique compresa fría externa por 15 minutos, mantenga la cabeza elevada y no presione la inflamación. El clínico de guardia le llamará ahora.";
      case "trauma":
        return "Sostenga el diente por la corona sin tocar la raíz, colóquelo en leche fría o solución salina y acuda de urgencia dentro de 30 minutos.";
      case "pain_swelling":
        return "Enjuague suavemente con agua tibia con sal, aplique frío externo y evite masticar de ese lado. No coloque aspirina sobre la encía.";
      case "crown_repair":
        return "Guarde la corona limpia; puede usar cemento dental temporal de farmacia y evitar alimentos duros hasta su cita.";
      default:
        return "Vigile cualquier fiebre o hinchazón y presione 1 si necesita llamada inmediata de enfermería.";
    }
  }

  switch (pathway) {
    case "airway":
      return "Hang up and dial 911 or proceed to the nearest emergency department immediately. Stay upright and do not take oral medications if swallowing is impaired.";
    case "bleeding":
      return "Bite down with firm continuous pressure on damp sterile gauze for 20 minutes without rinsing or spitting. Connecting you to the on-call clinician.";
    case "infection":
      return "Apply an external cold compress for 15 minutes, keep your head elevated, and do not squeeze the swelling. Escalating to the on-call dentist now.";
    case "trauma":
      return "Hold any knocked-out tooth by the crown only—never scrub the root. Store it in cold milk or saline and prepare for urgent re-implantation within 30 minutes.";
    case "pain_swelling":
      return "Rinse gently with warm salt water, apply an external cold pack, and avoid chewing on the affected side. Never place aspirin directly on gum tissue.";
    case "crown_repair":
      return "Keep the detached crown clean and dry; temporary OTC dental cement may protect the tooth overnight. Avoid sticky or hard foods until morning.";
    default:
      return "Monitor your symptoms and press 1 at any time for immediate on-call nurse escalation.";
  }
}

export function buildSpokenReply(
  assessment: TriageAssessment,
  language: SupportedLanguage,
  context: "prompt" | "dtmf" | "setup",
  dtmfDigit?: string
): string {
  if (context === "setup") {
    if (language === "vi-VN") {
      return "Phòng khám Nha khoa và Cấp cứu Ngoài giờ TriageRelay xin nghe. Hãy mô tả triệu chứng của bạn, hoặc bấm phím 1 để kết nối điều dưỡng trực, phím 9 nếu khó thở cấp cứu.";
    }
    if (language === "es-US") {
      return "Clínica Dental y Urgencias TriageRelay fuera de horario. Describa sus síntomas ahora, o presione 1 para enfermería de guardia o 9 si tiene emergencia respiratoria.";
    }
    return "TriageRelay after-hours dental and urgent-care desk. Describe your symptoms clearly, or press 1 for immediate nurse callback, 2 for pain triage, 3 for crown trauma, or 9 for emergencies.";
  }

  if (context === "dtmf" && dtmfDigit) {
    if (dtmfDigit === "9" || assessment.disposition === "CALL_911_IMMEDIATE") {
      return assessment.homeCareGuidance;
    }
    if (dtmfDigit === "1") {
      if (language === "vi-VN") {
        return "Đã kích hoạt chuyển tuyến điều dưỡng trực khẩn cấp. Hồ sơ đã được ẩn danh thông tin cá nhân và gửi đến bác sĩ trực ngay bây giờ.";
      }
      if (language === "es-US") {
        return "Escalación inmediata activada. Su resumen clínico redactado sin datos sensibles se está enviando al enfermero de guardia ahora.";
      }
      return "Immediate nurse callback activated. Your PHI-redacted triage summary is being dispatched to the on-call clinician now.";
    }
    if (dtmfDigit === "2") {
      if (language === "vi-VN") {
        return "Phân loại đau và sưng: hãy cho biết mức độ đau từ 1 đến 10 và bạn có bị sốt hoặc sưng mặt không.";
      }
      if (language === "es-US") {
        return "Triaje de dolor e inflamación: indique su nivel de dolor del 1 al 10 y si presenta fiebre o hinchazón facial.";
      }
      return "Pain and swelling triage selected. Please tell me your pain score from 1 to 10 and whether you have fever or facial swelling.";
    }
    if (dtmfDigit === "3") {
      return buildHomeCareGuidance("crown_repair", language);
    }
  }

  if (assessment.disposition === "CALL_911_IMMEDIATE") {
    return assessment.homeCareGuidance;
  }

  if (assessment.disposition === "ONCALL_CLINICIAN_RINGDOWN") {
    if (language === "vi-VN") {
      return `Mức độ ưu tiên ${assessment.acuity}. ${assessment.homeCareGuidance} Đang kết nối bác sĩ trực ngay.`;
    }
    if (language === "es-US") {
      return `Prioridad clínica ${assessment.acuity}. ${assessment.homeCareGuidance} Transfiriendo al clínico de guardia ahora.`;
    }
    return `Clinical priority ${assessment.acuity} detected. ${assessment.homeCareGuidance} I am dispatching the on-call clinician with your redacted summary now.`;
  }

  if (language === "vi-VN") {
    return `Đánh giá mức ${assessment.acuity}. ${assessment.homeCareGuidance} Bạn có thể bấm phím 1 để gặp điều dưỡng trực nếu cần.`;
  }
  if (language === "es-US") {
    return `Evaluación nivel ${assessment.acuity}. ${assessment.homeCareGuidance} Presione 1 si necesita hablar con enfermería.`;
  }
  return `Assessed at ${assessment.acuity}. ${assessment.homeCareGuidance} Press 1 anytime if symptoms worsen or you want an immediate clinician callback.`;
}

export function chunkReplyTokens(text: string): string[] {
  const words = text.trim().split(/\s+/).filter(Boolean);
  const chunks: string[] = [];
  for (let i = 0; i < words.length; i += 3) {
    const slice = words.slice(i, i + 3).join(" ");
    chunks.push(i + 3 < words.length ? `${slice} ` : slice);
  }
  return chunks.length > 0 ? chunks : [text];
}

export class TriageSession {
  private callSid = `CA-${Math.random().toString(16).slice(2, 10)}`;
  private clinicUnit = "DENTAL-URGENT-AFTERHOURS";
  private language: SupportedLanguage = "en-US";
  private rawCallerPhone = "";
  private callerMasked = "***-***-0000";
  private utterances: string[] = [];
  private dtmfHistory: string[] = [];
  private bargeInCount = 0;
  private transcript: TranscriptEntry[] = [];
  private assessment: TriageAssessment;
  private handoff: HandoffPayload | null = null;
  private status: TriageCaseReceipt["status"] = "active";

  constructor(private readonly llmConfig: LlmConfig = { provider: "deterministic" }) {
    this.assessment = evaluateClinicalTriage([], this.language, []);
  }

  private nextId(prefix: string): string {
    return `${prefix}-${Date.now()}-${Math.random().toString(16).slice(2, 7)}`;
  }

  public getReceipt(): TriageCaseReceipt {
    return {
      callSid: this.callSid,
      language: this.language,
      callerMasked: this.callerMasked,
      status: this.status,
      assessment: this.assessment,
      dtmfHistory: [...this.dtmfHistory],
      bargeInCount: this.bargeInCount,
      transcript: [...this.transcript],
      handoff: this.handoff,
      updatedAt: new Date().toISOString()
    };
  }

  public buildHandoffPacket(): HandoffPayload {
    const combinedSummary =
      this.utterances.length > 0
        ? this.utterances.join(" | ")
        : `DTMF triage pathway (${this.dtmfHistory.join(", ") || "none"})`;

    const matchedEvidence = this.assessment.evidence.flatMap((e) => e.matchedTerms);
    const packet = sanitizeHandoffPacket(
      {
        callSid: this.callSid,
        clinicUnit: this.clinicUnit,
        language: this.language,
        callerMasked: this.callerMasked,
        acuity: this.assessment.acuity,
        riskScore: this.assessment.riskScore,
        disposition: this.assessment.disposition,
        pathway: this.assessment.pathway,
        redFlags: this.assessment.redFlags,
        matchedEvidence,
        redactedSummary: combinedSummary,
        homeCareGuidance: this.assessment.homeCareGuidance,
        clinicianAction: this.assessment.clinicianAction,
        dtmfHistory: [...this.dtmfHistory],
        bargeInCount: this.bargeInCount,
        dispatchedAt: new Date().toISOString()
      },
      this.rawCallerPhone
    );

    this.handoff = packet;
    return packet;
  }

  public async handleMessage(msg: IncomingRelayMessage): Promise<{
    tokens: string[];
    endCall: boolean;
    handoff: HandoffPayload | null;
    events: WireFrameEvent[];
    receipt: TriageCaseReceipt;
  }> {
    const events: WireFrameEvent[] = [];
    const now = new Date().toISOString();

    if (msg.type === "setup") {
      this.callSid = msg.callSid || this.callSid;
      this.rawCallerPhone = msg.from || "";
      this.callerMasked = maskPhoneNumber(this.rawCallerPhone);
      if (msg.customParameters?.language) {
        this.language = normalizeLanguage(msg.customParameters.language);
      }
      if (msg.customParameters?.clinicUnit) {
        this.clinicUnit = msg.customParameters.clinicUnit;
      }
      this.status = "active";

      events.push({
        id: this.nextId("evt"),
        callSid: this.callSid,
        direction: "IN",
        eventType: "setup",
        summary: `Session initialized (${this.language}) from ${this.callerMasked}`,
        payload: { ...msg, from: this.callerMasked },
        timestamp: now
      });

      const greeting = buildSpokenReply(this.assessment, this.language, "setup");
      this.transcript.push({
        id: this.nextId("tr"),
        role: "agent",
        text: greeting,
        language: this.language,
        timestamp: now
      });

      return {
        tokens: chunkReplyTokens(greeting),
        endCall: false,
        handoff: null,
        events,
        receipt: this.getReceipt()
      };
    }

    if (msg.type === "interrupt") {
      this.bargeInCount += 1;
      this.status = "interrupted";
      const lastAgent = [...this.transcript].reverse().find((t) => t.role === "agent");
      if (lastAgent) {
        lastAgent.interrupted = true;
      }

      events.push({
        id: this.nextId("evt"),
        callSid: this.callSid,
        direction: "IN",
        eventType: "interrupt",
        summary: `Caller barge-in at ${msg.durationUntilInterruptMs ?? 0}ms — TTS stream aborted`,
        payload: msg,
        timestamp: now
      });

      this.transcript.push({
        id: this.nextId("tr"),
        role: "system",
        text: `Barge-in interrupt (${msg.durationUntilInterruptMs ?? 0}ms) — active TTS cancelled`,
        language: this.language,
        timestamp: now
      });

      return {
        tokens: [],
        endCall: false,
        handoff: null,
        events,
        receipt: this.getReceipt()
      };
    }

    if (msg.type === "dtmf") {
      const digit = msg.digit.trim();
      this.dtmfHistory.push(digit);
      this.assessment = evaluateClinicalTriage(this.utterances, this.language, this.dtmfHistory);

      events.push({
        id: this.nextId("evt"),
        callSid: this.callSid,
        direction: "IN",
        eventType: "dtmf",
        summary: `DTMF key '${digit}' -> ${this.assessment.acuity} (${this.assessment.disposition})`,
        payload: msg,
        timestamp: now
      });

      this.transcript.push({
        id: this.nextId("tr"),
        role: "system",
        text: `DTMF '${digit}' selected (${this.assessment.acuity} / ${this.assessment.disposition})`,
        language: this.language,
        timestamp: now
      });

      const reply = buildSpokenReply(this.assessment, this.language, "dtmf", digit);
      this.transcript.push({
        id: this.nextId("tr"),
        role: "agent",
        text: reply,
        language: this.language,
        timestamp: now
      });

      const shouldEnd =
        digit === "1" ||
        digit === "9" ||
        this.assessment.disposition === "CALL_911_IMMEDIATE" ||
        this.assessment.disposition === "ONCALL_CLINICIAN_RINGDOWN";

      if (shouldEnd) {
        this.status = "escalated";
        this.buildHandoffPacket();
      } else {
        this.status = "active";
      }

      events.push({
        id: this.nextId("evt"),
        callSid: this.callSid,
        direction: "OUT",
        eventType: shouldEnd ? "end" : "text",
        summary: shouldEnd
          ? `Escalating ${this.assessment.acuity} handoff (${this.handoff?.redactionAudit.redactionHash ?? "redacted"})`
          : `Streaming ${this.language} triage guidance`,
        payload: { acuity: this.assessment.acuity, disposition: this.assessment.disposition },
        timestamp: now
      });

      return {
        tokens: chunkReplyTokens(reply),
        endCall: shouldEnd,
        handoff: this.handoff,
        events,
        receipt: this.getReceipt()
      };
    }

    // msg.type === "prompt"
    if (msg.lang) {
      this.language = normalizeLanguage(msg.lang);
    } else {
      this.language = detectLanguageFromUtterance(msg.voicePrompt, this.language);
    }

    this.utterances.push(msg.voicePrompt);
    this.assessment = evaluateClinicalTriage(this.utterances, this.language, this.dtmfHistory);

    events.push({
      id: this.nextId("evt"),
      callSid: this.callSid,
      direction: "IN",
      eventType: "prompt",
      summary: `Patient utterance (${this.language}) -> ${this.assessment.acuity} [score ${this.assessment.riskScore}]`,
      payload: { lang: this.language, acuity: this.assessment.acuity, riskScore: this.assessment.riskScore },
      timestamp: now
    });

    this.transcript.push({
      id: this.nextId("tr"),
      role: "caller",
      text: msg.voicePrompt,
      language: this.language,
      timestamp: now
    });

    const reply = await this.generateReply(msg.voicePrompt);
    this.transcript.push({
      id: this.nextId("tr"),
      role: "agent",
      text: reply,
      language: this.language,
      timestamp: now
    });

    const shouldEnd = this.assessment.requiresImmediateHandoff;
    if (shouldEnd) {
      this.status = "escalated";
      this.buildHandoffPacket();
    } else {
      this.status = "active";
    }

    events.push({
      id: this.nextId("evt"),
      callSid: this.callSid,
      direction: "OUT",
      eventType: shouldEnd ? "end" : "text",
      summary: shouldEnd
        ? `Immediate ${this.assessment.acuity} escalation (${this.assessment.disposition})`
        : `Triage reply (${this.assessment.acuity}, ${this.assessment.pathway})`,
      payload: { acuity: this.assessment.acuity, disposition: this.assessment.disposition },
      timestamp: now
    });

    return {
      tokens: chunkReplyTokens(reply),
      endCall: shouldEnd,
      handoff: this.handoff,
      events,
      receipt: this.getReceipt()
    };
  }

  private async generateReply(utterance: string): Promise<string> {
    const deterministic = buildSpokenReply(this.assessment, this.language, "prompt");

    if (
      this.llmConfig.provider === "gemini" &&
      this.llmConfig.apiKey &&
      !this.assessment.requiresImmediateHandoff
    ) {
      try {
        const model = this.llmConfig.model || "gemini-2.0-flash";
        const res = await fetch(
          `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(this.llmConfig.apiKey)}`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              contents: [
                {
                  parts: [
                    {
                      text: `You are TriageRelay, a calm clinical after-hours dental & urgent-care voice nurse. Reply in ${this.language} in <=2 short spoken sentences. Deterministic acuity is ${this.assessment.acuity} (${this.assessment.disposition}). Never ask for SSN/cards/DOB. Patient said: "${utterance}"`
                    }
                  ]
                }
              ]
            })
          }
        );
        if (res.ok) {
          const data = (await res.json()) as {
            candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
          };
          const text = data.candidates?.[0]?.content?.parts?.[0]?.text?.trim();
          if (text) return text;
        }
      } catch {
        // Safe deterministic fallback
      }
    }

    return deterministic;
  }
}
