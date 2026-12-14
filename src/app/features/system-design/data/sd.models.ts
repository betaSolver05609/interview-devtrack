/** Shapes of public/data/system-design/*.json (see scripts/build-system-design-data.mjs). */

export type SdLevel = 'Easy' | 'Medium' | 'Hard';

export type SdSpeaker = 'interviewer' | 'you' | 'coach';

export type SdSectionKind =
  | 'clarify'
  | 'estimate'
  | 'api'
  | 'data-model'
  | 'high-level'
  | 'deep-dive'
  | 'trade-offs'
  | 'wrap-up';

export interface SdQuestionSummary {
  /** `<company>-<nn>`, e.g. `uber-02`. */
  id: string;
  number: number;
  title: string;
  /** Grouping from the source README (e.g. "Payment Systems", "Easy"), or null. */
  category: string | null;
  description: string;
  keyComponents: string | null;
  challenges: string | null;
  focus: string | null;
  hasConversation: boolean;
  /** Present when hasConversation. */
  summary?: string;
  level?: SdLevel;
  topics?: string[];
}

export interface SdCompany {
  slug: string;
  name: string;
  questions: SdQuestionSummary[];
}

export interface SdIndex {
  generatedAt: string;
  companies: SdCompany[];
}

export interface SdTurn {
  speaker: SdSpeaker;
  /** Pre-rendered, trusted HTML built from our own markdown. */
  html: string;
}

export interface SdSection {
  kind: SdSectionKind;
  title: string;
  turns: SdTurn[];
}

export interface SdConversation {
  title: string;
  summary: string;
  level: SdLevel;
  topics: string[];
  words: number;
  sections: SdSection[];
  cheatSheetHtml: string;
}

export interface SdQuestionDetail extends SdQuestionSummary {
  company: string;
  conversation?: SdConversation;
  /** The source repo's write-up, used until a conversation exists. */
  originalHtml?: string | null;
}
