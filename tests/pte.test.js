// Step P2: PTE Practice (spec 11.5), the PTE Dashboard and its schedule (11.6), the two new stores and the backup format 4.
import test from "node:test";
import assert from "node:assert/strict";
import {
  LOW_PCT, pctFromRaw, pctOfLog, validateLog, validateMock, taskStats, allTaskStats, weakestTask, practicedCount, sessionsThisWeek, sortedMocks, mockSummary,
} from "../js/services/pte-stats.js";
import {
  PTE_SCHEDULE_KEY, normalizePteSettings, validatePteSettings, priorityQueue, buildPteSchedule, taskMinutes, DEFAULT_PTE_SETTINGS,
} from "../js/services/pte-schedule.js";
import { PTE_CODES, pteTask } from "../js/services/pte-taxonomy.js";
import { computeDashboard, recentActivity, ptePart } from "../js/services/dashboard-stats.js";
import { mergeData, validateBackup, BackupError } from "../js/services/merge.js";
import { STORE_NAMES, STORE_DEFS, APP_ID, SCHEMA_VERSION, KEY_FIELD } from "../js/services/schema.js";

const TODAY = "2026-12-09"; // a Wednesday
const stamp = { createdAt: "2026-12-01T08:00:00Z", updatedAt: "2026-12-01T08:00:00Z", deleted: false };
let n = 0;
const log = (task, date, extra = {}) => ({ id: `l${++n}`, task, date, items: 1, scoreRaw: null, scoreMax: null, scorePct: null, durationMin: null, ref: "", note: "", ...stamp, ...extra });
const mock = (date, overall, extra = {}) => ({ id: `m${++n}`, date, overall, L: overall, R: overall, S: overall, W: overall, ref: "", note: "", ...stamp, ...extra });

// ---- Scores ----

test("pctFromRaw rounds to a whole number; pctOfLog prefers the stored % and falls back to raw / max", () => {
  assert.equal(pctFromRaw(3, 4), 75);
  assert.equal(pctFromRaw(2, 3), 67);
  assert.equal(pctFromRaw(1, 3), 33);
  assert.equal(pctFromRaw(0, 5), 0);
  assert.equal(pctOfLog({ scorePct: 82 }), 82);
  assert.equal(pctOfLog({ scoreRaw: 7, scoreMax: 8 }), 88);
  assert.equal(pctOfLog({ scorePct: 50, scoreRaw: 7, scoreMax: 8 }), 50); // the stored value wins
  assert.equal(pctOfLog({ scorePct: 0 }), 0); // 0 % is a score
  assert.equal(pctOfLog({}), null);
  assert.equal(pctOfLog({ scoreRaw: 3, scoreMax: 0 }), null);
});

test("validateLog: raw and max give the %, or just a %; both filled in -> raw / max wins; no score is fine", () => {
  const ok = (input) => { const r = validateLog({ task: "DI", date: "2026-12-08", items: 2, ...input }, TODAY); assert.equal(r.ok, true, JSON.stringify(r.errors)); return r.log; };
  assert.deepEqual(ok({ scoreRaw: "3", scoreMax: "4" }), { task: "DI", date: "2026-12-08", items: 2, scoreRaw: 3, scoreMax: 4, scorePct: 75, durationMin: null, ref: "", note: "" });
  const pctOnly = ok({ scorePct: "64" });
  assert.deepEqual([pctOnly.scoreRaw, pctOnly.scoreMax, pctOnly.scorePct], [null, null, 64]);
  const both = ok({ scoreRaw: 2, scoreMax: 3, scorePct: 10 });
  assert.equal(both.scorePct, 67);
  const none = ok({});
  assert.deepEqual([none.scoreRaw, none.scoreMax, none.scorePct], [null, null, null]);
  assert.equal(ok({ scoreRaw: "3,5", scoreMax: "5" }).scoreRaw, 3.5); // a comma is a decimal point
  assert.equal(ok({ scorePct: "33.34" }).scorePct, 33.3);
});

