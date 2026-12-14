/** Shape of a study document, as written by scripts/lib/study-doc.mjs. */

export interface StudyHtmlBlock {
  t: 'html';
  html: string;
}

export interface StudyQuestionBlock {
  t: 'q';
  /** Stable id, `<docId>:<label>`; used for progress. */
  id: string;
  label: string;
  /** Difficulty stars, 0 when the notes don't give any. */
  stars: number;
  /** The question (inline HTML), or a design problem's title. */
  html: string;
  /** Extra visible material: a design problem's requirements, or code to review. */
  promptHtml?: string;
  /** "Hint", "Strong answer", "Answer" or "Model solution". */
  answerLabel?: string | null;
  answerHtml?: string | null;
}

export type StudyBlock = StudyHtmlBlock | StudyQuestionBlock;

export interface StudySection {
  id: string;
  title: string;
  level: number;
  /** Title of the enclosing `#` part, for documents split into parts. */
  part?: string;
  blocks: StudyBlock[];
}

export interface StudyDoc {
  id: string;
  title: string;
  introHtml: string;
  questionCount: number;
  sections: StudySection[];
}
