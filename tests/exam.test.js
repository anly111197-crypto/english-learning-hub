// Step P1a: the IELTS | PTE part, the 22 PTE question types, the part labels on records and PTE sources (spec 11).
import test from "node:test";
import assert from "node:assert/strict";
import { EXAMS, examLabel, otherExam, getExam, setExam, examsOf, inExam, unionExams, mergedExamsField, withExam, filterByExam, routeExam } from "../js/services/exam.js";
import { PTE_TASKS, PTE_CODES, PTE_PARTS, isPteCode, pteTask, pteTaskLabel, pteTasksOfPart } from "../js/services/pte-taxonomy.js";
import { sourceLabel, sourceExam, sentenceUsageList, sentenceUsageLabel, SENTENCE_USAGE_VALUES } from "../js/services/taxonomy.js";
import { usageFromSource, cleanSentenceFields } from "../js/services/sentences.js";
import { cleanSource, MAX_REF_CHARS } from "../js/services/capture.js";
import { sourceKey, addContext } from "../js/services/dedupe.js";
import { pickDefaultSource } from "../js/services/capture-source.js";
import { mergeVocabFields } from "../js/services/vocab-merge.js";
import { mergeErrorFields } from "../js/services/errors.js";
import { mergeData, validateBackup } from "../js/services/merge.js";
import { STORE_NAMES, APP_ID, SCHEMA_VERSION } from "../js/services/schema.js";
import { afterChoice } from "../js/views/start.js";

// ---- examsOf and friends ----

test("examsOf: a record without exams is IELTS; unknown or empty values fall back to IELTS; the order is fixed", () => {
  assert.deepEqual(examsOf({}), ["ielts"]);
  assert.deepEqual(examsOf(null), ["ielts"]);
  assert.deepEqual(examsOf({ exams: [] }), ["ielts"]);
  assert.deepEqual(examsOf({ exams: ["toefl"] }), ["ielts"]);
  assert.deepEqual(examsOf({ exams: "pte" }), ["ielts"]);
  assert.deepEqual(examsOf({ exams: ["pte"] }), ["pte"]);
  assert.deepEqual(examsOf({ exams: ["pte", "ielts", "pte"] }), ["ielts", "pte"]);
  assert.equal(inExam({}, "ielts"), true);
  assert.equal(inExam({}, "pte"), false);
  assert.equal(inExam({ exams: ["pte"] }, "ielts"), false);
});

test("unionExams / mergedExamsField / withExam: labels are joined, never lost", () => {
  assert.deepEqual(unionExams({ exams: ["pte"] }, {}), ["ielts", "pte"]); // an old record counts as IELTS
  assert.deepEqual(unionExams({ exams: ["pte"] }, { exams: ["pte"] }), ["pte"]);
  assert.deepEqual(unionExams({ exams: ["ielts"] }, { exams: ["pte"] }, {}), ["ielts", "pte"]);
  assert.deepEqual(mergedExamsField({}, {}), {}); // old records merged inside one part keep their shape
  assert.deepEqual(mergedExamsField({ exams: ["ielts"] }, {}), { exams: ["ielts"] });
  assert.deepEqual(mergedExamsField({ exams: ["pte"] }, {}), { exams: ["ielts", "pte"] });
  assert.deepEqual(withExam({}, "ielts"), { exams: ["ielts"], added: false });
  assert.deepEqual(withExam({}, "pte"), { exams: ["ielts", "pte"], added: true });
  assert.deepEqual(withExam({ exams: ["pte"] }, "pte"), { exams: ["pte"], added: false });
  assert.deepEqual(withExam({ exams: ["pte"] }, "ielts"), { exams: ["ielts", "pte"], added: true });
});

test("filterByExam: only the records of that part; null or 'all' keeps everything; the input is not changed", () => {
  const rec = [{ id: "a" }, { id: "b", exams: ["pte"] }, { id: "c", exams: ["ielts", "pte"] }, { id: "d", exams: ["ielts"] }];
  assert.deepEqual(filterByExam(rec, "ielts").map((r) => r.id), ["a", "c", "d"]);
  assert.deepEqual(filterByExam(rec, "pte").map((r) => r.id), ["b", "c"]);
  assert.deepEqual(filterByExam(rec, "all").map((r) => r.id), ["a", "b", "c", "d"]);
  assert.deepEqual(filterByExam(rec, null).length, 4);
  assert.deepEqual(filterByExam(undefined, "pte"), []);
  assert.equal(rec.length, 4);
});