test("validateLog: every problem is named with its field, in Vietnamese; the ref and note are tidied", () => {
  const bad = (input, field, re) => {
    const r = validateLog({ task: "WE", date: "2026-12-08", items: 1, ...input }, TODAY);
    assert.equal(r.ok, false, JSON.stringify(input));
    const e = r.errors.find((x) => x.field === field);
    assert.ok(e, `${field} in ${JSON.stringify(r.errors)}`);
    assert.match(e.message, re);
  };
  bad({ task: "" }, "task", /Chọn dạng câu/);
  bad({ task: "XX" }, "task", /Chọn dạng câu/);
  bad({ date: "" }, "date", /không hợp lệ/);
  bad({ date: "2026-02-30" }, "date", /không hợp lệ/);
  bad({ date: "2026-12-10" }, "date", /tương lai/);
  bad({ items: 0 }, "items", /số nguyên/);
  bad({ items: "x" }, "items", /số nguyên/);
  bad({ items: 1.5 }, "items", /số nguyên/);
  bad({ scoreRaw: 5 }, "scoreRaw", /Nhập đủ/);
  bad({ scoreMax: 5 }, "scoreRaw", /Nhập đủ/);
  bad({ scoreRaw: 6, scoreMax: 5 }, "scoreRaw", /không được lớn hơn/);
  bad({ scoreRaw: -1, scoreMax: 5 }, "scoreRaw", /từ 0/);
  bad({ scoreRaw: 0, scoreMax: 0 }, "scoreMax", /lớn hơn 0/);
  bad({ scorePct: 101 }, "scorePct", /0 đến 100/);
  bad({ scorePct: "abc" }, "scorePct", /0 đến 100/);
  bad({ durationMin: 601 }, "durationMin", /0 đến 600/);
  bad({ durationMin: 1.5 }, "durationMin", /0 đến 600/);
  const tidy = validateLog({ task: "DI", date: TODAY, items: 1, ref: `  A   B ${"x".repeat(80)}`, note: "  hi   there " }, TODAY).log;
  assert.equal(tidy.ref.length, 40);
  assert.ok(tidy.ref.startsWith("A B xxx"));
  assert.equal(tidy.note, "hi there");
  assert.equal(validateLog({ task: "DI", date: TODAY, items: 1, durationMin: 0 }, TODAY).log.durationMin, 0);
  assert.equal(validateLog({ task: "DI", date: TODAY, items: 1 }, TODAY).ok, true); // today is allowed
});

test("validateMock: date plus Overall, L, R, S, W as whole numbers 10-90; Overall is typed in, not averaged", () => {
  const good = validateMock({ date: "2026-12-05", overall: "66", L: 70, R: 60, S: 80, W: 55, ref: "Mock 3" }, TODAY);
  assert.equal(good.ok, true);
  assert.deepEqual(good.mock, { date: "2026-12-05", ref: "Mock 3", note: "", overall: 66, L: 70, R: 60, S: 80, W: 55 }); // 66, not the mean 66.25
  for (const f of ["overall", "L", "R", "S", "W"]) {
    for (const v of [9, 91, 65.5, "", "x"]) {
      const r = validateMock({ date: "2026-12-05", overall: 60, L: 60, R: 60, S: 60, W: 60, [f]: v }, TODAY);
      assert.equal(r.ok, false, `${f}=${v}`);
      assert.deepEqual(r.errors.map((e) => e.field), [f]);
    }
    assert.equal(validateMock({ date: "2026-12-05", overall: 60, L: 60, R: 60, S: 60, W: 60, [f]: 10 }, TODAY).ok, true);
    assert.equal(validateMock({ date: "2026-12-05", overall: 60, L: 60, R: 60, S: 60, W: 60, [f]: 90 }, TODAY).ok, true);
  }
  assert.match(validateMock({ date: "2026-12-10", overall: 60, L: 60, R: 60, S: 60, W: 60 }, TODAY).errors[0].message, /tương lai/);
  assert.equal(validateMock({ date: "", overall: 60, L: 60, R: 60, S: 60, W: 60 }, TODAY).errors[0].field, "date");
});

// ---- Per type ----

test("taskStats: count, latest, and the average of the latest 5 SCORED logs (needs 2); deleted logs are ignored", () => {
  const logs = [
    log("DI", "2026-11-01", { scorePct: 90 }), // the 6th scored one: not in the average
    log("DI", "2026-11-02", { scorePct: 50 }), log("DI", "2026-11-03", { scorePct: 50 }), log("DI", "2026-11-04", { scorePct: 50 }),
    log("DI", "2026-11-05", { scorePct: 50 }), log("DI", "2026-11-06", { scoreRaw: 1, scoreMax: 2 }), // 50 from raw / max
    log("DI", "2026-11-07"), // no score: counts as a session but not in the average
    log("DI", "2026-11-30", { scorePct: 0, deleted: true }),
    log("RA", "2026-11-02", { scorePct: 70 }),
  ];
  const di = taskStats(logs, "DI");
  assert.equal(di.count, 7);
  assert.equal(di.lastDate, "2026-11-07");
  assert.equal(di.lastPct, null);
  assert.equal(di.scoredCount, 6);
  assert.equal(di.avgPct, 50);
  assert.equal(di.low, true);
  const ra = taskStats(logs, "RA");
  assert.deepEqual([ra.count, ra.scoredCount, ra.avgPct, ra.low, ra.lastPct], [1, 1, null, false, 70]); // one scored log: no average yet
  assert.deepEqual([taskStats(logs, "WE").count, taskStats(logs, "WE").lastDate, taskStats(logs, "WE").low], [0, null, false]);
});

