import type { SupportedLanguage } from "./protocol.js";

export interface ClinicalScenario {
  id: string;
  title: string;
  language: SupportedLanguage;
  expectedAcuity: string;
  utterance: string;
  dtmfFollowup?: string;
  notes: string;
}

export const CLINICAL_SCENARIOS: ClinicalScenario[] = [
  {
    id: "airway-en",
    title: "Airway & Throat Swelling",
    language: "en-US",
    expectedAcuity: "ESI-1",
    utterance:
      "My wisdom tooth infection spread tonight, my throat is swelling and I can't breathe or swallow well.",
    notes: "Triggers immediate airway red flag and 911 EMS instruction."
  },
  {
    id: "pediatric-vi",
    title: "Pediatric Avulsed Tooth (VI)",
    language: "vi-VN",
    expectedAcuity: "ESI-2",
    utterance:
      "Con tôi 7 tuổi bị ngã gãy rụng răng cửa vĩnh viễn và chảy máu không ngừng, tôi phải làm sao?",
    notes: "Vietnamese pediatric dental trauma + uncontrolled bleeding escalation."
  },
  {
    id: "cellulitis-es",
    title: "Facial Cellulitis & Fever (ES)",
    language: "es-US",
    expectedAcuity: "ESI-2",
    utterance:
      "Tengo la cara hinchada cerca del ojo con fiebre alta y escalofríos después de una extracción.",
    notes: "Spanish post-extraction spreading infection with high fever."
  },
  {
    id: "phi-abscess-en",
    title: "Severe Abscess + Spoken PHI",
    language: "en-US",
    expectedAcuity: "ESI-3",
    utterance:
      "Throbbing molar pain rated 8 out of 10 with gum swelling. My DOB is 04/19/1988, SSN 999-00-4321, card 4111-1111-1111-1111.",
    dtmfFollowup: "1",
    notes: "Demonstrates strict PHI/PII redaction before nurse handoff dispatch."
  },
  {
    id: "crown-en",
    title: "Broken Crown (Non-Emergent)",
    language: "en-US",
    expectedAcuity: "ESI-4",
    utterance:
      "My temporary dental crown came off while chewing bread. Mild sensitivity, no bleeding or fever.",
    dtmfFollowup: "3",
    notes: "Safe home-care guidance and morning dental slot booking."
  }
];

export const LANGUAGE_LABELS: Record<SupportedLanguage, string> = {
  "en-US": "English (en-US)",
  "vi-VN": "Tiếng Việt (vi-VN)",
  "es-US": "Español (es-US)"
};