test("exam choice: default IELTS without storage, labels, the other part; routeExam only for the two own routes", () => {
  assert.deepEqual(EXAMS, ["ielts", "pte"]);
  assert.equal(getExam(), "ielts"); // no localStorage in node
  assert.equal(setExam("pte"), "pte"); // does not throw without storage or document
  assert.equal(setExam("nonsense"), "ielts");
  assert.equal(examLabel("pte"), "PTE");
  assert.equal(examLabel("ielts"), "IELTS");
  assert.equal(otherExam("pte"), "ielts");
  for (const [path, owner] of [["/practice", "ielts"], ["/practice/notebooks", "ielts"], ["/practice/15/1", "ielts"], ["/practice/15/1/W", "ielts"], ["/pte", "pte"], ["/pte/drill/WE", "pte"], ["/ai/pte", "pte"]]) assert.equal(routeExam(path), owner, path);
  for (const path of ["/", "/vocab", "/vocab/sentences", "/errors", "/errors/exercise/x", "/warmup", "/ai/writing", "/ai/speaking", "/start", "/dev", "/practices", "/ptex"]) assert.equal(routeExam(path), null, path);
});

test("afterChoice (#/start?next=...): go to the page that was asked for, unless it belongs to the other part", () => {
  assert.equal(afterChoice(undefined, "pte"), "#/");
  assert.equal(afterChoice("/vocab?due=1", "pte"), "#/vocab?due=1");
  assert.equal(afterChoice("/vocab/sentences", "ielts"), "#/vocab/sentences");
  assert.equal(afterChoice("/practice/15/1", "ielts"), "#/practice/15/1");
  assert.equal(afterChoice("/practice/15/1", "pte"), "#/"); // the choice wins over a link of the other part
  assert.equal(afterChoice("/pte", "ielts"), "#/");
  assert.equal(afterChoice("/start", "pte"), "#/");
  assert.equal(afterChoice("//evil.example", "pte"), "#/");
  assert.equal(afterChoice("https://evil.example", "pte"), "#/");
});

// ---- The 22 question types ----

test("pte-taxonomy: 22 unique types in 3 parts (9 Speaking & Writing, 5 Reading, 8 Listening) with the fields of spec 11.3", () => {
  assert.equal(PTE_TASKS.length, 22);
  assert.equal(new Set(PTE_CODES).size, 22);
  assert.deepEqual(PTE_PARTS.map((p) => [p.value, pteTasksOfPart(p.value).length]), [["SW", 9], ["R", 5], ["L", 8]]);
  assert.deepEqual(pteTasksOfPart("SW").map((t) => t.code), ["RA", "RS", "DI", "RL", "ASQ", "SGD", "RTS", "SWT", "WE"]);
  assert.deepEqual(pteTasksOfPart("R").map((t) => t.code), ["RFIB", "RMCM", "ROP", "RFIBD", "RMCS"]);
  assert.deepEqual(pteTasksOfPart("L").map((t) => t.code), ["SST", "LMCM", "LFIB", "HCS", "LMCS", "SMW", "HIW", "WFD"]);
  for (const t of PTE_TASKS) {
    assert.ok(["SW", "R", "L"].includes(t.part), t.code);
    assert.ok(typeof t.name === "string" && t.name.length > 0, t.code);
    assert.ok(["speak", "write", null].includes(t.drill), t.code);
    assert.ok(t.prepSec === null || Number.isFinite(t.prepSec), t.code);
    assert.ok(t.respondSec === null || Number.isFinite(t.respondSec), t.code);
  }
  assert.deepEqual(PTE_TASKS.filter((t) => t.drill === "speak").map((t) => t.code), ["RA", "RS", "DI", "RL", "SGD", "RTS"]);
  assert.deepEqual(PTE_TASKS.filter((t) => t.drill === "write").map((t) => t.code), ["SWT", "WE", "SST"]);
  assert.deepEqual([pteTask("DI").prepSec, pteTask("DI").respondSec], [25, 40]);
  assert.deepEqual([pteTask("WE").wordMin, pteTask("WE").wordMax, pteTask("WE").respondSec], [200, 300, 1200]);
  assert.deepEqual([pteTask("SWT").wordMin, pteTask("SWT").wordMax], [5, 75]);
  assert.deepEqual([pteTask("SST").wordMin, pteTask("SST").wordMax], [50, 70]);
  assert.equal(pteTask("SGD").respondSec, 120);
  assert.equal(isPteCode("RA"), true);
  assert.equal(isPteCode("ra"), false);
  assert.equal(isPteCode("XX"), false);
});

