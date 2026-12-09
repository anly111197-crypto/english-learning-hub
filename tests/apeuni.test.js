// Step P2b: the PTE part as a notebook beside APEUni (spec 11.10): error groups per part, skills and priority of each question
// type, "Luyện tiếp" and the plan following the weakest skill of the latest mock, the reference box "APEUni #".
import test from "node:test";
import assert from "node:assert/strict";
import { ERROR_TYPES, errorTypesFor, errorTypesWith, errorTypeLabel, sentenceSectionName } from "../js/services/taxonomy.js";
import { normalizeType, summarizeErrors } from "../js/services/errors.js";
import { parseEnrichResult, AiFormatError, ERROR_TYPE_SLUGS } from "../js/ai/schema.js";
import { buildErrorEnrichPrompt, buildPrompt, buildAnalysisPrompt } from "../js/ai/prompts.js";
import { PTE_TASKS, PTE_CODES, PTE_SKILLS, HIGH_PRIORITY, pteTask } from "../js/services/pte-taxonomy.js";
import { lowestSkill, mockSummary } from "../js/services/pte-stats.js";
import { priorityQueue, buildPteSchedule } from "../js/services/pte-schedule.js";
import { ptePart } from "../js/services/dashboard-stats.js";
import { refPrefix, DEFAULT_PTE_REF, pickDefaultSource } from "../js/services/capture-source.js";

const PTE_GROUPS = ["listening-mishear", "pronunciation-fluency", "blank-collocation"];
const stamp = { createdAt: "2026-12-01T08:00:00Z", updatedAt: "2026-12-01T08:00:00Z", deleted: false };
let n = 0;
const log = (task, date, extra = {}) => ({ id: `l${++n}`, task, date, items: 1, scoreRaw: null, scoreMax: null, scorePct: null, durationMin: null, ref: "", note: "", ...stamp, ...extra });
const mock = (date, scores, extra = {}) => ({ id: `m${++n}`, date, overall: 60, L: 60, R: 60, S: 60, W: 60, ref: "", note: "", ...scores, ...stamp, ...extra });

// ---- Error groups ----

test("ERROR_TYPES: the 10 groups of both parts, then 3 that carry exam 'pte' (names in Vietnamese)", () => {
  assert.equal(ERROR_TYPES.length, 13);
  assert.ok(ERROR_TYPES.slice(0, 10).every((t) => !("exam" in t)));
  assert.deepEqual(ERROR_TYPES.slice(10).map((t) => [t.slug, t.label, t.exam]), [
    ["listening-mishear", "Nghe nhầm từ", "pte"], ["pronunciation-fluency", "Phát âm / Trôi chảy", "pte"], ["blank-collocation", "Collocation điền chỗ trống", "pte"],
  ]);
  assert.equal(new Set(ERROR_TYPES.map((t) => t.slug)).size, 13);
  assert.ok(ERROR_TYPES.some((t) => t.slug === "punctuation-spelling" && !t.exam)); // spelling stays one shared group
});

test("errorTypesFor: IELTS offers the 10 groups, PTE all 13; errorTypeLabel names every group in any part", () => {
  assert.equal(errorTypesFor("ielts").length, 10);
  assert.ok(errorTypesFor("ielts").every((t) => !PTE_GROUPS.includes(t.slug)));
  assert.equal(errorTypesFor("pte").length, 13);
  assert.deepEqual(errorTypesFor("pte").slice(10).map((t) => t.slug), PTE_GROUPS);
  assert.equal(errorTypesFor(undefined).length, 10);
  for (const t of ERROR_TYPES) assert.equal(errorTypeLabel(t.slug), t.label); // a PTE group has its name in the IELTS part too
  assert.equal(errorTypeLabel("listening-mishear"), "Nghe nhầm từ");
  assert.equal(errorTypeLabel("nope"), "Chưa rõ nhóm");
});

test("errorTypesWith: an error that already has a group outside the part's list keeps it in the picker", () => {
  assert.equal(errorTypesWith("ielts", "articles").length, 10);
  const withPte = errorTypesWith("ielts", "listening-mishear");
  assert.equal(withPte.length, 11);
  assert.equal(withPte.at(-1).slug, "listening-mishear");
  assert.equal(errorTypesWith("pte", "listening-mishear").length, 13);
  assert.equal(errorTypesWith("ielts", "").length, 10);
  assert.equal(errorTypesWith("ielts", "unknown").length, 10);
});

