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
  if (/^\/pte(\/|$)/.test(path)) return "pte";
  return null;
}
