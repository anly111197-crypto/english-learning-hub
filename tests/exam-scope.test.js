// Step P1b: each part shows its own data (spec 11.2, 11.4). Pure functions only; the screens are covered by the e2e `exam` scenario.
import test from "node:test";
import assert from "node:assert/strict";
import {
  filterByExam, scopeView, isOtherPart, sessionExam, filterSessionsByExam, idsInExam, occurrencesOf, taskOfSource, taskIndex, filterByTask,
} from "../js/services/exam.js";
import { scopeWarmupData } from "../js/services/warmup-ops.js";
import { pickDueCards } from "../js/services/leitner.js";
import { pickErrorQueue } from "../js/services/warmup.js";
import { pickSentences } from "../js/services/sentences.js";
import { computeDashboard, scopeDashboardInput, recentActivity } from "../js/services/dashboard-stats.js";
import { exercisesOfExam, pickExerciseErrors } from "../js/services/exercise.js";
import { filterSentences, sentenceStats } from "../js/services/sentences.js";

const TODAY = "2026-12-09";
const stamp = { createdAt: "2026-12-01T08:00:00Z", updatedAt: "2026-12-01T08:00:00Z", deleted: false };
const word = (id, extra = {}) => ({ id, word: id, lemma: id, pos: "noun", box: 1, nextReview: "2026-12-01", lapses: 0, enriched: true, contexts: [], ...stamp, ...extra });
const err = (id, extra = {}) => ({ id, original: `wrong ${id}`, corrected: `right ${id}`, type: "articles", signature: `articles:${id}`, occurrences: 1, status: "new", enriched: true, firstSeen: "2026-12-01", lastSeen: "2026-12-01", ...stamp, ...extra });
const sent = (id, extra = {}) => ({ id, kind: "sentence", text: `Sentence ${id}`, usage: "general", enriched: true, frame: `Frame ${id}`, links: [], favorite: false, ...stamp, ...extra });
const occ = (itemId, itemType, source, extra = {}) => ({ id: `o-${itemId}-${Math.random()}`, itemType, itemId, source, date: TODAY, sentence: "", ...stamp, ...extra });
const DI = { exam: "pte", task: "DI", ref: "" };
const WE = { exam: "pte", task: "WE", ref: "Mock 1" };
const CAM = { book: 15, test: 1, skill: "R", part: 1 };

// ---- Three stores: only the open part ----

test("the three stores: each part sees its own records; old ones (no exams) are IELTS; shared ones are in both", () => {
  const vocab = [word("old"), word("i", { exams: ["ielts"] }), word("p", { exams: ["pte"] }), word("both", { exams: ["ielts", "pte"] })];
  const errors = [err("old"), err("p", { exams: ["pte"] }), err("both", { exams: ["pte", "ielts"] })];
  const notes = [sent("old"), sent("p", { exams: ["pte"] }), sent("both", { exams: ["ielts", "pte"] })];
  const ids = (rows, exam) => filterByExam(rows, exam).map((r) => r.id);
  assert.deepEqual(ids(vocab, "ielts"), ["old", "i", "both"]);
  assert.deepEqual(ids(vocab, "pte"), ["p", "both"]);
  assert.deepEqual(ids(errors, "ielts"), ["old", "both"]);
  assert.deepEqual(ids(errors, "pte"), ["p", "both"]);
  assert.deepEqual(ids(notes, "ielts"), ["old", "both"]);
  assert.deepEqual(ids(notes, "pte"), ["p", "both"]);
});

test("scopeView: `mine` is always the open part (the numbers); `shown` adds the other part only when switched on", () => {
  const rows = [word("a"), word("b", { exams: ["pte"] }), word("c", { exams: ["ielts", "pte"] })];
  const off = scopeView(rows, "pte", false);
  assert.deepEqual(off.mine.map((r) => r.id), ["b", "c"]);
  assert.deepEqual(off.shown.map((r) => r.id), ["b", "c"]);
  const on = scopeView(rows, "pte", true);
  assert.deepEqual(on.mine.map((r) => r.id), ["b", "c"]); // counts do not change when the switch is on
  assert.deepEqual(on.shown.map((r) => r.id), ["a", "b", "c"]);
  assert.deepEqual(on.shown.filter((r) => isOtherPart(r, "pte")).map((r) => r.id), ["a"]);
  assert.deepEqual(scopeView(undefined, "ielts").shown, []);
  assert.equal(rows.length, 3);
});