test("LOW_PCT is 60: an average under 60 is low, 60 is not; the latest log may have no score", () => {
  assert.equal(LOW_PCT, 60);
  const two = (a, b) => [log("RS", "2026-11-01", { scorePct: a }), log("RS", "2026-11-02", { scorePct: b })];
  assert.equal(taskStats(two(60, 60), "RS").low, false);
  assert.equal(taskStats(two(59, 60), "RS").low, true); // 59.5
  assert.equal(taskStats(two(59, 60), "RS").avgPct, 60); // shown rounded, judged exactly
  assert.equal(taskStats(two(80, 90), "RS").low, false);
});

test("the average takes the latest 5 by date, not by the order the records were written", () => {
  const logs = [10, 20, 30, 40, 50, 100, 100].map((p, i) => log("SGD", `2026-11-0${i + 1}`, { scorePct: p })).reverse();
  assert.equal(taskStats(logs, "SGD").avgPct, 64); // 30 40 50 100 100
});

test("weakestTask: the lowest average among types with 2+ scored logs; ties go to the type listed first; none -> null", () => {
  const logs = [
    log("RL", "2026-11-01", { scorePct: 40 }), log("RL", "2026-11-02", { scorePct: 60 }), // 50
    log("DI", "2026-11-01", { scorePct: 30 }), log("DI", "2026-11-02", { scorePct: 70 }), // 50 (ties with RL; DI comes first in the list)
    log("WE", "2026-11-01", { scorePct: 10 }), // only one scored log: not considered
  ];
  assert.equal(weakestTask(allTaskStats(logs)), "DI");
  assert.equal(weakestTask(allTaskStats([...logs, log("RA", "2026-11-01", { scorePct: 20 }), log("RA", "2026-11-02", { scorePct: 30 })])), "RA");
  assert.equal(weakestTask(allTaskStats([log("WE", "2026-11-01", { scorePct: 10 })])), null);
  assert.equal(weakestTask(allTaskStats([])), null);
});

test("practicedCount (types, of 22), sessionsThisWeek (days from Monday to today) and the latest mock vs the target", () => {
  const logs = [log("DI", "2026-12-07"), log("DI", "2026-12-07"), log("RA", "2026-12-08"), log("RL", "2026-12-06"), log("RA", "2026-12-09", { deleted: true }), log("XX", "2026-12-09")];
  assert.equal(practicedCount(logs), 3); // DI RA RL (deleted and unknown types do not count)
  assert.equal(sessionsThisWeek(logs, TODAY), 2); // Mon 07 and Tue 08; Sun 06 is last week
  assert.equal(sessionsThisWeek([], TODAY), 0);
  assert.equal(sessionsThisWeek([log("DI", TODAY)], TODAY), 1);
  const mocks = [mock("2026-11-01", 55), mock("2026-12-01", 62), mock("2026-11-20", 58), mock("2026-12-05", 99, { deleted: true })];
  assert.deepEqual(sortedMocks(mocks).map((m) => m.overall), [62, 58, 55]);
  const s = mockSummary(mocks, 65);
  assert.deepEqual([s.latest.overall, s.previous.overall, s.delta, s.target, s.gap, s.reached], [62, 58, 4, 65, 3, false]);
  assert.equal(mockSummary(mocks, 60).reached, true);
  assert.equal(mockSummary(mocks, 60).gap, 0);
  assert.deepEqual([mockSummary([], 65).latest, mockSummary([], 65).delta, mockSummary([], 65).gap], [null, null, null]);
});

// ---- Settings ----

