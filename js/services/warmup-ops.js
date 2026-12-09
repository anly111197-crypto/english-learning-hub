// Reads and writes for the warm-up. Every answer is written at once, so leaving half way loses nothing.
import { list, get, put } from "./repo.js";
import { applyOutcome, isoDate, isDue } from "./leitner.js";
import { applyErrorResult, pickErrorQueue } from "./warmup.js";
import { pickSentences } from "./sentences.js";
import { getExam, filterByExam, idsInExam, occurrencesOf } from "./exam.js";
export { reviewSentence } from "./sentence-ops.js";
export { setStatus as markErrorsFixed } from "./error-ops.js";

// Only the words, errors and sentences of the part that is open (step P1b); a card shared by both parts is in both.
export function scopeWarmupData({ vocab, occurrences, errors, notes }, exam) {
  const v = filterByExam(vocab, exam);
  const e = filterByExam(errors, exam);
  return { vocab: v, errors: e, notes: filterByExam(notes, exam), occurrences: occurrencesOf(occurrences, new Set([...idsInExam(v, exam), ...idsInExam(e, exam)])) };
}

export async function loadWarmupData(exam = getExam()) {
  const [vocab, occurrences, errors, notes] = await Promise.all([list("vocab"), list("occurrences"), list("errors"), list("notes")]);
  return scopeWarmupData({ vocab, occurrences, errors, notes }, exam);
}

// "Đến hạn: N từ · M lỗi · K câu" (M = errors the warm-up would use, at most 5; K = sentences, at most 2).
export async function loadDueCounts() {
  const { vocab, errors, notes } = await loadWarmupData();
  const today = isoDate();
  return { words: vocab.filter((w) => isDue(w, today)).length, errors: pickErrorQueue(errors).length, sentences: pickSentences(notes, today).length };
}

// Applies the answer to the card as it is stored now (not as it was when the session started).
// extra: more fields to store, e.g. { lastCollocation } so the same collocation is not asked twice in a row.
export async function reviewVocab(id, outcome, today = isoDate(), extra = {}) {
  const current = await get("vocab", id);
  if (!current) throw new Error("Từ này không còn trong kho.");
  const fields = applyOutcome(current, outcome, today);
  await put("vocab", { ...current, ...fields, ...extra });
  return { fromBox: current.box ?? 1, ...fields };
}

export async function reviewError(id, correct) {
  const current = await get("errors", id);
  if (!current) throw new Error("Lỗi này không còn trong sổ.");
  const fields = applyErrorResult(current, correct);
  await put("errors", { ...current, ...fields, warmupPriority: 0 }); // asked now: the boost from an exercise has done its job
  return { ...fields, original: current.original, corrected: current.corrected };
}

// One `sessions` record per warm-up: created at the first graded answer, updated after every later one. `exam` is the
// part it was done in (a session without it is an IELTS one).
export async function saveSession(sessionId, date, warmup, exam = getExam()) {
  const existing = sessionId ? await get("sessions", sessionId, { includeDeleted: true }) : null;
  return put("sessions", { ...(existing ?? {}), ...(sessionId ? { id: sessionId } : {}), date: existing?.date ?? date, warmup, attemptIds: existing?.attemptIds ?? [], exam: existing?.exam ?? exam });
}
