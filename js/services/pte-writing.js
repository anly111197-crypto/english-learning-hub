// Written answers of PTE (step P3, spec 11.10): what the learner typed on the practice site (APEUni) and brings here to be read
// by Claude. Pure functions: no IndexedDB, no DOM. The app does not grade (the practice site already did): it counts words,
// warns about the length rules, groups the answers by question, and keeps one practice log per answer.
import { countWords } from "./practice-run.js";
import { normalizeText } from "./dedupe.js";
import { pctOfLog } from "./pte-stats.js";
import { findDuplicate, sentenceKey } from "./sentences.js";

export const PTE_WRITING_TASKS = ["WE", "SWT", "SST"];
export const PTE_SPEAKING_TASKS = ["DI", "RL", "SGD", "RTS"];
export const PTE_ANALYSIS_TASKS = [...PTE_WRITING_TASKS, ...PTE_SPEAKING_TASKS];

// "writing" | "speaking" (the kind of the stored submission), or null for a type this screen does not handle.
export const kindOfTask = (code) => (PTE_WRITING_TASKS.includes(code) ? "writing" : PTE_SPEAKING_TASKS.includes(code) ? "speaking" : null);
// The Claude task of a question type.
export const claudeTaskOf = (code) => (PTE_WRITING_TASKS.includes(code) ? "pte_writing" : PTE_SPEAKING_TASKS.includes(code) ? "pte_speaking" : null);

// The criteria Claude comments on, per question type (spec 11.3). Pronunciation and fluency are not here: they cannot be judged from text.
export const PTE_TRAITS = {
  SWT: ["content", "form", "grammar", "vocabulary"],
  WE: ["content", "form", "development", "grammar", "linguistic-range", "vocabulary", "spelling"],
  SST: ["content", "form", "grammar", "vocabulary", "spelling"],
  DI: ["content", "grammar", "vocabulary"],
  RL: ["content", "grammar", "vocabulary"],
  SGD: ["content", "grammar", "vocabulary"],
  RTS: ["content", "grammar", "vocabulary"],
};
export const TRAIT_LABELS = {
  content: "Content", form: "Form", development: "Development, Structure & Coherence", grammar: "Grammar",
  "linguistic-range": "General Linguistic Range", vocabulary: "Vocabulary", spelling: "Spelling",
};

// ---- Length rules ----
export const WORD_LIMITS = { SWT: { min: 5, max: 75, oneSentence: true }, WE: { min: 200, max: 300 }, SST: { min: 50, max: 70 } };