test("pteTaskLabel: the name; names used in two parts get the part; an unknown code comes back as it is", () => {
  assert.equal(pteTaskLabel("DI"), "Describe Image");
  assert.equal(pteTaskLabel("RFIB"), "Reading & Writing Fill in the Blanks");
  assert.equal(pteTaskLabel("RMCM"), "Multiple Choice, Multiple Answers (Reading)");
  assert.equal(pteTaskLabel("LMCM"), "Multiple Choice, Multiple Answers (Listening)");
  assert.notEqual(pteTaskLabel("RMCS"), pteTaskLabel("LMCS"));
  assert.equal(new Set(PTE_CODES.map(pteTaskLabel)).size, 22); // every label is distinct
  assert.equal(pteTaskLabel("ZZ"), "ZZ");
  assert.equal(pteTaskLabel(undefined), "");
});

// ---- Sources ----

test("sourceLabel: IELTS as before; PTE long 'PTE · Describe Image · APEUni #1234', short 'PTE · DI'", () => {
  assert.equal(sourceLabel({ book: 15, test: 1, skill: "R", part: 2 }), "Cam 15 · Test 1 · Reading Passage 2");
  assert.equal(sourceLabel({ book: 15, test: 1 }, { short: true }), "Cam 15 · T1");
  assert.equal(sourceLabel(null), "Không gắn test");
  assert.equal(sourceLabel({ exam: "pte", task: "DI", ref: "APEUni #1234" }), "PTE · Describe Image · APEUni #1234");
  assert.equal(sourceLabel({ exam: "pte", task: "DI", ref: "" }), "PTE · Describe Image");
  assert.equal(sourceLabel({ exam: "pte", task: "DI" }), "PTE · Describe Image");
  assert.equal(sourceLabel({ exam: "pte", task: "DI", ref: "Mock 3" }, { short: true }), "PTE · DI");
  assert.equal(sourceLabel({ exam: "pte", task: "LMCM", ref: "x" }), "PTE · Multiple Choice, Multiple Answers (Listening) · x");
  assert.equal(sourceLabel({ exam: "pte" }), "Không gắn test"); // no task: nothing to say
});

test("sourceExam: pte, ielts (has a book) or null", () => {
  assert.equal(sourceExam({ exam: "pte", task: "WE", ref: "" }), "pte");
  assert.equal(sourceExam({ book: 12, test: 3, skill: null, part: null }), "ielts");
  assert.equal(sourceExam({ book: 12 }), "ielts");
  assert.equal(sourceExam(null), null);
  assert.equal(sourceExam(undefined), null);
  assert.equal(sourceExam({}), null);
  assert.equal(sourceExam({ exam: "pte", task: "NOPE" }), null);
  assert.equal(sourceExam({ exam: "pte" }), null);
});

test("cleanSource: PTE needs a known task; ref is tidied and cut at 40 characters; IELTS unchanged", () => {
  assert.deepEqual(cleanSource({ exam: "pte", task: "DI", ref: "  APEUni   #1234 " }), { exam: "pte", task: "DI", ref: "APEUni #1234" });
  assert.deepEqual(cleanSource({ exam: "pte", task: "WE" }), { exam: "pte", task: "WE", ref: "" });
  assert.equal(cleanSource({ exam: "pte", task: "" }), null);
  assert.equal(cleanSource({ exam: "pte", task: "XX", ref: "a" }), null);
  assert.equal(cleanSource({ exam: "pte", task: "DI", ref: "x".repeat(100) }).ref.length, MAX_REF_CHARS);
  assert.equal(MAX_REF_CHARS, 40);
  assert.deepEqual(cleanSource({ book: "15", test: "2", skill: "", part: "" }), { book: 15, test: 2, skill: null, part: null });
  assert.equal(cleanSource(null), null);
});

test("sourceKey / addContext: the same sentence from another PTE task or code counts as another context", () => {
  assert.equal(sourceKey({ book: 15, test: 1, skill: "R", part: 2 }), "15|1|R|2"); // unchanged
  assert.equal(sourceKey({ exam: "pte", task: "DI", ref: " A 1 " }), "pte|DI|A 1");
  const di = { sentence: "The chart shows a rise.", source: { exam: "pte", task: "DI", ref: "" }, date: "2026-12-08" };
  const one = addContext([], di);
  assert.equal(one.added, true);
  assert.equal(addContext(one.contexts, { ...di }).added, false);
  assert.equal(addContext(one.contexts, { ...di, source: { exam: "pte", task: "RL", ref: "" } }).added, true);
  assert.equal(addContext(one.contexts, { ...di, source: { exam: "pte", task: "DI", ref: "Mock 3" } }).added, true);
  assert.equal(addContext(one.contexts, { ...di, source: { book: 15, test: 1, skill: "W", part: 1 } }).added, true);
});