test("a PTE group is a valid group everywhere: normalizeType keeps it and the counts include it", () => {
  assert.equal(normalizeType("blank-collocation"), "blank-collocation");
  assert.equal(normalizeType("nope"), "");
  const err = (id, type) => ({ id, type, status: "new", occurrences: 1, ...stamp });
  const s = summarizeErrors([err("a", "listening-mishear"), err("b", "listening-mishear"), err("c", "articles")], [], "2026-12-09");
  assert.equal(s.byType["listening-mishear"], 2);
  assert.deepEqual([s.top.slug, s.top.label, s.top.count], ["listening-mishear", "Nghe nhầm từ", 2]);
  assert.equal(s.typesUsed, 2);
});

// ---- Claude: the answer is checked against every group, the prompt offers the part's own ----

const answer = (type, signature) => JSON.stringify({ schemaVersion: 1, task: "error_enrich", items: [{ id: "e1", type, signature, corrected: "ok.", explanationVi: "vì sao", correctExample: "ex." }] });

test("error_enrich: a PTE group is accepted (signature starting with it); an unknown one is refused with a Vietnamese message", () => {
  for (const g of PTE_GROUPS) {
    const res = parseEnrichResult("error_enrich", answer(g, `${g}:homophone`), ["e1"]);
    assert.equal(res.items[0].type, g);
    assert.equal(res.items[0].signature, `${g}:homophone`);
  }
  assert.throws(() => parseEnrichResult("error_enrich", answer("listening-mishear", "articles:x"), ["e1"]), (e) => e instanceof AiFormatError && /phải bắt đầu bằng "listening-mishear:"/.test(e.message));
  assert.throws(() => parseEnrichResult("error_enrich", answer("grammar", "grammar:x"), ["e1"]), (e) => e instanceof AiFormatError && /không thuộc các nhóm lỗi/.test(e.message));
  assert.equal(ERROR_TYPE_SLUGS.length, 13);
  assert.ok(PTE_GROUPS.every((g) => ERROR_TYPE_SLUGS.includes(g)));
});

test("error_enrich prompt: PTE sends the 13 groups, IELTS (and no part given) the 10; the analysis prompt keeps the 10", () => {
  const items = [{ id: "e1", original: "They bought a new heard of cattle." }];
  const typeLine = (prompt) => prompt.split("\n").find((l) => l.startsWith('- "type": one of'));
  const pte = typeLine(buildErrorEnrichPrompt(items, [], "pte"));
  assert.equal(pte.replace(/\.$/, "").split(": one of ")[1].split(", ").length, 13);
  assert.ok(PTE_GROUPS.every((g) => pte.includes(g)));
  for (const prompt of [buildErrorEnrichPrompt(items, [], "ielts"), buildErrorEnrichPrompt(items), buildPrompt("error_enrich", { items })]) {
    assert.equal(typeLine(prompt).replace(/\.$/, "").split(": one of ")[1].split(", ").length, 10);
    assert.ok(PTE_GROUPS.every((g) => !prompt.includes(g)));
  }
  assert.ok(PTE_GROUPS.every((g) => buildPrompt("error_enrich", { items, exam: "pte" }).includes(g)));
  const analysis = buildAnalysisPrompt("writing_task2", { questionText: "q", text: "some text", wordCount: 2, taskType: "Opinion (agree / disagree)", signatures: [] });
  assert.ok(PTE_GROUPS.every((g) => !analysis.includes(g)));
});

// ---- Skills and priority of the 22 types ----

test("skills of each question type, exactly as in the table of spec 11.10", () => {
  const table = {
    RA: "S", RS: "LS", DI: "S", RL: "LS", ASQ: "L", SGD: "LS", RTS: "S", SWT: "RW", WE: "W",
    RFIB: "R", RMCM: "R", ROP: "R", RFIBD: "R", RMCS: "R", SST: "LW", LMCM: "L", LMCS: "L", LFIB: "L", SMW: "L", HCS: "LR", HIW: "LR", WFD: "LW",
  };
  assert.deepEqual(PTE_SKILLS, ["L", "R", "S", "W"]);
  assert.equal(Object.keys(table).length, 22);
  for (const t of PTE_TASKS) assert.equal(t.skills.join(""), table[t.code], t.code);
  assert.ok(PTE_TASKS.every((t) => t.skills.length >= 1 && t.skills.every((k) => PTE_SKILLS.includes(k))));
  // every skill has types that count for it
  for (const k of PTE_SKILLS) assert.ok(PTE_TASKS.filter((t) => t.skills.includes(k)).length >= 4, k);
});

