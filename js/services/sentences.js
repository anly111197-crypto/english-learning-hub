// "Câu hay" (sentence bank): rules that need no database. A sentence is a record of the `notes` store with
// kind: "sentence" and links: [] (so no test, word or error panel ever lists it). Pure functions, tested with node --test.
import { normalizeText, foldForSearch } from "./dedupe.js";

import {
  SENTENCE_USAGE_VALUES, SENTENCE_FUNCTION_VALUES, sentenceUsageLabel, sentenceFunctionLabel, PART_OPTIONS,
} from "./taxonomy.js";

export const SENTENCES_PER_SESSION = 2;
export const MAX_SENTENCE_CHARS = 1000;
export const MAX_NOTE_CHARS = 1000;
export const MAX_PHRASES = 2;

// Topics offered when no topic is stored anywhere yet (names of subjects only, no sentences).
export const FALLBACK_TOPICS = ["education", "environment", "technology", "health", "work", "transport", "culture", "crime"];

export const isSentenceNote = (n) => Boolean(n) && n.kind === "sentence";
export const liveSentences = (notes) => (notes ?? []).filter((n) => isSentenceNote(n) && !n.deleted);

// Same key = same sentence: case, spaces and line breaks do not matter.
export const sentenceKey = (text) => normalizeText(text);

// The other live sentence with the same key, or undefined.
export function findDuplicate(notes, text, exceptId = null) {
  const key = sentenceKey(text);
  if (!key) return undefined;
  return liveSentences(notes).find((n) => n.id !== exceptId && sentenceKey(n.text) === key);
}

// PTE question type -> "Dùng cho" (spec 11.4); the other types have no usage of their own.
export const PTE_USAGE_OF_TASK = {
  DI: "pte-di", RL: "pte-rl", SGD: "pte-rl", RTS: "pte-rl", WE: "pte-we", SWT: "pte-sum", SST: "pte-sum",
};

// "Dùng cho" suggested by the source: Speaking -> speaking, Writing Task 1/2 -> task1/task2, a PTE question type -> its
// pte-* value, anything else -> null.
export function usageFromSource(source) {
  if (source?.exam === "pte") return PTE_USAGE_OF_TASK[source.task] ?? null;
  if (!source || !source.book) return null;
  if (source.skill === "S") return "speaking";
  if (source.skill === "W") {
    const part = PART_OPTIONS.W.find((p) => p.value === Number(source.part));
    return part ? `task${part.value}` : null;
  }
  return null;
}

const clean = (v, max) => String(v ?? "").trim().slice(0, max);

// What a form may give: { text, usage, func, topic, myNote }. Throws a plain Error (Vietnamese) when the sentence is empty.
export function cleanSentenceFields(f) {
  const text = String(f.text ?? "").replace(/\r\n?/g, "\n").split("\n").map((l) => l.trim()).filter(Boolean).join("\n").slice(0, MAX_SENTENCE_CHARS);
  if (!text) throw new Error("Nhập câu hay.");
  return {
    text,
    usage: SENTENCE_USAGE_VALUES.includes(f.usage) ? f.usage : "general",
    func: SENTENCE_FUNCTION_VALUES.includes(f.func) ? f.func : "",
    topic: clean(f.topic, 60).replace(/\s+/g, " "),
    myNote: clean(f.myNote, MAX_NOTE_CHARS),
  };
}

// Topics already used by sentences and by words, one spelling each (case ignored), sorted. Falls back to a short list.
export function topicSuggestions(vocab, notes, { fallback = true } = {}) {
  const seen = new Map();
  for (const t of [...liveSentences(notes).map((n) => n.topic), ...(vocab ?? []).filter((v) => !v.deleted).map((v) => v.topic)]) {
    const label = String(t ?? "").trim();
    if (label && !seen.has(normalizeText(label))) seen.set(normalizeText(label), label);
  }
  const out = [...seen.values()].sort((a, b) => a.localeCompare(b));
  return out.length || !fallback ? out : [...FALLBACK_TOPICS];
}

// ---- List: search and filters ----

export function searchText(n) {
  return foldForSearch([
    n.text, n.meaningVi, n.frame, n.topic, n.myNote, n.exampleEn,
    ...(n.phrases ?? []).flatMap((p) => [p.phrase, p.meaningVi]),
  ].join(" "));
}

export const NO_TOPIC = "__none";

// filters: { q, usage, func, topic, fav, pending }. Newest first.
export function filterSentences(notes, f = {}) {
  const q = foldForSearch(f.q ?? "").trim();
  return liveSentences(notes).filter((n) => {
    if (q && !searchText(n).includes(q)) return false;
    if (f.usage && (n.usage ?? "general") !== f.usage) return false;
    if (f.func && (n.func ?? "") !== f.func) return false;
    if (f.topic) {
      if (f.topic === NO_TOPIC ? n.topic : normalizeText(n.topic) !== normalizeText(f.topic)) return false;
    }
    if (f.fav && !n.favorite) return false;
    if (f.pending && n.enriched) return false;
    return true;
  }).sort((a, b) => String(b.createdAt ?? "").localeCompare(String(a.createdAt ?? "")) || String(b.id).localeCompare(String(a.id)));
}