// How many sentences a text has: a sentence ends at . ! ? (with closing quotes or brackets) followed by white space and a capital
// letter, an opening quote or bracket, or the end. A text without any ending counts as one sentence; an empty text as none.
export function sentenceCount(text) {
  const t = String(text ?? "").trim();
  if (!t) return 0;
  const ends = t.match(/[.!?]+["')\]”’]*(?=\s+[A-Z"“‘(\[]|\s*$)/g) ?? [];
  return Math.max(1, ends.length);
}

// { words, sentences, level: "none" | "ok" | "warn", messages } for the length rules of the question type. Speaking types and an empty
// text have no rule ("none"). SWT must be ONE sentence of 5-75 words.
export function wordLimitWarning(code, text) {
  const words = countWords(text);
  const sentences = sentenceCount(text);
  const limit = WORD_LIMITS[code];
  if (!limit || words === 0) return { words, sentences, level: "none", messages: [] };
  const messages = [];
  if (words < limit.min) messages.push(`${code} cần ${limit.min}–${limit.max} từ: bài đang có ${words} từ, ít hơn ${limit.min}.`);
  else if (words > limit.max) messages.push(`${code} cần ${limit.min}–${limit.max} từ: bài đang có ${words} từ, nhiều hơn ${limit.max}.`);
  if (limit.oneSentence && sentences > 1) messages.push(`SWT phải là MỘT câu: bài có khoảng ${sentences} câu (chỉ một dấu kết câu ở cuối).`);
  return { words, sentences, level: messages.length ? "warn" : "ok", messages };
}

// The rule as a sentence for the prompt ("5 to 75 words, ONE sentence").
export function limitRuleText(code) {
  const l = WORD_LIMITS[code];
  return l ? `${l.min} to ${l.max} words${l.oneSentence ? ", written as ONE sentence" : ""}` : "";
}

// ---- Submissions of the PTE part ----
export const isPteSubmission = (s) => Boolean(s) && s.exam === "pte";
const live = (rows) => (rows ?? []).filter((r) => r && !r.deleted);
const dayOf = (iso) => String(iso ?? "").slice(0, 10);

// The submissions of one part: a record without `exam` is IELTS (it was typed before the PTE part existed).
export const submissionsOfPart = (submissions, exam) => live(submissions).filter((s) => (s.exam === "pte" ? "pte" : "ielts") === exam);

// The same question, whatever the capital letters and the extra spaces.
export const questionKey = (code, prompt) => {
  const q = normalizeText(prompt);
  return q ? `${code}|${q}` : "";
};

// Answers worth listing: written on this screen (or analysed), with some text.
export function pteAnswers(submissions) {
  return submissionsOfPart(submissions, "pte")
    .filter((s) => kindOfTask(s.source?.task) !== null && String(s.text ?? "").trim() !== "")
    .sort((a, b) => String(b.updatedAt ?? "").localeCompare(String(a.updatedAt ?? "")) || String(b.id).localeCompare(String(a.id)));
}

// One line of the store ("Kho bài viết"): the answers of the same question (same type, same text of the question after tidying
// the letters and spaces) are one group; an answer without a question text stands alone. Groups: the one with the newest
// answer first; answers: newest first. attempt = { id, date, scorePct, errors, words, status, sub }.
export function groupAnswers(submissions) {
  const groups = new Map();
  for (const sub of pteAnswers(submissions)) {
    const task = sub.source.task;
    const key = questionKey(task, sub.prompt) || `single|${sub.id}`;
    if (!groups.has(key)) groups.set(key, { key, task, prompt: String(sub.prompt ?? "").trim(), attempts: [] });
    groups.get(key).attempts.push({
      id: sub.id, date: dayOf(sub.createdAt), scorePct: pctOfLog(sub.apeuni), words: Number(sub.wordCount) || 0,
      errors: Array.isArray(sub.result?.errors) ? sub.result.errors.length : null, status: sub.status ?? "draft", sub,
    });
  }
  const out = [...groups.values()];
  for (const g of out) g.attempts.sort((a, b) => String(b.sub.createdAt ?? "").localeCompare(String(a.sub.createdAt ?? "")) || String(b.id).localeCompare(String(a.id)));
  return out.sort((a, b) => String(b.attempts[0].sub.updatedAt ?? "").localeCompare(String(a.attempts[0].sub.updatedAt ?? "")) || a.key.localeCompare(b.key));
}

// Groups by type for the store: [{ task, groups }] in the order of the types of this screen.
export function groupsByTask(groups) {
  return PTE_ANALYSIS_TASKS.map((task) => ({ task, groups: groups.filter((g) => g.task === task) })).filter((x) => x.groups.length);
}

// ---- The practice log of an answer (one per answer) ----
export const hasApeuniScore = (apeuni) => pctOfLog(apeuni) !== null;

// What the practice log of an answer holds: the type, the reference, the score of the practice site. The date and the number of items
// belong to the moment it is created.
export function logFieldsOf(sub) {
  const a = sub.apeuni ?? {};
  return {
    task: sub.source?.task ?? "", ref: sub.source?.ref ?? "", submissionId: sub.id,
    scoreRaw: Number.isFinite(a.scoreRaw) ? a.scoreRaw : null, scoreMax: Number.isFinite(a.scoreMax) ? a.scoreMax : null,
    scorePct: Number.isFinite(a.scorePct) ? a.scorePct : null,
  };
}

// What to do with the practice log of an answer after the answer was saved (spec 11.10):
//   no log yet: create one the first time the answer has a score of the practice site or has been analysed;
//   a log exists: update THAT log when its score, type or reference changed (never a second log).
// Returns { action: "create" | "update" | "none", fields? } where fields are the values to write (create: also date and items).
export function planPteLog(existingLog, sub, today) {
  const fields = logFieldsOf(sub);
  if (!existingLog) {
    const worth = hasApeuniScore(sub.apeuni) || sub.status === "analyzed";
    return worth ? { action: "create", fields: { ...fields, items: 1, date: today, durationMin: null, note: "" } } : { action: "none" };
  }
  const same = (existingLog.task ?? "") === fields.task && String(existingLog.ref ?? "") === fields.ref
    && ["scoreRaw", "scoreMax", "scorePct"].every((k) => (existingLog[k] ?? null) === fields[k]);
  return same ? { action: "none" } : { action: "update", fields };
}

// ---- The template tray ----

// One row per template sentence of Claude ("templateTips"): "Mới", "Đã có" (the same sentence is already in "Template & câu hay",
// letters and spaces aside) or "Đã lưu" (saved from this answer before). Only a new one starts ticked.
export function buildTemplateRows(tips, notes = [], saved = []) {
  const savedKeys = new Set(saved);
  return (tips ?? []).map((text, index) => {
    const key = sentenceKey(text);
    const existing = findDuplicate(notes, text) ?? null;
    const isSaved = savedKeys.has(key);
    return { kind: "template", index, key, text, existing, saved: isSaved, label: isSaved ? "Đã lưu" : existing ? "Đã có" : "Mới", checked: !isSaved && !existing };
  });
}