test("priority: exactly the 13 types of the list are 'high', the other 9 'normal'", () => {
  assert.deepEqual([...HIGH_PRIORITY].sort(), ["DI", "HIW", "LFIB", "RA", "RFIB", "RL", "RS", "RTS", "SGD", "SST", "SWT", "WE", "WFD"]);
  assert.equal(PTE_TASKS.filter((t) => t.priority === "high").length, 13);
  assert.deepEqual(PTE_TASKS.filter((t) => t.priority === "normal").map((t) => t.code), ["ASQ", "RMCM", "ROP", "RFIBD", "RMCS", "LMCM", "HCS", "LMCS", "SMW"]);
  assert.equal(pteTask("WFD").priority, "high");
  assert.equal(pteTask("ASQ").priority, "normal");
});

// ---- The weakest skill of a mock ----

test("lowestSkill: the lowest of L, R, S, W; a tie goes to the skill that comes first; mockSummary lists the skills under the target", () => {
  assert.deepEqual(lowestSkill(mock("2026-12-05", { L: 70, R: 60, S: 80, W: 55 })), { skill: "W", score: 55 });
  assert.deepEqual(lowestSkill(mock("2026-12-05", { L: 60, R: 60, S: 60, W: 60 })), { skill: "L", score: 60 });
  assert.deepEqual(lowestSkill(mock("2026-12-05", { L: 70, R: 50, S: 50, W: 80 })), { skill: "R", score: 50 });
  assert.equal(lowestSkill(null), null);
  assert.equal(lowestSkill({}), null);
  const s = mockSummary([mock("2026-12-05", { overall: 66, L: 70, R: 60, S: 80, W: 55 })], 70);
  assert.deepEqual(s.lowSkills, ["R", "W"]); // 70 is not under 70
  assert.deepEqual(s.lowest, { skill: "W", score: 55 });
  assert.deepEqual(mockSummary([mock("2026-12-05", { L: 90, R: 90, S: 90, W: 90 })], 65).lowSkills, []);
  assert.deepEqual(mockSummary([], 65).lowSkills, []);
  assert.equal(mockSummary([], 65).lowest, null);
});

// ---- "Luyện tiếp" and the queue of the plan ----

const highFirst = (codes) => [...codes.filter((c) => pteTask(c).priority === "high"), ...codes.filter((c) => pteTask(c).priority !== "high")];

test("priorityQueue without a mock is the P2 rule: never practised ('high' first), the weakest, the others by age", () => {
  const q = priorityQueue([log("RA", "2026-11-01", { scorePct: 40 }), log("RA", "2026-11-02", { scorePct: 50 }), log("DI", "2026-10-01")], []);
  assert.equal(q.length, 22);
  assert.equal(new Set(q.map((x) => x.task)).size, 22);
  const never = PTE_CODES.filter((c) => c !== "RA" && c !== "DI");
  assert.deepEqual(q.slice(0, 20).map((x) => x.task), highFirst(never));
  assert.deepEqual(q.slice(20).map((x) => [x.task, x.reason]), [["RA", "weakest"], ["DI", "oldest"]]);
  assert.ok(q.every((x) => x.reason !== "skill"));
  assert.deepEqual(priorityQueue([], []).map((x) => x.task), highFirst(PTE_CODES));
  assert.deepEqual(priorityQueue([]).map((x) => x.task), highFirst(PTE_CODES)); // no mocks argument
});