test("a sentence list counts only the open part, even with the other part shown", () => {
  const notes = [sent("a", { favorite: true }), sent("b", { exams: ["pte"], favorite: true, enriched: false }), sent("c", { exams: ["pte"], enriched: false })];
  const { mine, shown } = scopeView(notes, "pte", true);
  assert.deepEqual(sentenceStats(mine), { total: 2, favorites: 1, pending: 2 });
  assert.equal(filterSentences(shown, {}).length, 3);
  assert.deepEqual(sentenceStats(scopeView(notes, "ielts", true).mine), { total: 1, favorites: 1, pending: 0 });
});

// ---- "Dạng câu" ----

test("taskOfSource: only PTE sources have a task", () => {
  assert.equal(taskOfSource(DI), "DI");
  assert.equal(taskOfSource(CAM), null);
  assert.equal(taskOfSource(null), null);
  assert.equal(taskOfSource({ exam: "pte", task: "" }), null);
});

test("taskIndex / filterByTask: contexts, occurrences and a sentence's own source; Cam sources are ignored", () => {
  const vocab = [
    word("a", { exams: ["pte"], contexts: [{ sentence: "s", source: DI, date: TODAY }] }),
    word("b", { exams: ["pte"], contexts: [{ sentence: "s", source: CAM, date: TODAY }] }),
    word("c", { exams: ["ielts", "pte"], contexts: [{ sentence: "s", source: CAM, date: TODAY }] }), // the PTE source is only in an occurrence
    word("d"),
  ];
  const occs = [occ("c", "vocab", WE), occ("b", "vocab", CAM), occ("d", "vocab", null)];
  const idx = taskIndex(vocab, occs);
  assert.deepEqual([...idx.get("a")], ["DI"]);
  assert.equal(idx.has("b"), false);
  assert.deepEqual([...idx.get("c")], ["WE"]);
  assert.equal(idx.has("d"), false);
  assert.deepEqual(filterByTask(vocab, idx, "DI").map((r) => r.id), ["a"]);
  assert.deepEqual(filterByTask(vocab, idx, "WE").map((r) => r.id), ["c"]);
  assert.deepEqual(filterByTask(vocab, idx, "RA"), []);
  assert.deepEqual(filterByTask(vocab, idx, "").map((r) => r.id), ["a", "b", "c", "d"]); // no filter keeps everything
  const errors = [err("e1", { exams: ["pte"] }), err("e2")];
  const eIdx = taskIndex(errors, [occ("e1", "error", DI), occ("e1", "error", WE), occ("e2", "error", CAM)]);
  assert.deepEqual([...eIdx.get("e1")].sort(), ["DI", "WE"]);
  assert.deepEqual(filterByTask(errors, eIdx, "WE").map((r) => r.id), ["e1"]);
  const notes = [sent("n1", { exams: ["pte"], source: DI }), sent("n2", { source: CAM }), sent("n3")];
  assert.deepEqual(filterByTask(notes, taskIndex(notes, []), "DI").map((r) => r.id), ["n1"]);
});

// ---- Warm-up ----

test("scopeWarmupData + the pickers: the PTE warm-up asks only PTE items (and shared ones); IELTS only IELTS", () => {
  const vocab = [word("w-i"), word("w-p", { exams: ["pte"] }), word("w-b", { exams: ["ielts", "pte"] }), word("w-late", { exams: ["pte"], nextReview: "2026-12-20" })];
  const errors = [err("e-i"), err("e-p", { exams: ["pte"] }), err("e-b", { exams: ["ielts", "pte"] })];
  const notes = [sent("s-i"), sent("s-p", { exams: ["pte"] }), sent("s-b", { exams: ["ielts", "pte"] })];
  const occurrences = [occ("w-i", "vocab", CAM), occ("w-p", "vocab", DI), occ("e-p", "error", DI)];
  const raw = { vocab, errors, notes, occurrences };
  const pte = scopeWarmupData(raw, "pte");
  assert.deepEqual(pickDueCards(pte.vocab, pte.occurrences, TODAY).map((w) => w.id).sort(), ["w-b", "w-p"]);
  assert.deepEqual(pickErrorQueue(pte.errors).map((e) => e.id).sort(), ["e-b", "e-p"]);
  assert.deepEqual(pickSentences(pte.notes, TODAY, 5).map((n) => n.id).sort(), ["s-b", "s-p"]);
  assert.deepEqual(pte.occurrences.map((o) => o.itemId).sort(), ["e-p", "w-p"]); // the other part's lines are gone
  const ielts = scopeWarmupData(raw, "ielts");
  assert.deepEqual(pickDueCards(ielts.vocab, ielts.occurrences, TODAY).map((w) => w.id).sort(), ["w-b", "w-i"]);
  assert.deepEqual(pickErrorQueue(ielts.errors).map((e) => e.id).sort(), ["e-b", "e-i"]);
  assert.deepEqual(pickSentences(ielts.notes, TODAY, 5).map((n) => n.id).sort(), ["s-b", "s-i"]);
});