test("PTE schedule settings: key schedule-pte, defaults (target 65, 60 minutes, Mon-Fri), normalising and checking", () => {
  assert.equal(PTE_SCHEDULE_KEY, "schedule-pte");
  assert.deepEqual({ ...DEFAULT_PTE_SETTINGS }, { target: 65, examDate: "", days: [1, 2, 3, 4, 5], minutes: 60 });
  assert.deepEqual(normalizePteSettings(null), { target: 65, examDate: "", days: [1, 2, 3, 4, 5], minutes: 60 });
  assert.deepEqual(normalizePteSettings({ target: 70, examDate: "2027-01-10", days: [3, 1, 3, 9], minutes: 45 }), { target: 70, examDate: "2027-01-10", days: [1, 3], minutes: 45 });
  assert.equal(normalizePteSettings({ target: 5 }).target, 65);
  assert.equal(normalizePteSettings({ target: 95 }).target, 65);
  assert.equal(normalizePteSettings({ examDate: "x", days: [], minutes: 0 }).examDate, "");
  const ok = validatePteSettings({ target: "70", examDate: "2026-12-30", days: [1, 2, 3, 4, 5], minutes: "60" }, TODAY);
  assert.equal(ok.ok, true);
  assert.deepEqual(ok.settings, { target: 70, examDate: "2026-12-30", days: [1, 2, 3, 4, 5], minutes: 60 });
  assert.equal(validatePteSettings({ target: 65, examDate: "", days: [6], minutes: 30 }, TODAY).ok, true); // 30 is the least
  const bad = (input, field, re) => {
    const r = validatePteSettings({ target: 65, examDate: "", days: [1], minutes: 60, ...input }, TODAY);
    assert.equal(r.ok, false);
    assert.match(r.errors.find((e) => e.field === field).message, re);
  };
  bad({ days: [] }, "days", /ít nhất một ngày/);
  bad({ minutes: 29 }, "minutes", /tối thiểu 30/);
  bad({ minutes: "x" }, "minutes", /số nguyên/);
  bad({ minutes: 601 }, "minutes", /tối đa/);
  bad({ target: 9 }, "target", /10 đến 90/);
  bad({ target: 91 }, "target", /10 đến 90/);
  bad({ target: "" }, "target", /10 đến 90/);
  bad({ examDate: "2026-12-08" }, "examDate", /quá khứ/);
  bad({ examDate: "nope" }, "examDate", /không hợp lệ/);
  assert.equal(validatePteSettings({ target: 65, examDate: TODAY, days: [1], minutes: 60 }, TODAY).ok, true); // today is allowed
});

// ---- The plan ----

const highFirst = (codes) => [...codes.filter((c) => pteTask(c).priority === "high"), ...codes.filter((c) => pteTask(c).priority !== "high")];

test("priorityQueue: never practised ('high' priority first, then the list order), then the weakest, then the others, the one practised longest ago first", () => {
  const logs = [
    log("RA", "2026-11-20", { scorePct: 80 }), log("RA", "2026-11-21", { scorePct: 80 }),
    log("DI", "2026-11-10", { scorePct: 40 }), log("DI", "2026-11-11", { scorePct: 50 }), // the weakest (45)
    log("RS", "2026-11-05"), // practised longest ago, no score
    log("WE", "2026-11-15"),
  ];
  const q = priorityQueue(logs);
  assert.equal(q.length, 22);
  const never = PTE_CODES.filter((c) => !["RA", "DI", "RS", "WE"].includes(c));
  assert.deepEqual(q.slice(0, never.length).map((x) => x.task), highFirst(never));
  assert.ok(q.slice(0, never.length).every((x) => x.reason === "never"));
  assert.deepEqual(q.slice(never.length).map((x) => [x.task, x.reason]), [["DI", "weakest"], ["RS", "oldest"], ["WE", "oldest"], ["RA", "oldest"]]);
  assert.equal(q[never.length].avgPct, 45);
  assert.deepEqual(priorityQueue([]).map((x) => x.task), highFirst(PTE_CODES)); // nothing practised: 'high' priority first, each in the list order
});

const base = { target: 65, examDate: "", days: [1, 2, 3, 4, 5], minutes: 60 };

