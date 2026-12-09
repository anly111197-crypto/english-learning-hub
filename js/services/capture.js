// Quick capture: saves a new word or error and records where it was met (spec 5.4, 6.5, 6.6).
import { list, put } from "./repo.js";
import { matchVocab, addContext, findErrorDuplicate, normalizeText } from "./dedupe.js";
import { isoDate, addDays } from "./leitner.js";
import { statusAfterRecurrence } from "./errors.js";
import { getExam, withExam, inExam } from "./exam.js";
import { isPteCode } from "./pte-taxonomy.js";

export class CaptureError extends Error {
  constructor(message) {
    super(message);
    this.name = "CaptureError";
  }
}

// source = { book, test, skill, part } (IELTS), { exam: "pte", task, ref } (PTE) or null.
// Empty strings become null; numbers stay numbers. A PTE source needs a known task; its ref is free text, at most 40 characters.
export const MAX_REF_CHARS = 40;
export function cleanSource(source) {
  if (source?.exam === "pte") {
    return isPteCode(source.task) ? { exam: "pte", task: source.task, ref: String(source.ref ?? "").trim().replace(/\s+/g, " ").slice(0, MAX_REF_CHARS) } : null;
  }
  if (!source || !source.book) return null;
  const num = (v) => (v === "" || v === null || v === undefined ? null : Number(v));
  return { book: Number(source.book), test: num(source.test), skill: source.skill || null, part: source.part ? num(source.part) : null };
}

// How many saved items of the open part still wait for Claude (enriched: false), counted from the database.
export async function countPending(exam = getExam()) {
  const [vocab, errors, notes] = await Promise.all([list("vocab"), list("errors"), list("notes")]);
  const waiting = (rows) => rows.filter((r) => !r.enriched && inExam(r, exam)).length;
  return waiting(vocab) + waiting(errors) + waiting(notes.filter((n) => n.kind === "sentence"));
}

// targetId: undefined = decide automatically; a card id = add to that card; null = make a new card.
// exam: the part the learner is in; a new card gets exams: [exam], an old card gets it added (one card for both parts).
// Returns { status: "created" | "merged" | "needs-choice", vocab?, matches?, contextAdded?, examAdded? }.
export async function saveWord({ text, sentence = "", source = null, targetId, exam = getExam() } = {}) {
  const word = String(text ?? "").trim().replace(/\s+/g, " ");
  if (!word) throw new CaptureError("Nhập từ hoặc collocation.");
  const src = cleanSource(source);
  const ctxSentence = String(sentence ?? "").trim();
  const today = isoDate();

  const vocab = await list("vocab");
  const { kind, matches } = matchVocab(vocab, { lemma: word, pos: "" });
  if (kind === "multiple" && targetId === undefined) return { status: "needs-choice", matches };

  let target = null;
  if (typeof targetId === "string") {
    target = vocab.find((v) => v.id === targetId) ?? null;
    if (!target) throw new CaptureError("Không tìm thấy thẻ từ đã chọn.");
  } else if (targetId === undefined && (kind === "exact" || kind === "single")) {
    target = matches[0];
  }

  let saved;
  let contextAdded = false;
  let examAdded = false;
  if (target) {
    const { contexts, added } = addContext(target.contexts, { sentence: ctxSentence, source: src, date: today });
    contextAdded = added;
    const labels = withExam(target, exam);
    examAdded = labels.added;
    saved = added || labels.added ? await put("vocab", { ...target, contexts, ...(labels.added ? { exams: labels.exams } : {}) }) : target;
  } else {
    saved = await put("vocab", {
      word, lemma: normalizeText(word), pos: "", ipa: "", meaningVi: "", definitionEn: "", topic: "",
      collocations: [], synonyms: [],
      contexts: ctxSentence ? [{ sentence: ctxSentence, source: src, date: today }] : [],
      box: 1, nextReview: addDays(today, 1), lapses: 0, lastReviewedAt: null, enriched: false, exams: [exam],
    });
    contextAdded = Boolean(ctxSentence);
  }

  // One occurrence per save, even when the word already existed.
  await put("occurrences", { itemType: "vocab", itemId: saved.id, source: src, sentence: ctxSentence, date: today });
  return { status: target ? "merged" : "created", vocab: saved, contextAdded, examAdded };
}

// A hand-written error gets signature "pending:<id>" (set by repo.js) until Claude classifies it.
// The same wrong sentence again adds 1 to occurrences instead of making a second card.
// Returns { status: "created" | "repeated", error }.
export async function saveError({ original, corrected = "", type = "", source = null, exam = getExam() } = {}) {
  const wrong = String(original ?? "").trim();
  if (!wrong) throw new CaptureError("Nhập câu sai.");
  const right = String(corrected ?? "").trim();
  const src = cleanSource(source);
  const today = isoDate();

  const dup = findErrorDuplicate(await list("errors"), wrong);
  let saved;
  let examAdded = false;
  if (dup) {
    const labels = withExam(dup, exam);
    examAdded = labels.added;
    saved = await put("errors", {
      ...dup,
      ...(labels.added ? { exams: labels.exams } : {}),
      occurrences: (Number(dup.occurrences) || 1) + 1,
      lastSeen: today,
      corrected: dup.corrected || right,
      type: dup.type || type,
      // fixed + written down again -> "recurring" (spec 6.4)
      status: statusAfterRecurrence(dup.status),
      warmupStreak: dup.status === "fixed" ? 0 : dup.warmupStreak ?? 0,
    });
  } else {
    saved = await put("errors", {
      original: wrong, corrected: right, type, explanationVi: "", correctExample: "",
      occurrences: 1, firstSeen: today, lastSeen: today, status: "new", warmupStreak: 0, enriched: false, exams: [exam],
    });
  }
  await put("occurrences", { itemType: "error", itemId: saved.id, source: src, sentence: wrong, date: today });
  return { status: dup ? "repeated" : "created", error: saved, examAdded };
}