test("a part with too few items keeps the usual behaviour (a short or empty deck, no error)", () => {
  const raw = { vocab: [word("only-ielts")], errors: [err("only-ielts")], notes: [sent("only-ielts")], occurrences: [] };
  const pte = scopeWarmupData(raw, "pte");
  assert.deepEqual(pickDueCards(pte.vocab, pte.occurrences, TODAY), []);
  assert.deepEqual(pickErrorQueue(pte.errors), []);
  assert.deepEqual(pickSentences(pte.notes, TODAY), []);
});

test("sessionExam: a session without `exam` was done in IELTS", () => {
  assert.equal(sessionExam({}), "ielts");
  assert.equal(sessionExam(undefined), "ielts");
  assert.equal(sessionExam({ exam: "ielts" }), "ielts");
  assert.equal(sessionExam({ exam: "pte" }), "pte");
  assert.equal(sessionExam({ exam: "toefl" }), "ielts");
  const sessions = [{ id: "a" }, { id: "b", exam: "pte" }, { id: "c", exam: "ielts" }];
  assert.deepEqual(filterSessionsByExam(sessions, "ielts").map((s) => s.id), ["a", "c"]);
  assert.deepEqual(filterSessionsByExam(sessions, "pte").map((s) => s.id), ["b"]);
});

// ---- Exercises from mistakes ----

test("exercises: only the mistakes of the open part are offered, and only exercises that practise one of them are listed", () => {
  const errors = [err("e-i"), err("e-p", { exams: ["pte"] }), err("e-b", { exams: ["ielts", "pte"] }), err("e-x", { exams: ["pte"], enriched: false })];
  assert.deepEqual(pickExerciseErrors(filterByExam(errors, "pte")).map((e) => e.id).sort(), ["e-b", "e-p"]);
  assert.deepEqual(pickExerciseErrors(filterByExam(errors, "ielts")).map((e) => e.id).sort(), ["e-b", "e-i"]);
  const ex = (id, errorIds) => ({ id, errorIds, items: [], deleted: false });
  const exercises = [ex("x1", ["e-i"]), ex("x2", ["e-p", "e-i"]), ex("x3", ["e-b"]), ex("x4", ["e-gone"]), ex("x5", [])];
  assert.deepEqual(exercisesOfExam(exercises, errors, "ielts").map((e) => e.id), ["x1", "x2", "x3"]);
  assert.deepEqual(exercisesOfExam(exercises, errors, "pte").map((e) => e.id), ["x2", "x3"]); // at least one errorId in the part
  assert.deepEqual(exercisesOfExam(undefined, errors, "pte"), []);
});

// ---- Dashboard ----

const attempts = [
  { id: "a1", book: 15, test: 1, skill: "L", band: 7, date: "2026-12-05", ...stamp },
  { id: "a2", book: 15, test: 1, skill: "R", band: 6.5, date: "2026-12-05", ...stamp },
];
const ieltsOnly = {
  attempts,
  vocab: [word("v1"), word("v2", { nextReview: "2026-12-20", enriched: false }), word("v3", { exams: ["ielts"] })],
  errors: [err("e1"), err("e2", { status: "fixed" }), err("e3", { enriched: false })],
  notes: [sent("s1"), sent("s2", { enriched: false })],
  occurrences: [occ("v1", "vocab", CAM), occ("e1", "error", CAM, { date: "2026-12-08" })],
  sessions: [{ id: "se1", date: TODAY, updatedAt: "2026-12-09T09:00:00Z", deleted: false, warmup: { vocabTotal: 3, vocabCorrect: 2, errorsTotal: 1, errorsCorrect: 1, wrongVocabIds: [] }, ...stamp }],
  today: TODAY,
};

test("Dashboard IELTS: with IELTS-only data every number equals the one before the PTE part existed", () => {
  const before = computeDashboard(ieltsOnly); // no `exam`: the old way
  const after = computeDashboard({ ...ieltsOnly, exam: "ielts" });
  assert.deepEqual(after, before);
  assert.equal(after.vocab.total, 3);
  assert.equal(after.due.words, 2);
  assert.equal(after.warmedToday, true);
  assert.equal(after.activity.length, before.activity.length);
});