test("a session: Khởi động 15' plus types of 15' (Write Essay 20') until the minutes are used", () => {
  assert.equal(taskMinutes("DI"), 15);
  assert.equal(taskMinutes("WE"), 20);
  const s60 = buildPteSchedule({ settings: base, logs: [], mocks: [], today: TODAY }).todaySession;
  assert.deepEqual(s60.items.map((i) => [i.task, i.minutes]), [["RA", 15], ["RS", 15], ["DI", 15]]);
  assert.deepEqual([s60.warmupMinutes, s60.itemMinutes, s60.totalMinutes, s60.note], [15, 45, 60, ""]);
  const s90 = buildPteSchedule({ settings: { ...base, minutes: 90 }, logs: [], mocks: [], today: TODAY }).todaySession;
  assert.equal(s90.items.length, 5); // 75 minutes of room
  // Write Essay in the queue: 20 + 15 = 35, a third 15 would be 50 > 45
  const logsExceptWe = PTE_CODES.filter((c) => c !== "WE").map((c) => log(c, "2026-11-01"));
  const we = buildPteSchedule({ settings: base, logs: logsExceptWe, mocks: [], today: TODAY }).todaySession;
  assert.deepEqual(we.items.map((i) => [i.task, i.minutes]), [["WE", 20], ["RA", 15]]);
  assert.equal(we.itemMinutes, 35);
  // a session of 30 minutes has room for one 15' type; a Write Essay alone is longer than the room and says so
  const short = buildPteSchedule({ settings: { ...base, minutes: 30 }, logs: logsExceptWe, mocks: [], today: TODAY }).todaySession;
  assert.deepEqual(short.items.map((i) => i.task), ["WE"]);
  assert.equal(short.note, "dài hơn buổi");
  assert.equal(buildPteSchedule({ settings: { ...base, minutes: 30 }, logs: [], mocks: [], today: TODAY }).todaySession.items.length, 1);
});

test("today's session stands still all day: logging today's types ticks them off but does not change the plan", () => {
  const before = [log("RA", "2026-12-01", { scorePct: 50 }), log("RA", "2026-12-02", { scorePct: 40 })];
  const plan = (extra = []) => buildPteSchedule({ settings: base, logs: [...before, ...extra], mocks: [], today: TODAY });
  const p0 = plan();
  const tasks = p0.todaySession.items.map((i) => i.task);
  assert.ok(!tasks.includes("RA") || p0.queue[0].task !== "RA");
  assert.ok(p0.todaySession.items.every((i) => i.done === false));
  const p1 = plan([log(tasks[0], TODAY, { scorePct: 90 })]);
  assert.deepEqual(p1.todaySession.items.map((i) => i.task), tasks); // the same types, in the same order
  assert.deepEqual(p1.todaySession.items.map((i) => i.done), [true, false, false]);
  assert.deepEqual(p1.week.find((d) => d.isToday).state, "today");
  const p2 = plan(tasks.map((t) => log(t, TODAY)));
  assert.deepEqual(p2.todaySession.items.map((i) => i.task), tasks);
  assert.ok(p2.todaySession.items.every((i) => i.done));
  assert.equal(p2.week.find((d) => d.isToday).state, "done");
  // a deleted log does not tick anything
  assert.equal(plan([log(tasks[0], TODAY, { deleted: true })]).todaySession.items[0].done, false);
  // the next day continues with what was not practised today yet
  const next = p0.next.session.items.map((i) => i.task);
  assert.ok(!next.some((t) => tasks.includes(t)));
});

test("a missed session does not pile up: the next study day just takes what is first in line", () => {
  const monday = buildPteSchedule({ settings: base, logs: [], mocks: [], today: "2026-12-07" });
  const friday = buildPteSchedule({ settings: base, logs: [], mocks: [], today: "2026-12-11" }); // nothing was done Monday to Thursday
  assert.deepEqual(friday.todaySession.items.map((i) => i.task), monday.todaySession.items.map((i) => i.task)); // same items: nothing piled up
  assert.deepEqual(friday.week.slice(0, 4).map((d) => d.state), ["missed", "missed", "missed", "missed"]);
  assert.equal(friday.week[4].state, "today");
  assert.deepEqual(friday.week.slice(5).map((d) => d.state), ["off", "off"]); // Saturday and Sunday are not study days
});

