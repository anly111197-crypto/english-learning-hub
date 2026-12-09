// Fixed lists used by forms and labels. Pure data.
import { pteTaskLabel, pteTask } from "./pte-taxonomy.js";

// The error groups. `slug` is what is stored in errors.type. The first 10 are the groups of spec 6.7 (both parts); the last 3 carry
// `exam: "pte"` (spec 11.10): they are offered in the PTE part only, but an error that already has one shows its name everywhere.
export const ERROR_TYPES = [
  { slug: "tenses", label: "Tenses" },
  { slug: "articles", label: "Articles" },
  { slug: "prepositions", label: "Prepositions" },
  { slug: "subject-verb-agreement", label: "Subject-Verb Agreement" },
  { slug: "passive-voice", label: "Passive Voice" },
  { slug: "word-forms", label: "Word Forms" },
  { slug: "sentence-structure", label: "Sentence Structure" },
  { slug: "collocations", label: "Collocations" },
  { slug: "plurals-countability", label: "Plurals & Countability" },
  { slug: "punctuation-spelling", label: "Punctuation & Spelling" },
  { slug: "listening-mishear", label: "Nghe nhầm từ", exam: "pte" },
  { slug: "pronunciation-fluency", label: "Phát âm / Trôi chảy", exam: "pte" },
  { slug: "blank-collocation", label: "Collocation điền chỗ trống", exam: "pte" },
];

// "Câu hay" in the IELTS part, "Template & câu hay" in the PTE part (spec 11.10).
export const sentenceSectionName = (exam) => (exam === "pte" ? "Template & câu hay" : "Câu hay");

// The groups offered (to pick, to filter, to send to Claude) in a part: IELTS the 10, PTE all 13.
export const errorTypesFor = (exam) => ERROR_TYPES.filter((t) => !t.exam || t.exam === exam);
// The same list plus the group an error already has when it is not in the list (so an edit never loses it).
export function errorTypesWith(exam, current) {
  const list = errorTypesFor(exam);
  const have = ERROR_TYPES.find((t) => t.slug === current);
  return have && !list.includes(have) ? [...list, have] : list;
}

export const errorTypeLabel = (slug) => ERROR_TYPES.find((t) => t.slug === slug)?.label ?? "Chưa rõ nhóm";

export const SKILL_LABELS = { L: "Listening", R: "Reading", W: "Writing", S: "Speaking" };

// What "part" means for each skill.
export const PART_OPTIONS = {
  L: [1, 2, 3, 4].map((n) => ({ value: n, label: `Part ${n}` })),
  R: [1, 2, 3].map((n) => ({ value: n, label: `Passage ${n}` })),
  W: [1, 2].map((n) => ({ value: n, label: `Task ${n}` })),
  S: [1, 2, 3].map((n) => ({ value: n, label: `Part ${n}` })),
};

export const POS_OPTIONS = [
  { value: "", label: "Chưa rõ" },
  { value: "noun", label: "noun" },
  { value: "verb", label: "verb" },
  { value: "adjective", label: "adjective" },
  { value: "adverb", label: "adverb" },
  { value: "phrase", label: "phrase" },
  { value: "other", label: "other" },
];

export function partLabel(skill, part) {
  return PART_OPTIONS[skill]?.find((p) => p.value === Number(part))?.label ?? "";
}

// source = { book, test, skill, part } or null.  long: "Cam 15 · Test 1 · Reading Passage 2"
// A PTE source is { exam: "pte", task: "DI", ref: "APEUni #1234" } (spec 11.4): "PTE · Describe Image · APEUni #1234", short "PTE · DI".
export function sourceLabel(source, { short = false } = {}) {
  if (source?.exam === "pte" && source.task) {
    const ref = String(source.ref ?? "").trim();
    return short ? `PTE · ${source.task}` : ["PTE", pteTaskLabel(source.task), ref].filter(Boolean).join(" · ");
  }
  if (!source || !source.book) return "Không gắn test";
  const skill = source.skill ? (short ? source.skill : SKILL_LABELS[source.skill]) : "";
  const part = source.skill && source.part ? partLabel(source.skill, source.part) : "";
  if (short) {
    const p = part ? ` ${part.replace(/^\D+/, "")}` : "";
    return `Cam ${source.book} · T${source.test}${skill ? ` · ${skill}${p}` : ""}`;
  }
  return `Cam ${source.book} · Test ${source.test}${skill ? ` · ${skill}${part ? " " + part : ""}` : ""}`;
}

export const hasSource = (source) => sourceExam(source) !== null;

// Which part of the app a source belongs to: "pte", "ielts" (it has a book) or null (no source).
export function sourceExam(source) {
  if (!source) return null;
  if (source.exam === "pte" && pteTask(source.task)) return "pte";
  return source.book ? "ielts" : null;
}

// Writing task types offered in the Writing & Speaking screen (stored as submissions.taskType, sent to Claude as given).
export const WRITING_TASK_TYPES = {
  1: ["Line graph", "Bar chart", "Pie chart", "Table", "Process", "Map", "Mixed charts"],
  2: ["Opinion (agree / disagree)", "Discussion (both views)", "Advantages and disadvantages", "Problem and solution", "Two-part question"],
};

// "Câu hay" (sentence bank): what the sentence is for and what job it does. `value` is what is stored in the note.
export const SENTENCE_USAGE = [
  { value: "task1", label: "Task 1" },
  { value: "task2", label: "Task 2" },
  { value: "speaking", label: "Speaking" },
  { value: "general", label: "Chung" },
];

export const SENTENCE_FUNCTIONS = [
  { value: "opening", label: "Mở bài" },
  { value: "opinion", label: "Nêu quan điểm" },
  { value: "example", label: "Đưa ví dụ" },
  { value: "concession", label: "Nhượng bộ / Đối lập" },
  { value: "cause-effect", label: "Nguyên nhân – Kết quả" },
  { value: "conclusion", label: "Kết luận" },
  { value: "trend", label: "Mô tả xu hướng" },
  { value: "comparison", label: "So sánh số liệu" },
  { value: "other", label: "Khác" },
];

// In the PTE part "Dùng cho" has its own values (spec 11.4); "Chung" stays.
export const SENTENCE_USAGE_PTE = [
  { value: "pte-di", label: "Describe Image" },
  { value: "pte-rl", label: "Retell / SGD / RTS" },
  { value: "pte-we", label: "Write Essay" },
  { value: "pte-sum", label: "SWT / SST" },
  { value: "general", label: "Chung" },
];

// The choices offered in the part that is open.
export const sentenceUsageList = (exam) => (exam === "pte" ? SENTENCE_USAGE_PTE : SENTENCE_USAGE);

// Every value that may be stored, whichever part wrote it.
export const SENTENCE_USAGE_VALUES = [...new Set([...SENTENCE_USAGE, ...SENTENCE_USAGE_PTE].map((u) => u.value))];
export const SENTENCE_FUNCTION_VALUES = SENTENCE_FUNCTIONS.map((f) => f.value);
export const sentenceUsageLabel = (v) => [...SENTENCE_USAGE, ...SENTENCE_USAGE_PTE].find((u) => u.value === v)?.label ?? "Chung";
export const sentenceFunctionLabel = (v) => SENTENCE_FUNCTIONS.find((f) => f.value === v)?.label ?? "";
