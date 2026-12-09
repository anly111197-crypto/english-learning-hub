// Database side of Writing & Speaking AI for PTE (step P3, spec 11.10). Views call this, not repo.js directly.
// An answer is a `submissions` record of the PTE part: exam "pte", kind "writing" | "speaking", taskType = the question type,
// source { exam: "pte", task, ref }, apeuni { scoreRaw, scoreMax, scorePct } (the score of the practice site, typed by the learner).
// Each answer has ONE practice log (`pte_logs`, submissionId): created the first time the answer has a score or has been analysed,
// then updated in place; a log the learner deleted is not brought back.
import { list, get, put } from "./repo.js";
import { saveErrorRow, saveVocabRow } from "./analysis-ops.js";
import { saveSentence } from "./sentence-ops.js";
import { cleanSource } from "./capture.js";
import { validateScore } from "./pte-stats.js";
import { kindOfTask, planPteLog, PTE_ANALYSIS_TASKS } from "./pte-writing.js";
import { usageFromSource } from "./sentences.js";
import { errorKey, vocabKey } from "./analysis.js";
import { unionStrings, normalizeText } from "./dedupe.js";
import { isoDate } from "./leitner.js";
import { countWords } from "./practice-run.js";

const NO_SCORE = { scoreRaw: null, scoreMax: null, scorePct: null };

export async function loadPteStudioData() {
  const [errors, vocab, occurrences, submissions, notes] = await Promise.all([list("errors"), list("vocab"), list("occurrences"), list("submissions"), list("notes")]);
  return { errors, vocab, occurrences, submissions, notes };
}

// Creates or updates the practice log of an answer (see the top of the file). Returns the log, or null when there is none.
export async function syncPteLog(sub, today = isoDate()) {
  const all = await list("pte_logs", { includeDeleted: true });
  const mine = all.find((l) => l.submissionId === sub.id);
  if (mine?.deleted) return null;
  const plan = planPteLog(mine ?? null, sub, today);
  if (plan.action === "none") return mine ?? null;
  return put("pte_logs", { ...(mine ?? {}), ...plan.fields });
}

// What is typed, saved as it is typed. id: the answer being edited, or null for a new one. A score that is not valid is not saved
// (the old one stays) and comes back in scoreErrors; the text is saved all the same.
export async function savePteDraft({ id = null, taskCode, ref = "", apeuni = {}, prompt = "", text = "" }) {
  const kind = PTE_ANALYSIS_TASKS.includes(taskCode) ? kindOfTask(taskCode) : null;
  if (!kind) throw new Error("Chọn dạng câu.");
  const old = id ? await get("submissions", id) : null;
  const check = validateScore(apeuni);
  const source = cleanSource({ exam: "pte", task: taskCode, ref });
  const rec = {
    ...(old ?? {}),
    exam: "pte", kind, taskType: taskCode, source, apeuni: check.errors.length ? (old?.apeuni ?? NO_SCORE) : check.score,
    prompt, text, wordCount: countWords(text), durationSec: old?.durationSec ?? 0, status: old?.status ?? "draft", origin: old?.origin ?? "studio",
  };
  if (id) rec.id = id;
  const saved = await put("submissions", rec);
  await syncPteLog(saved);
  return { sub: saved, scoreErrors: check.errors };
}

// sub: the stored answer. result: the cleaned answer of Claude. errors / vocab: ticked rows of the trays; templates: ticked rows of the
// template tray. Mistakes and words go to the PTE part with the PTE source; a template goes to "Template & câu hay" (a sentence that is
// already there is only reported). Returns the counts.
export async function savePteAnalysis({ sub, result, errors = [], vocab = [], templates = [] }) {
  const source = cleanSource(sub.source);
  const out = { errors: 0, vocab: 0, mergedErrors: 0, mergedVocab: 0, templates: 0, templatesKnown: 0 };
  for (const row of errors) {
    const res = await saveErrorRow(row.item, sub, source, "pte");
    out.errors += 1;
    if (res.merged) out.mergedErrors += 1;
  }
  for (const row of vocab) {
    const res = await saveVocabRow(row.item, sub, source, "pte");
    out.vocab += 1;
    if (res.merged) out.mergedVocab += 1;
  }
  const usage = usageFromSource(source) ?? "general";
  for (const row of templates) {
    const res = await saveSentence({ text: row.text, usage, source, exam: "pte" });
    if (res.status === "created") out.templates += 1;
    else out.templatesKnown += 1;
  }
  const old = (await get("submissions", sub.id)) ?? sub;
  const saved = {
    errors: unionStrings(old.saved?.errors ?? [], errors.map((r) => errorKey(r.item))),
    vocab: unionStrings(old.saved?.vocab ?? [], vocab.map((r) => vocabKey(r.item))),
    templates: unionStrings(old.saved?.templates ?? [], templates.map((r) => normalizeText(r.text))),
  };
  const stored = await put("submissions", { ...old, status: "analyzed", result, aiMode: "manual", analyzedAt: new Date().toISOString(), saved });
  await syncPteLog(stored);
  return out;
}