test("the days after today go on down the queue and wrap round; weekends and rest days are 'off'", () => {
  const p = buildPteSchedule({ settings: base, logs: [], mocks: [], today: "2026-12-07" }); // Monday
  const tasksOf = (d) => d.session.items.map((i) => i.task);
  assert.deepEqual(tasksOf(p.week[0]), ["RA", "RS", "DI"]);
  assert.deepEqual(tasksOf(p.week[1]), ["RL", "SGD", "RTS"]); // Answer Short Question is 'normal' priority: later
  assert.deepEqual(tasksOf(p.week[2]), ["SWT", "WE"]); // 15 + 20 = 35 and a third would pass the 45 minutes
  assert.deepEqual(p.week.map((d) => d.state), ["today", "planned", "planned", "planned", "planned", "off", "off"]);
  assert.deepEqual(p.next, { date: "2026-12-08", session: p.week[1].session });
  const sunday = buildPteSchedule({ settings: base, logs: [], mocks: [], today: "2026-12-13" });
  assert.equal(sunday.todayIsStudy, false);
  assert.equal(sunday.todaySession, null);
  assert.equal(sunday.next.date, "2026-12-14");
  assert.deepEqual(sunday.next.session.items.map((i) => i.task), ["RA", "RS", "DI"]);
});

test("the exam date: sessions stop the day before it; sessions left count today unless it is done; the exam day is not a study day", () => {
  const settings = { ...base, examDate: "2026-12-11" }; // Friday
  const p = buildPteSchedule({ settings, logs: [], mocks: [], today: TODAY }); // Wednesday
  assert.deepEqual(p.week.map((d) => d.state), ["missed", "missed", "today", "planned", "off", "off", "off"]); // Fri is the exam
  assert.equal(p.progress.hasExam, true);
  assert.equal(p.progress.sessionsLeft, 2); // Wed and Thu
  const done = buildPteSchedule({ settings, logs: p.todaySession.items.map((i) => log(i.task, TODAY)), mocks: [], today: TODAY });
  assert.equal(done.progress.sessionsLeft, 1);
  const eve = buildPteSchedule({ settings, logs: [], mocks: [], today: "2026-12-10" });
  assert.equal(eve.progress.sessionsLeft, 1);
  assert.equal(eve.next, null);
  const examDay = buildPteSchedule({ settings, logs: [], mocks: [], today: "2026-12-11" });
  assert.equal(examDay.todaySession, null);
  assert.equal(examDay.progress.sessionsLeft, 0);
  const none = buildPteSchedule({ settings: base, logs: [], mocks: [], today: TODAY });
  assert.equal(none.progress.hasExam, false);
  assert.equal(none.progress.sessionsLeft, null);
});

test("the 7 days: a tick (done) when the day has a practice log or a mock test; the progress is types practised of 22", () => {
  const logs = [log("DI", "2026-12-07"), log("RA", "2026-12-07"), log("RA", "2026-12-08", { deleted: true })];
  const mocks = [mock("2026-12-08", 60), mock("2026-12-06", 60)];
  const p = buildPteSchedule({ settings: base, logs, mocks, today: TODAY });
  assert.equal(p.week[0].state, "done"); // Monday: two logs
  assert.deepEqual(p.week[0].doneTasks.sort(), ["DI", "RA"]);
  assert.equal(p.week[1].state, "done"); // Tuesday: a mock (its deleted log does not count)
  assert.equal(p.week[1].mockCount, 1);
  assert.deepEqual(p.week[1].doneTasks, []);
  assert.equal(p.week[2].state, "today");
  assert.equal(p.progress.practiced, 2);
  assert.equal(p.progress.total, 22);
  // a rest day with a log is still ticked
  const sat = buildPteSchedule({ settings: base, logs: [log("RS", "2026-12-12")], mocks: [], today: "2026-12-13" });
  assert.equal(sat.week[5].state, "done");
  // a missed day is only a study day without anything
  assert.equal(buildPteSchedule({ settings: { ...base, days: [1, 3] }, logs: [], mocks: [], today: TODAY }).week[1].state, "off");
});

// ---- Dashboard numbers ----