test("Dashboard: with both parts, each counts its own words, errors, sentences, sessions and activity", () => {
  const data = {
    ...ieltsOnly,
    vocab: [...ieltsOnly.vocab, word("p1", { exams: ["pte"] }), word("p2", { exams: ["pte"], enriched: false }), word("b1", { exams: ["ielts", "pte"] })],
    errors: [...ieltsOnly.errors, err("pe1", { exams: ["pte"] }), err("pe2", { exams: ["pte"], status: "fixed" })],
    notes: [...ieltsOnly.notes, sent("ps1", { exams: ["pte"] })],
    occurrences: [...ieltsOnly.occurrences, occ("p1", "vocab", DI, { date: "2026-12-09" }), occ("pe1", "error", DI, { date: "2026-12-09" })],
    sessions: [...ieltsOnly.sessions, { id: "se2", date: TODAY, updatedAt: "2026-12-09T10:00:00Z", deleted: false, exam: "pte", warmup: { vocabTotal: 2, vocabCorrect: 1, errorsTotal: 0, errorsCorrect: 0, wrongVocabIds: [] }, ...stamp }],
  };
  const i = computeDashboard({ ...data, exam: "ielts" });
  const p = computeDashboard({ ...data, exam: "pte" });
  assert.equal(i.vocab.total, 4); // v1 v2 v3 + b1
  assert.equal(p.vocab.total, 3); // p1 p2 + b1
  assert.equal(i.vocab.pending, 1);
  assert.equal(p.vocab.pending, 1);
  assert.equal(i.errors.total, 3);
  assert.equal(p.errors.total, 2);
  assert.equal(p.errors.fixed, 1);
  assert.equal(i.due.words, 3); // v1, v3, b1 (v2 is not due yet)
  assert.equal(p.due.words, 3); // p1, p2, b1
  assert.equal(i.due.sentences, 1); // s1 (s2 is not completed)
  assert.equal(p.due.sentences, 1); // ps1
  // sessions: each part counts its own
  assert.equal(i.warmedToday, true);
  assert.equal(p.warmedToday, true);
  const onlyPte = computeDashboard({ ...data, sessions: [data.sessions[1]], exam: "ielts" });
  assert.equal(onlyPte.warmedToday, false);
  assert.equal(computeDashboard({ ...data, sessions: [data.sessions[0]], exam: "pte" }).warmedToday, false);
  // activity: the occurrences of the other part's items are not in this part's list
  assert.ok(i.activity.every((a) => !a.detail?.includes("PTE")));
  const pteCapture = p.activity.filter((a) => a.kind === "capture");
  assert.equal(pteCapture.length, 1);
  assert.match(pteCapture[0].title, /^2 lần ghi \(1 từ, 1 lỗi\)/);
  assert.equal(i.activity.filter((a) => a.kind === "capture").length, 2);
});

test("scopeDashboardInput: the other part's occurrences and sessions drop out; Cambridge attempts are IELTS-only; without an exam nothing changes", () => {
  const input = { ...ieltsOnly, vocab: [word("v1"), word("p1", { exams: ["pte"] })], errors: [], occurrences: [occ("v1", "vocab", CAM), occ("p1", "vocab", DI)], sessions: [{ id: "x", exam: "pte" }, { id: "y" }] };
  const p = scopeDashboardInput(input, "pte");
  assert.deepEqual(p.vocab.map((v) => v.id), ["p1"]);
  assert.deepEqual(p.occurrences.map((o) => o.itemId), ["p1"]);
  assert.deepEqual(p.sessions.map((s) => s.id), ["x"]);
  assert.equal(p.attempts.length, 0); // Cambridge attempts are not part of the PTE numbers or activity (step P2)
  assert.equal(scopeDashboardInput(input, "ielts").attempts.length, 2);
  assert.equal(scopeDashboardInput(input, undefined), input);
  assert.deepEqual(idsInExam(input.vocab, "ielts"), new Set(["v1"]));
  assert.deepEqual(occurrencesOf(input.occurrences, new Set(["p1"])).map((o) => o.itemId), ["p1"]);
});

test("Dashboard PTE: the labels it shows (due words and errors, pending) come from PTE items only", () => {
  const data = { vocab: [word("a"), word("b", { exams: ["pte"], enriched: false })], errors: [err("e1"), err("e2", { exams: ["pte"] })], notes: [], today: TODAY };
  const p = computeDashboard({ ...data, exam: "pte" });
  assert.deepEqual([p.due.words, p.due.errors, p.due.sentences], [1, 1, 0]);
  assert.equal(p.vocab.total, 1);
  assert.equal(p.vocab.pending, 1);
  assert.equal(p.errors.open, 1);
  const i = computeDashboard({ ...data, exam: "ielts" });
  assert.deepEqual([i.due.words, i.due.errors], [1, 1]);
  assert.equal(i.vocab.pending, 0);
  assert.deepEqual(recentActivity({ sessions: [] }, TODAY), []);
});