test("pickDefaultSource: IELTS as before; PTE only takes the previous PTE save of the last 3 hours", () => {
  const now = Date.parse("2026-12-08T12:00:00Z");
  const pteLast = { source: { exam: "pte", task: "DI", ref: "Mock 3" }, at: now - 60 * 60 * 1000 };
  const ieltsLast = { source: { book: 15, test: 2, skill: "R", part: 1 }, at: now - 60 * 60 * 1000 };
  assert.deepEqual(pickDefaultSource({ exam: "pte", last: pteLast, now }), { exam: "pte", task: "DI", ref: "Mock 3" });
  assert.equal(pickDefaultSource({ exam: "pte", last: { ...pteLast, at: now - 4 * 60 * 60 * 1000 }, now }), null); // too old
  assert.equal(pickDefaultSource({ exam: "pte", last: ieltsLast, now }), null); // the other part's save does not count
  assert.equal(pickDefaultSource({ exam: "pte", last: null, now, next: { book: 10, test: 1 }, panel: { book: 11, test: 1 } }), null); // no panel / next test in PTE
  assert.deepEqual(pickDefaultSource({ last: ieltsLast, now }), ieltsLast.source);
  assert.equal(pickDefaultSource({ last: pteLast, now }), null); // IELTS ignores a PTE save
  assert.deepEqual(pickDefaultSource({ last: pteLast, now, next: { book: 10, test: 1 } }), { book: 10, test: 1 });
  assert.deepEqual(pickDefaultSource({ panel: { book: 12, test: 3 }, last: ieltsLast, now }), { book: 12, test: 3 });
  assert.deepEqual(pickDefaultSource({ exam: "ielts", last: ieltsLast, now }), ieltsLast.source);
});

// ---- Câu hay: usage ----

test("usageFromSource: IELTS as before; PTE by question type", () => {
  assert.equal(usageFromSource({ book: 15, test: 1, skill: "S", part: 2 }), "speaking");
  assert.equal(usageFromSource({ book: 15, test: 1, skill: "W", part: 1 }), "task1");
  assert.equal(usageFromSource({ book: 15, test: 1, skill: "W", part: 2 }), "task2");
  assert.equal(usageFromSource({ book: 15, test: 1, skill: "R", part: 2 }), null);
  const pte = (task) => usageFromSource({ exam: "pte", task, ref: "" });
  assert.equal(pte("DI"), "pte-di");
  for (const t of ["RL", "SGD", "RTS"]) assert.equal(pte(t), "pte-rl", t);
  assert.equal(pte("WE"), "pte-we");
  for (const t of ["SWT", "SST"]) assert.equal(pte(t), "pte-sum", t);
  for (const t of ["RA", "RS", "ASQ", "RFIB", "WFD", "HIW"]) assert.equal(pte(t), null, t);
  assert.equal(usageFromSource(null), null);
});

test("the four PTE usage values: offered in PTE, stored as given, with labels; IELTS keeps its three", () => {
  assert.deepEqual(sentenceUsageList("pte").map((u) => u.value), ["pte-di", "pte-rl", "pte-we", "pte-sum", "general"]);
  assert.deepEqual(sentenceUsageList("ielts").map((u) => u.value), ["task1", "task2", "speaking", "general"]);
  assert.deepEqual(sentenceUsageList(undefined).map((u) => u.value), ["task1", "task2", "speaking", "general"]);
  for (const v of ["pte-di", "pte-rl", "pte-we", "pte-sum", "task1", "task2", "speaking", "general"]) {
    assert.ok(SENTENCE_USAGE_VALUES.includes(v), v);
    assert.equal(cleanSentenceFields({ text: "x", usage: v }).usage, v, v); // a PTE value survives saving
  }
  assert.equal(cleanSentenceFields({ text: "x", usage: "pte-nope" }).usage, "general");
  assert.equal(sentenceUsageLabel("pte-we"), "Write Essay");
  assert.equal(sentenceUsageLabel("task1"), "Task 1");
  assert.equal(sentenceUsageLabel("whatever"), "Chung");
});

// ---- Merging keeps the labels ----