test("Dashboard PTE: what to practise next, the latest mock against the target, types practised and sessions this week", () => {
  const logs = [log("RA", "2026-12-07", { scorePct: 50 }), log("RA", "2026-12-08", { scorePct: 70 }), log("DI", "2026-12-09")];
  const mocks = [mock("2026-12-01", 58), mock("2026-12-05", 62)];
  const d = computeDashboard({ exam: "pte", pteLogs: logs, pteMocks: mocks, pteSettings: { target: 70, days: [1], minutes: 60 }, today: TODAY });
  assert.equal(d.pte.target, 70);
  // the lowest skill of the latest mock (a tie goes to Listening) decides: the first 'high' type that counts for Listening
  assert.deepEqual(d.pte.hero, { task: "RS", label: "Repeat Sentence", reason: "skill", lastDate: null, avgPct: null, skill: "L", mockDate: "2026-12-05" });
  assert.deepEqual([d.pte.mock.latest.overall, d.pte.mock.delta, d.pte.mock.gap, d.pte.mock.reached], [62, 4, 8, false]);
  assert.deepEqual(d.pte.practiced, { done: 2, total: 22, weekSessions: 3 });
  assert.equal(d.pte.hasLogs, true);
  // without settings the target is 65; nothing practised yet: the first type of the list
  const fresh = computeDashboard({ exam: "pte", today: TODAY });
  assert.equal(fresh.pte.target, 65);
  assert.equal(fresh.pte.hero.task, "RA");
  assert.equal(fresh.pte.mock.latest, null);
  assert.deepEqual(fresh.pte.practiced, { done: 0, total: 22, weekSessions: 0 });
  assert.equal(computeDashboard({ today: TODAY }).pte, null); // not the PTE part: nothing
  assert.equal(computeDashboard({ exam: "ielts", pteLogs: logs, today: TODAY }).pte, null);
  assert.equal(ptePart({ logs: [], mocks: [], today: TODAY }).hero.task, "RA");
});

test("Dashboard PTE: the weakest type comes first once nothing is left that was never practised", () => {
  const logs = PTE_CODES.flatMap((c) => [log(c, "2026-11-01", { scorePct: 80 }), log(c, "2026-11-02", { scorePct: 80 })])
    .map((l) => (l.task === "WE" ? { ...l, scorePct: 30 } : l));
  const d = computeDashboard({ exam: "pte", pteLogs: logs, today: TODAY });
  assert.deepEqual([d.pte.hero.task, d.pte.hero.reason, d.pte.hero.avgPct], ["WE", "weakest", 30]);
  assert.equal(d.pte.practiced.done, 22);
});

test("Dashboard PTE: recent activity gathers practice logs, mock tests and PTE warm-ups; Cambridge attempts are not in it", () => {
  const sessions = [
    { id: "s1", date: "2026-12-09", exam: "pte", updatedAt: "2026-12-09T09:00:00Z", deleted: false, warmup: { vocabTotal: 2, vocabCorrect: 1, errorsTotal: 0, errorsCorrect: 0, wrongVocabIds: [] }, ...stamp },
    { id: "s2", date: "2026-12-09", updatedAt: "2026-12-09T10:00:00Z", deleted: false, warmup: { vocabTotal: 9, vocabCorrect: 9, errorsTotal: 0, errorsCorrect: 0, wrongVocabIds: [] }, ...stamp }, // an IELTS one
  ];
  const attempts = [{ id: "a", book: 15, test: 1, skill: "L", band: 7, date: "2026-12-09", ...stamp }];
  const logs = [log("DI", "2026-12-08", { items: 3, scoreRaw: 2, scoreMax: 3, ref: "Mock 1" }), log("RA", "2026-12-07", { deleted: true })];
  const mocks = [mock("2026-12-06", 61, { L: 60, R: 62, S: 64, W: 58, ref: "Pearson 1" })];
  const d = computeDashboard({ exam: "pte", sessions, attempts, pteLogs: logs, pteMocks: mocks, today: TODAY });
  assert.deepEqual(d.activity.map((a) => a.kind), ["warmup", "pte-log", "pte-mock"]);
  assert.equal(d.activity[0].detail, "nhớ 1/2 từ");
  assert.equal(d.activity[1].title, "Describe Image · 3 câu");
  assert.equal(d.activity[1].detail, "điểm 67% · Mock 1");
  assert.equal(d.activity[1].href, "#/pte?task=DI");
  assert.equal(d.activity[2].title, "Thi thử · Overall 61");
  assert.equal(d.activity[2].detail, "L 60 · R 62 · S 64 · W 58 · Pearson 1");
  assert.ok(!d.activity.some((a) => a.kind === "attempt"));
  // the IELTS Dashboard does not show PTE logs
  const ielts = computeDashboard({ exam: "ielts", sessions, attempts, pteLogs: logs, pteMocks: mocks, today: TODAY });
  assert.ok(ielts.activity.every((a) => !a.kind.startsWith("pte")));
  assert.ok(ielts.activity.some((a) => a.kind === "attempt"));
  assert.deepEqual(recentActivity({ pteLogs: logs, pteMocks: mocks }, TODAY).map((a) => a.kind), ["pte-log", "pte-mock"]);
});

// ---- Stores and backup format 4 ----