test("priorityQueue with a mock: the types that count for the LOWEST skill of the latest mock come first, 'high' priority first", () => {
  const w = priorityQueue([], [mock("2026-12-05", { L: 70, R: 60, S: 80, W: 55 })]);
  assert.deepEqual(w.slice(0, 4).map((x) => x.task), ["SWT", "WE", "SST", "WFD"]); // Writing: all 'high'
  assert.ok(w.slice(0, 4).every((x) => x.reason === "skill" && x.skill === "W" && x.mockDate === "2026-12-05"));
  assert.ok(w.slice(4).every((x) => x.reason !== "skill"));
  assert.equal(w.length, 22);
  assert.equal(new Set(w.map((x) => x.task)).size, 22);
  // Reading has 'normal' types too: they go after the 'high' ones
  const r = priorityQueue([], [mock("2026-12-05", { L: 70, R: 40, S: 80, W: 75 })]);
  assert.deepEqual(r.filter((x) => x.reason === "skill").map((x) => x.task), ["SWT", "RFIB", "HIW", "RMCM", "ROP", "RFIBD", "RMCS", "HCS"]);
  // Listening (a tie of all four goes to Listening): RS RL SGD SST LFIB HIW WFD, then the 'normal' ones
  const l = priorityQueue([], [mock("2026-12-05", {})]);
  assert.deepEqual(l.filter((x) => x.reason === "skill").map((x) => x.task), ["RS", "RL", "SGD", "SST", "LFIB", "HIW", "WFD", "ASQ", "LMCM", "HCS", "LMCS", "SMW"]);
  assert.ok(l.filter((x) => x.reason === "skill").every((x) => x.skill === "L"));
});

test("priorityQueue with a mock: only the LATEST mock counts; inside the group the P2 order (never, weakest, oldest) is kept; the rest follows the P2 rule", () => {
  const mocks = [mock("2026-11-01", { L: 40, R: 70, S: 70, W: 70 }), mock("2026-12-05", { L: 70, R: 70, S: 50, W: 70 }), mock("2026-12-06", { overall: 1, L: 99, R: 99, S: 99, W: 99 }, { deleted: true })];
  const logs = [log("RA", "2026-11-20"), log("RA", "2026-11-21")];
  const q = priorityQueue(logs, mocks);
  assert.equal(q[0].skill, "S"); // the 05/12 mock (the deleted one is ignored): Speaking is lowest
  // Speaking types: the never-practised ones in 'high' order first, then Read Aloud (practised) at the end of the group
  assert.deepEqual(q.filter((x) => x.reason === "skill").map((x) => x.task), ["RS", "DI", "RL", "SGD", "RTS", "RA"]);
  assert.ok(q.filter((x) => x.reason !== "skill").every((x) => !pteTask(x.task).skills.includes("S")));
});

test("the plan follows the queue: with Writing lowest, today's session is Summarize Written Text and Write Essay (15' + 20')", () => {
  const settings = { target: 65, examDate: "", days: [1, 2, 3, 4, 5], minutes: 60 };
  const p = buildPteSchedule({ settings, logs: [], mocks: [mock("2026-12-05", { L: 70, R: 60, S: 80, W: 55 })], today: "2026-12-09" });
  assert.deepEqual(p.todaySession.items.map((i) => [i.task, i.minutes, i.reason]), [["SWT", 15, "skill"], ["WE", 20, "skill"]]);
  assert.equal(p.todaySession.itemMinutes, 35);
  // the next days go on down the queue: Summarize Spoken Text, Write from Dictation, then the rest
  assert.deepEqual(p.next.session.items.map((i) => i.task), ["SST", "WFD", "RA"]);
  // without a mock it is the P2 plan
  const plain = buildPteSchedule({ settings, logs: [], mocks: [], today: "2026-12-09" });
  assert.deepEqual(plain.todaySession.items.map((i) => i.task), ["RA", "RS", "DI"]);
  // a log written today only ticks its type off
  const done = buildPteSchedule({ settings, logs: [log("SWT", "2026-12-09")], mocks: [mock("2026-12-05", { L: 70, R: 60, S: 80, W: 55 })], today: "2026-12-09" });
  assert.deepEqual(done.todaySession.items.map((i) => [i.task, i.done]), [["SWT", true], ["WE", false]]);
});

test("Dashboard 'Luyện tiếp': the reason is the skill of the latest mock, else the P2 reasons", () => {
  const withMock = ptePart({ logs: [], mocks: [mock("2026-12-12", { L: 50, R: 70, S: 70, W: 70 })], today: "2026-12-13" });
  assert.deepEqual([withMock.hero.task, withMock.hero.reason, withMock.hero.skill, withMock.hero.mockDate], ["RS", "skill", "L", "2026-12-12"]);
  assert.equal(withMock.hero.label, "Repeat Sentence");
  assert.deepEqual(withMock.mock.lowSkills, ["L"]);
  const without = ptePart({ logs: [], mocks: [], today: "2026-12-13" });
  assert.deepEqual([without.hero.task, without.hero.reason, without.hero.skill, without.hero.mockDate], ["RA", "never", null, null]);
  // a target of its own: the skills under it are marked
  assert.deepEqual(ptePart({ logs: [], mocks: [mock("2026-12-12", { L: 50, R: 70, S: 70, W: 70 })], settings: { target: 75 }, today: "2026-12-13" }).mock.lowSkills, ["L", "R", "S", "W"]);
});

