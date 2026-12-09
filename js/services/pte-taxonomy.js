// The 22 PTE Academic question types (spec 11.3). Pure data. `code` is what is stored in the data.
// part: "SW" Speaking & Writing, "R" Reading, "L" Listening. Times follow the 2025-2026 test format; the spec asks to
// check them against Pearson's handbook before the practice screens (step P3) use them.
// prepSec / respondSec are null when they depend on the item (Read Aloud) or do not apply (Reading, most of Listening).
// drill: "speak" | "write" | null (what the app can practise in step P3).
// skills: which of the four skills the type counts for (Listening, Reading, Speaking, Writing) and priority: "high" | "normal"
// (step P2b, spec 11.10). The skills table is a third-party reference: check it against Pearson's PTE Academic Score Guide
// (07/2025) before relying on it.
const T = (code, part, name, prepSec, respondSec, drill, extra = {}) => ({ code, part, name, prepSec, respondSec, drill, ...extra });

export const PTE_PARTS = [
  { value: "SW", label: "Speaking & Writing" },
  { value: "R", label: "Reading" },
  { value: "L", label: "Listening" },
];

const BASE_TASKS = [
  T("RA", "SW", "Read Aloud", 40, null, "speak"), // 30-40 s of preparation, depending on the length of the text
  T("RS", "SW", "Repeat Sentence", 0, 15, "speak"),
  T("DI", "SW", "Describe Image", 25, 40, "speak"),
  T("RL", "SW", "Retell Lecture", 10, 40, "speak"),
  T("ASQ", "SW", "Answer Short Question", 0, 10, null),
  T("SGD", "SW", "Summarize Group Discussion", 10, 120, "speak"),
  T("RTS", "SW", "Respond to a Situation", 10, 40, "speak"),
  T("SWT", "SW", "Summarize Written Text", null, 600, "write", { wordMin: 5, wordMax: 75 }),
  T("WE", "SW", "Write Essay", null, 1200, "write", { wordMin: 200, wordMax: 300 }),
  T("RFIB", "R", "Reading & Writing Fill in the Blanks", null, null, null),
  T("RMCM", "R", "Multiple Choice, Multiple Answers", null, null, null),
  T("ROP", "R", "Reorder Paragraphs", null, null, null),
  T("RFIBD", "R", "Reading Fill in the Blanks", null, null, null),
  T("RMCS", "R", "Multiple Choice, Single Answer", null, null, null),
  T("SST", "L", "Summarize Spoken Text", null, 600, "write", { wordMin: 50, wordMax: 70 }),
  T("LMCM", "L", "Multiple Choice, Multiple Answers", null, null, null),
  T("LFIB", "L", "Fill in the Blanks", null, null, null),
  T("HCS", "L", "Highlight Correct Summary", null, null, null),
  T("LMCS", "L", "Multiple Choice, Single Answer", null, null, null),
  T("SMW", "L", "Select Missing Word", null, null, null),
  T("HIW", "L", "Highlight Incorrect Words", null, null, null),
  T("WFD", "L", "Write from Dictation", null, null, null),
];

export const PTE_SKILLS = ["L", "R", "S", "W"];
const SKILLS_OF = {
  RA: "S", RS: "LS", DI: "S", RL: "LS", ASQ: "L", SGD: "LS", RTS: "S", SWT: "RW", WE: "W",
  RFIB: "R", RMCM: "R", ROP: "R", RFIBD: "R", RMCS: "R",
  SST: "LW", LMCM: "L", LFIB: "L", HCS: "LR", LMCS: "L", SMW: "L", HIW: "LR", WFD: "LW",
};
export const HIGH_PRIORITY = ["RS", "WFD", "RA", "DI", "RFIB", "RL", "SST", "HIW", "LFIB", "SWT", "WE", "SGD", "RTS"];

export const PTE_TASKS = BASE_TASKS.map((t) => ({
  ...t,
  skills: PTE_SKILLS.filter((k) => SKILLS_OF[t.code].includes(k)),
  priority: HIGH_PRIORITY.includes(t.code) ? "high" : "normal",
}));

export const PTE_CODES = PTE_TASKS.map((t) => t.code);
export const isPteCode = (code) => PTE_CODES.includes(code);
export const pteTask = (code) => PTE_TASKS.find((t) => t.code === code) ?? null;

// Some names exist in two parts ("Multiple Choice, Multiple Answers" in Reading and in Listening): those get the part
// in brackets so a label is never ambiguous.
const NAME_COUNT = new Map();
for (const t of PTE_TASKS) NAME_COUNT.set(t.name, (NAME_COUNT.get(t.name) ?? 0) + 1);
const PART_NAME = { SW: "Speaking & Writing", R: "Reading", L: "Listening" };

// "Describe Image", or "Multiple Choice, Multiple Answers (Reading)". An unknown code is returned as it is.
export function pteTaskLabel(code) {
  const t = pteTask(code);
  if (!t) return String(code ?? "");
  return NAME_COUNT.get(t.name) > 1 ? `${t.name} (${PART_NAME[t.part]})` : t.name;
}

export const pteTasksOfPart = (part) => PTE_TASKS.filter((t) => t.part === part);