const empty = () => Object.fromEntries(STORE_NAMES.map((s) => [s, []]));
const file = (d, over = {}) => ({ app: APP_ID, schemaVersion: SCHEMA_VERSION, exportedAt: "2026-12-09T00:00:00Z", data: d, ...over });
const NOW = Date.parse("2026-12-09T00:00:00Z");

test("two new data stores: pte_logs (idx task, date) and pte_mocks (idx date), keyed by id; schema 4", () => {
  assert.equal(SCHEMA_VERSION, 4);
  assert.equal(STORE_NAMES.length, 13);
  assert.deepEqual(STORE_DEFS.pte_logs.indexes.map((i) => i.name), ["task", "date"]);
  assert.deepEqual(STORE_DEFS.pte_mocks.indexes.map((i) => i.name), ["date"]);
  assert.ok([...STORE_DEFS.pte_logs.indexes, ...STORE_DEFS.pte_mocks.indexes].every((i) => !i.unique && !i.multiEntry));
  assert.equal(KEY_FIELD.pte_logs, "id");
  assert.equal(KEY_FIELD.pte_mocks, "id");
});

test("backup schema 1 to 3 files still read: the PTE stores are simply empty", () => {
  for (const v of [1, 2, 3]) {
    const out = validateBackup(file({ vocab: [], settings: [] }, { schemaVersion: v }));
    assert.deepEqual(out.pte_logs, []);
    assert.deepEqual(out.pte_mocks, []);
    assert.equal(Object.keys(out).length, 13);
  }
  // a schema 3 file with data in the older stores restores in full next to PTE records already on this device
  const old = file({ attempts: [{ id: "a1", book: 15, test: 1, skill: "L", band: 7, date: "2026-11-01", ...stamp }] }, { schemaVersion: 3 });
  const merged = mergeData({ ...empty(), pte_logs: [log("DI", "2026-12-08")] }, validateBackup(old), { now: NOW });
  assert.equal(merged.attempts.length, 1);
  assert.equal(merged.pte_logs.length, 1);
});

test("a schema 4 file with PTE records validates and keeps them; a schema 5 file says it is newer than this app", () => {
  const data = { ...empty(), pte_logs: [log("DI", "2026-12-08", { scorePct: 70 })], pte_mocks: [mock("2026-12-05", 60)], settings: [{ key: "schedule-pte", target: 70, days: [1, 2], minutes: 60, examDate: "", ...stamp }] };
  const out = validateBackup(file(data));
  assert.equal(out.pte_logs[0].scorePct, 70);
  assert.equal(out.pte_mocks[0].overall, 60);
  assert.equal(out.settings[0].key, "schedule-pte");
  assert.throws(() => validateBackup(file(data, { schemaVersion: 5 })), (e) => e instanceof BackupError && /mới hơn app này/.test(e.message) && /Tải lại trang 2–3 lần/.test(e.message));
  assert.throws(() => validateBackup(file({ ...empty(), pte_logs: [{ task: "DI" }] })), /thiếu id/);
  assert.throws(() => validateBackup(file({ ...empty(), pte_mocks: "x" })), /không hợp lệ/);
});

test("merging two devices: PTE records join by id, the newer updatedAt wins, a tombstone wins when it is newer", () => {
  const a = log("DI", "2026-12-08", { id: "same", scorePct: 50, updatedAt: "2026-12-08T10:00:00Z" });
  const aNew = { ...a, scorePct: 80, updatedAt: "2026-12-09T08:00:00Z" };
  const only = log("RA", "2026-12-07");
  const out = mergeData({ ...empty(), pte_logs: [a], pte_mocks: [mock("2026-12-01", 55, { id: "m-same", updatedAt: "2026-12-02T00:00:00Z" })] },
    { ...empty(), pte_logs: [aNew, only], pte_mocks: [mock("2026-12-01", 55, { id: "m-same", deleted: true, updatedAt: "2026-12-03T00:00:00Z" })] }, { now: NOW });
  assert.deepEqual(out.pte_logs.map((l) => [l.id, l.scorePct]).sort(), [[only.id, null], ["same", 80]]);
  assert.equal(out.pte_mocks.length, 1);
  assert.equal(out.pte_mocks[0].deleted, true);
  const older = mergeData({ ...empty(), pte_logs: [aNew] }, { ...empty(), pte_logs: [a] }, { now: NOW });
  assert.equal(older.pte_logs[0].scorePct, 80); // the local one is newer: kept
});
