// The two parts of the app, IELTS and PTE (spec 11.2, 11.4). Pure helpers plus the per-device choice.
// The choice is stored on this device only (localStorage elh.exam); "chosen in this session" lives in sessionStorage.
export const EXAMS = ["ielts", "pte"];
export const EXAM_KEY = "elh.exam";
export const CHOSEN_KEY = "elh.examChosen";

export const examLabel = (exam) => (exam === "pte" ? "PTE" : "IELTS");
export const otherExam = (exam) => (exam === "pte" ? "ielts" : "pte");

export function getExam() {
  try {
    return localStorage.getItem(EXAM_KEY) === "pte" ? "pte" : "ielts";
  } catch {
    return "ielts"; // storage unavailable (private mode, node tests)
  }
}

// Stores the part, marks it as chosen for this session and tells every open view.
export function setExam(exam) {
  const value = exam === "pte" ? "pte" : "ielts";
  try {
    localStorage.setItem(EXAM_KEY, value);
  } catch { /* the in-page state below still works for this visit */ }
  markExamChosen();
  if (typeof document !== "undefined") document.dispatchEvent(new CustomEvent("elh:exam-changed", { detail: { exam: value } }));
  return value;
}

export function isExamChosen() {
  try {
    return sessionStorage.getItem(CHOSEN_KEY) === "1";
  } catch {
    return true; // cannot remember a choice: do not ask on every page
  }
}

export function markExamChosen() {
  try {
    sessionStorage.setItem(CHOSEN_KEY, "1");
  } catch { /* ignore */ }
}

// ---- Labels on records (vocab, errors, sentences) ----

// A record without `exams` is an IELTS record (it was saved before the PTE part existed). Never empty.
export function examsOf(record) {
  const list = Array.isArray(record?.exams) ? EXAMS.filter((e) => record.exams.includes(e)) : [];
  return list.length ? list : ["ielts"];
}

export const inExam = (record, exam) => examsOf(record).includes(exam);

// Union of the labels of several records, in the fixed order of EXAMS.
export function unionExams(...records) {
  const all = new Set(records.flatMap((r) => examsOf(r)));
  return EXAMS.filter((e) => all.has(e));
}

// Fields to spread into a merged record: `exams` only when one of the records already carries the field, so old
// records that are merged inside one part keep their shape.
export function mergedExamsField(...records) {
  return records.some((r) => Array.isArray(r?.exams)) ? { exams: unionExams(...records) } : {};
}

// Adds `exam` to a record's labels. Returns { exams, added } where added tells whether it was new.
export function withExam(record, exam) {
  const has = examsOf(record);
  return has.includes(exam) ? { exams: has, added: false } : { exams: unionExams(record, { exams: [exam] }), added: true };
}

// The records that belong to `exam` (null or "all" keeps everything). Deleted records are the caller's business.
export function filterByExam(records, exam) {
  return exam && exam !== "all" ? (records ?? []).filter((r) => inExam(r, exam)) : [...(records ?? [])];
}

// Routes that belong to one part only: #/practice* is IELTS, #/pte* is PTE. Shared routes return null.
export function routeExam(path) {
  if (/^\/practice(\/|$)/.test(path)) return "ielts";
  if (/^\/pte(\/|$)/.test(path) || path === "/ai/pte") return "pte"; // #/ai/pte (step P3) belongs to the PTE part
  return null;
}

// ---- Showing one part's data (step P1b, spec 11.2 and 11.4) ----

// A warm-up session without `exam` was done in the IELTS part.
export const sessionExam = (session) => (session?.exam === "pte" ? "pte" : "ielts");
export const filterSessionsByExam = (sessions, exam) => (sessions ?? []).filter((s) => sessionExam(s) === exam);

// What a list shows. `mine` are the records of the open part: every number (title, chips, tabs, "chờ Claude") counts
// these only. `shown` is `mine`, or every record when the learner switched on "Hiện cả mục của phần kia".
export function scopeView(records, exam, showOther = false) {
  const all = records ?? [];
  const mine = filterByExam(all, exam);
  return { mine, shown: showOther ? [...all] : mine };
}

export const isOtherPart = (record, exam) => !inExam(record, exam);

// Records of `store` ("vocab" | "error" | ...) in `exam`, with the ones that are not (deleted ones are the caller's business).
export const idsInExam = (records, exam) => new Set(filterByExam(records, exam).map((r) => r.id));

// Occurrences that belong to the given item ids (so a part's counts and activity ignore the other part's items).
export const occurrencesOf = (occurrences, ids) => (occurrences ?? []).filter((o) => ids.has(o.itemId));

// ---- PTE question type of a record ("Dạng câu" filter, spec 11.4) ----

export const taskOfSource = (source) => (source?.exam === "pte" && source.task ? source.task : null);

// Map record id -> Set of PTE task codes found in the sources of its contexts, its occurrences (itemId) and its own `source`
// (câu hay). Works for vocab, errors and sentences alike.
export function taskIndex(records, occurrences = []) {
  const index = new Map();
  const add = (id, source) => {
    const task = taskOfSource(source);
    if (!task) return;
    if (!index.has(id)) index.set(id, new Set());
    index.get(id).add(task);
  };
  for (const r of records ?? []) {
    for (const c of r.contexts ?? []) add(r.id, c?.source);
    add(r.id, r.source);
  }
  for (const o of occurrences ?? []) add(o.itemId, o.source);
  return index;
}

// task "" or null keeps everything.
export function filterByTask(records, index, task) {
  return task ? (records ?? []).filter((r) => index.get(r.id)?.has(task)) : [...(records ?? [])];
}