// ---- The reference box of Ghi nhanh ----

test("refPrefix: 'APEUni #1234' -> 'APEUni #'; a reference without '#number' stays; nothing -> the default", () => {
  assert.equal(DEFAULT_PTE_REF, "APEUni #");
  assert.equal(refPrefix("APEUni #1234"), "APEUni #");
  assert.equal(refPrefix("  APEUni #7 "), "APEUni #");
  assert.equal(refPrefix("Mock 3"), "Mock 3");
  assert.equal(refPrefix("APEUni #"), "APEUni #");
  assert.equal(refPrefix("Pearson #12"), "Pearson #");
  assert.equal(refPrefix(""), "APEUni #");
  assert.equal(refPrefix(null), "APEUni #");
  assert.equal(refPrefix("APEUni 55"), "APEUni 55"); // no '#': not a question number
});

test("pickDefaultSource (PTE): the previous question type with the PREFIX of its reference, within 3 hours; nothing before the first save", () => {
  const now = Date.parse("2026-12-09T12:00:00Z");
  const last = { source: { exam: "pte", task: "WFD", ref: "APEUni #1234" }, at: now - 30 * 60 * 1000 };
  assert.deepEqual(pickDefaultSource({ exam: "pte", last, now }), { exam: "pte", task: "WFD", ref: "APEUni #" });
  assert.deepEqual(pickDefaultSource({ exam: "pte", last: { ...last, source: { exam: "pte", task: "DI", ref: "Mock 3" } }, now }), { exam: "pte", task: "DI", ref: "Mock 3" });
  assert.deepEqual(pickDefaultSource({ exam: "pte", last: { ...last, source: { exam: "pte", task: "RA", ref: "" } }, now }), { exam: "pte", task: "RA", ref: "APEUni #" });
  assert.equal(pickDefaultSource({ exam: "pte", last: { ...last, at: now - 4 * 60 * 60 * 1000 }, now }), null);
  assert.equal(pickDefaultSource({ exam: "pte", last: null, now }), null); // the form itself fills "APEUni #" in
  assert.deepEqual(pickDefaultSource({ last: { source: { book: 15, test: 2, skill: "R", part: 1 }, at: now - 1000 }, now }), { book: 15, test: 2, skill: "R", part: 1 }); // IELTS unchanged
});

test("the sentence bank is 'Template & câu hay' in the PTE part and 'Câu hay' in IELTS", () => {
  assert.equal(sentenceSectionName("pte"), "Template & câu hay");
  assert.equal(sentenceSectionName("ielts"), "Câu hay");
  assert.equal(sentenceSectionName(undefined), "Câu hay");
});

test("today's session stands still when a mock test is written today; a mock of an earlier day does change it", () => {
  const settings = { target: 65, examDate: "", days: [1, 2, 3, 4, 5], minutes: 60 };
  const today = "2026-12-09";
  const items = (mocks) => buildPteSchedule({ settings, logs: [], mocks, today }).todaySession.items.map((i) => i.task);
  assert.deepEqual(items([]), ["RA", "RS", "DI"]);
  assert.deepEqual(items([mock(today, { L: 70, R: 60, S: 80, W: 55 })]), ["RA", "RS", "DI"]); // a mock of today: the plan did not move
  assert.deepEqual(items([mock("2026-12-08", { L: 70, R: 60, S: 80, W: 55 })]), ["SWT", "WE"]); // yesterday's mock: Writing first
  // the older mock decides while a newer one is only from today
  assert.deepEqual(items([mock("2026-12-08", { L: 70, R: 60, S: 80, W: 55 }), mock(today, { L: 50, R: 70, S: 70, W: 70 })]), ["SWT", "WE"]);
  // the hero ("Luyện tiếp") is not the fixed plan: it uses every mock
  assert.equal(ptePart({ logs: [], mocks: [mock(today, { L: 50, R: 70, S: 70, W: 70 })], today }).hero.skill, "L");
});