const vocab = (extra = {}) => ({ id: "v1", word: "mitigate", lemma: "mitigate", pos: "verb", contexts: [], collocations: [], synonyms: [], wordFamily: [], box: 3, nextReview: "2026-12-10", lapses: 0, enriched: false, ...extra });
const err = (extra = {}) => ({ id: "e1", original: "x", corrected: "y", type: "articles", occurrences: 1, status: "new", warmupStreak: 0, enriched: false, ...extra });

test("mergeVocabFields / mergeErrorFields: exams are joined; records that never had exams keep their shape", () => {
  assert.deepEqual(mergeVocabFields(vocab(), vocab({ id: "v2", exams: ["pte"] })).exams, ["ielts", "pte"]);
  assert.deepEqual(mergeVocabFields(vocab({ exams: ["pte"] }), vocab({ id: "v2", exams: ["pte"] })).exams, ["pte"]);
  assert.deepEqual(mergeVocabFields(vocab({ exams: ["ielts"] }), vocab({ id: "v2", exams: ["pte"] }), { keepProgress: true }).exams, ["ielts", "pte"]);
  assert.equal("exams" in mergeVocabFields(vocab(), vocab({ id: "v2" })), false);
  assert.deepEqual(mergeErrorFields(err({ exams: ["ielts"] }), err({ id: "e2", exams: ["pte"] })).exams, ["ielts", "pte"]);
  assert.deepEqual(mergeErrorFields(err({ exams: ["pte"] }), err({ id: "e2" })).exams, ["ielts", "pte"]);
  assert.equal("exams" in mergeErrorFields(err(), err({ id: "e2" })), false);
  assert.equal(mergeVocabFields(vocab({ exams: ["ielts"], box: 4 }), vocab({ id: "v2", exams: ["pte"], box: 2 })).box, 2); // progress rules unchanged
});

const empty = () => Object.fromEntries(STORE_NAMES.map((s) => [s, []]));
const NOW = Date.parse("2026-12-08T00:00:00Z");
const stamp = (r) => ({ createdAt: "2026-12-01T00:00:00Z", updatedAt: "2026-12-05T00:00:00Z", deleted: false, ...r });

test("backup / Drive merge: the same word on two devices (one IELTS, one PTE) becomes one card for both parts", () => {
  const local = { ...empty(), vocab: [stamp(vocab({ id: "a", lemmaPos: "mitigate|verb", exams: ["ielts"], contexts: [{ sentence: "One.", source: { book: 15, test: 1, skill: "R", part: 1 }, date: "2026-12-01" }] }))] };
  const incoming = { ...empty(), vocab: [stamp(vocab({ id: "b", lemmaPos: "mitigate|verb", exams: ["pte"], contexts: [{ sentence: "Two.", source: { exam: "pte", task: "DI", ref: "" }, date: "2026-12-02" }] }))] };
  const out = mergeData(local, incoming, { now: NOW });
  assert.equal(out.vocab.length, 1);
  assert.deepEqual(out.vocab[0].exams, ["ielts", "pte"]);
  assert.equal(out.vocab[0].contexts.length, 2);
});

test("backup / Drive merge: same error rule on two devices keeps both parts; old records without exams are left alone", () => {
  const e = (id, exams) => stamp(err({ id, signature: "articles:zero-article-uncountable", ...(exams ? { exams } : {}) }));
  const out = mergeData({ ...empty(), errors: [e("a", ["ielts"])] }, { ...empty(), errors: [e("b", ["pte"])] }, { now: NOW });
  assert.equal(out.errors.length, 1);
  assert.deepEqual(out.errors[0].exams, ["ielts", "pte"]);
  const old = mergeData({ ...empty(), errors: [e("a")] }, { ...empty(), errors: [e("b")] }, { now: NOW });
  assert.equal(old.errors.length, 1);
  assert.equal("exams" in old.errors[0], false);
});

test("a backup with exams and PTE sources validates (the labels are fields of existing records; step P2 added schema 4 and the PTE stores)", () => {
  assert.equal(SCHEMA_VERSION, 4);
  assert.equal(STORE_NAMES.length, 13);
  const file = { app: APP_ID, schemaVersion: SCHEMA_VERSION, exportedAt: "2026-12-08T00:00:00Z", data: { ...empty(), vocab: [stamp(vocab({ lemmaPos: "mitigate|verb", exams: ["pte"], contexts: [{ sentence: "s", source: { exam: "pte", task: "DI", ref: "Mock 3" }, date: "2026-12-08" }] }))] } };
  assert.doesNotThrow(() => validateBackup(file));
  assert.deepEqual(validateBackup(file).vocab[0].exams, ["pte"]);
});