export const sentenceStats = (notes) => {
  const live = liveSentences(notes);
  return { total: live.length, favorites: live.filter((n) => n.favorite).length, pending: live.filter((n) => !n.enriched).length };
};

export const usageLabel = sentenceUsageLabel;
export const functionLabel = sentenceFunctionLabel;

// ---- Warm-up step 3 ----

// Sentences with a frame (completed by Claude) and not reviewed today. Order: favourites, then those the learner marked
// "chưa" last time, then the longest since the last review (never reviewed counts as oldest), then the oldest.
export function pickSentences(notes, today, n = SENTENCES_PER_SESSION) {
  const eligible = liveSentences(notes).filter((s) => s.enriched && String(s.frame ?? "").trim() && s.lastReviewedAt !== today);
  const flag = (b) => (b ? 0 : 1);
  return eligible.sort((a, b) =>
    flag(a.favorite) - flag(b.favorite)
    || flag(a.lastResult === "again") - flag(b.lastResult === "again")
    || String(a.lastReviewedAt ?? "").localeCompare(String(b.lastReviewedAt ?? ""))
    || String(a.createdAt ?? "").localeCompare(String(b.createdAt ?? ""))
    || String(a.id).localeCompare(String(b.id))).slice(0, n);
}

// A topic different from the sentence's own, to write the new sentence about.
export function suggestTopic(note, topics, seed = 0) {
  const own = normalizeText(note.topic);
  const pool = (topics?.length ? topics : FALLBACK_TOPICS).filter((t) => normalizeText(t) !== own);
  const list = pool.length ? pool : FALLBACK_TOPICS.filter((t) => normalizeText(t) !== own);
  return list[Math.abs(seed) % list.length];
}

// Fields written after the learner grades themselves.
export const reviewFields = (note, usable, today) => ({
  lastReviewedAt: today,
  lastResult: usable ? "usable" : "again",
  reviewCount: (Number(note.reviewCount) || 0) + 1,
});

// ---- "Hoàn thiện với Claude" ----

// What is sent: only what the learner wrote about the sentence, never the source.
export const sentencePromptItems = (batch) => batch.map((n) => ({
  id: n.id, sentence: n.text, usage: n.usage ?? "general", function: n.func || "", topic: n.topic || "",
}));

const padPhrases = (list) => {
  const out = (list ?? []).slice(0, MAX_PHRASES).map((p) => ({ phrase: p.phrase ?? "", meaningVi: p.meaningVi ?? "" }));
  while (out.length < MAX_PHRASES) out.push({ phrase: "", meaningVi: "" });
  return out;
};

// Rows in batch order for the items Claude answered. `func` is Claude's suggestion, used only when the sentence has none.
export function buildSentenceRows(batch, items) {
  const byId = new Map(items.map((i) => [i.id, i]));
  return batch.filter((n) => byId.has(n.id)).map((n) => {
    const it = byId.get(n.id);
    return {
      id: n.id, record: n, label: n.text.split("\n")[0].slice(0, 80),
      values: { meaningVi: it.meaningVi, frame: it.frame, phrases: padPhrases(it.phrases), example: it.example, exampleTopic: it.exampleTopic, func: n.func || it.func || "" },
      have: { func: n.func ?? "", meaningVi: n.meaningVi ?? "", frame: n.frame ?? "" },
    };
  });
}

export function validateSentenceValues(v) {
  if (!String(v.meaningVi ?? "").trim()) return "Cần có nghĩa tiếng Việt.";
  if (!String(v.frame ?? "").trim()) return "Cần có khung câu.";
  if (!String(v.example ?? "").trim()) return "Cần có câu ví dụ.";
  return "";
}

// Phrases keep the "already added to Vocabulary Bank" mark when the same phrase comes back.
export function sentenceFieldsToSave(cur, v) {
  const had = new Map((cur.phrases ?? []).map((p) => [normalizeText(p.phrase), p]));
  const phrases = (v.phrases ?? []).map((p) => ({ phrase: String(p.phrase ?? "").trim(), meaningVi: String(p.meaningVi ?? "").trim() }))
    .filter((p) => p.phrase).slice(0, MAX_PHRASES)
    .map((p) => {
      const old = had.get(normalizeText(p.phrase));
      return old?.added ? { ...p, added: true, ...(old.vocabId ? { vocabId: old.vocabId } : {}) } : p;
    });
  return {
    meaningVi: String(v.meaningVi ?? "").trim(),
    frame: String(v.frame ?? "").trim(),
    phrases,
    exampleEn: String(v.example ?? "").trim(),
    exampleTopic: String(v.exampleTopic ?? "").trim(),
    func: cur.func || (SENTENCE_FUNCTION_VALUES.includes(v.func) ? v.func : ""),
  };
}
