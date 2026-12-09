// Study schedule of the PTE part (step P2, spec 11.6). Pure functions. Like the IELTS schedule, the plan is COMPUTED from the
// settings and the practice logs every time it is shown and never stored day by day, so two devices cannot disagree about it.
//   - Today's session comes from the logs BEFORE today, so it stays put all day long while the items are ticked off.
//   - A session that was missed does not pile up: what was not practised is simply still first in line tomorrow.
import { PTE_CODES, pteTask } from "./pte-taxonomy.js";
import { addDays } from "./leitner.js";
import { WARMUP_MINUTES, MIN_SESSION_MINUTES, MAX_SESSION_MINUTES, WEEKDAY_LABELS, isIsoDate, isoWeekday, mondayOf } from "./schedule.js";
import { allTaskStats, weakestTask, practicedCount, sortedMocks, lowestSkill, TARGET_MIN, TARGET_MAX } from "./pte-stats.js";

export const PTE_SCHEDULE_KEY = "schedule-pte";
export const PTE_DEFAULT_TARGET = 65;
export const TASK_MINUTES = 15;
export const TASK_MINUTES_WE = 20; // Write Essay takes 20 minutes
export const taskMinutes = (code) => (code === "WE" ? TASK_MINUTES_WE : TASK_MINUTES);

export const DEFAULT_PTE_SETTINGS = Object.freeze({ target: PTE_DEFAULT_TARGET, examDate: "", days: [1, 2, 3, 4, 5], minutes: 60 });

const cleanDays = (days) => (Array.isArray(days) ? [...new Set(days.map(Number).filter((n) => Number.isInteger(n) && n >= 1 && n <= 7))].sort((a, b) => a - b) : []);

// A stored record (or nothing) -> clean settings. Bad or missing fields fall back to the default.
export function normalizePteSettings(raw) {
  const r = raw && typeof raw === "object" ? raw : {};
  const days = cleanDays(r.days);
  return {
    target: Number.isInteger(r.target) && r.target >= TARGET_MIN && r.target <= TARGET_MAX ? r.target : PTE_DEFAULT_TARGET,
    examDate: isIsoDate(r.examDate) ? r.examDate : "",
    days: days.length ? days : [...DEFAULT_PTE_SETTINGS.days],
    minutes: Number.isInteger(r.minutes) && r.minutes >= 1 && r.minutes <= MAX_SESSION_MINUTES ? r.minutes : DEFAULT_PTE_SETTINGS.minutes,
  };
}

// What the dialog sends -> { ok, errors: [{ field, message }], settings }. Nothing is saved when it is not ok.
export function validatePteSettings(input, today) {
  const i = input ?? {};
  const errors = [];
  const days = cleanDays(i.days);
  if (days.length === 0) errors.push({ field: "days", message: "Chọn ít nhất một ngày học trong tuần." });

  const num = (v) => (v === "" || v === null || v === undefined ? NaN : Number(typeof v === "string" ? v.trim() : v));
  const minutes = num(i.minutes);
  if (!Number.isInteger(minutes)) errors.push({ field: "minutes", message: "Số phút mỗi buổi phải là số nguyên." });
  else if (minutes < MIN_SESSION_MINUTES) errors.push({ field: "minutes", message: `Mỗi buổi tối thiểu ${MIN_SESSION_MINUTES} phút (đã gồm ${WARMUP_MINUTES} phút khởi động).` });
  else if (minutes > MAX_SESSION_MINUTES) errors.push({ field: "minutes", message: `Mỗi buổi tối đa ${MAX_SESSION_MINUTES} phút.` });

  const target = num(i.target);
  if (!Number.isInteger(target) || target < TARGET_MIN || target > TARGET_MAX) errors.push({ field: "target", message: `Mục tiêu phải là số nguyên từ ${TARGET_MIN} đến ${TARGET_MAX}.` });

  const examDate = typeof i.examDate === "string" ? i.examDate.trim() : "";
  if (examDate !== "") {
    if (!isIsoDate(examDate)) errors.push({ field: "examDate", message: "Ngày thi không hợp lệ." });
    else if (examDate < today) errors.push({ field: "examDate", message: "Ngày thi đã ở trong quá khứ. Chọn ngày từ hôm nay trở đi, hoặc để trống." });
  }
  return {
    ok: errors.length === 0, errors,
    settings: {
      target: Number.isInteger(target) ? target : PTE_DEFAULT_TARGET, examDate,
      days, minutes: Number.isInteger(minutes) ? minutes : DEFAULT_PTE_SETTINGS.minutes,
    },
  };
}

// ---- What to practise next ----

// "high" priority types before "normal" ones, otherwise the order stays as it was.
const highFirst = (rows) => [...rows].sort((a, b) => Number(pteTask(b.task).priority === "high") - Number(pteTask(a.task).priority === "high"));

// The 22 types in the order to practise them, from the logs before today:
//   0. (when there is a mock test) the types that count for the LOWEST skill of the latest mock, "high" priority first,
//   1. never practised ("high" priority first, then the order of the list), 2. the weakest type (lowest recent average, needs
//   2 scored logs), 3. the others, the one practised longest ago first.
// Returns [{ task, reason: "skill" | "never" | "weakest" | "oldest", lastDate, avgPct, skill?, mockDate? }].
export function priorityQueue(logs, mocks = []) {
  const base = logQueue(logs);
  const latest = sortedMocks(mocks)[0];
  const low = latest ? lowestSkill(latest) : null;
  if (!low) return base;
  const counts = (row) => pteTask(row.task).skills.includes(low.skill);
  const group = highFirst(base.filter(counts)).map((row) => ({ ...row, reason: "skill", skill: low.skill, mockDate: latest.date }));
  return [...group, ...base.filter((row) => !counts(row))];
}

function logQueue(logs) {
  const stats = allTaskStats(logs);
  const order = (code) => PTE_CODES.indexOf(code);
  const never = PTE_CODES.filter((c) => stats.get(c).count === 0);
  const weakest = weakestTask(stats);
  const rest = PTE_CODES.filter((c) => stats.get(c).count > 0 && c !== weakest)
    .sort((a, b) => String(stats.get(a).lastDate).localeCompare(String(stats.get(b).lastDate)) || order(a) - order(b));
  const row = (task, reason) => ({ task, reason, lastDate: stats.get(task).lastDate, avgPct: stats.get(task).avgPct });
  return [...highFirst(never.map((c) => row(c, "never"))), ...(weakest ? [row(weakest, "weakest")] : []), ...rest.map((c) => row(c, "oldest"))];
}

// One session from position `at` of the (cycling) queue: tasks follow each other until the minutes are used up. A session always
// holds at least one type, even when that type is longer than the room (the note says so).
function packSession(queue, at, minutes) {
  const room = minutes - WARMUP_MINUTES;
  const items = [];
  let used = 0;
  let i = at;
  while (items.length < queue.length) {
    const q = queue[i % queue.length];
    const m = taskMinutes(q.task);
    if (items.length && used + m > room) break;
    items.push({ task: q.task, minutes: m, reason: q.reason });
    used += m;
    i++;
  }
  const note = used > room ? "dài hơn buổi" : "";
  return { session: { items, warmupMinutes: WARMUP_MINUTES, itemMinutes: used, totalMinutes: WARMUP_MINUTES + used, note }, next: i };
}

const dayOf = (row) => String(row.date ?? "");

// settings: stored record or clean settings; logs / mocks: every record (deleted ones are ignored); today: "YYYY-MM-DD".
// Returns { settings, todayIsStudy, todaySession, next, week, progress, queue }.
export function buildPteSchedule({ settings: rawSettings, logs = [], mocks = [], today }) {
  const settings = normalizePteSettings(rawSettings);
  const liveLogs = logs.filter((l) => l && !l.deleted);
  const liveMocks = mocks.filter((m) => m && !m.deleted);
  const isStudy = (iso) => settings.days.includes(isoWeekday(iso));
  const last = settings.examDate ? addDays(settings.examDate, -1) : null; // the exam day itself is not a study day
  const inRange = (iso) => iso >= today && (last === null || iso <= last);

  // Like the logs, only the mock tests dated BEFORE today decide the queue: a mock written today must not move today's session.
  const queue = priorityQueue(liveLogs.filter((l) => dayOf(l) < today), liveMocks.filter((m) => dayOf(m) < today));

  // Sessions of the study days from today until the end of this week, and one more to find "the next one".
  const monday = mondayOf(today);
  const weekEnd = addDays(monday, 6);
  const planned = new Map(); // date -> session
  let at = 0;
  let nextDate = null;
  for (let d = today, guard = 0; guard++ < 800; d = addDays(d, 1)) {
    if (last !== null && d > last) break;
    if (d > weekEnd && nextDate !== null) break;
    if (!isStudy(d) || !inRange(d)) continue;
    const packed = packSession(queue, at, settings.minutes);
    at = packed.next;
    planned.set(d, packed.session);
    if (d > today && nextDate === null) nextDate = d;
  }

  const loggedOn = (date) => liveLogs.filter((l) => dayOf(l) === date);
  const mocksOn = (date) => liveMocks.filter((m) => dayOf(m) === date);
  const doneTasksToday = new Set(loggedOn(today).map((l) => l.task));
  const todayPlan = planned.get(today) ?? null;
  const todaySession = todayPlan ? { ...todayPlan, items: todayPlan.items.map((it) => ({ ...it, done: doneTasksToday.has(it.task) })) } : null;
  const todayAllDone = Boolean(todaySession && todaySession.items.every((it) => it.done));

  const week = Array.from({ length: 7 }, (_, i) => {
    const date = addDays(monday, i);
    const tasks = [...new Set(loggedOn(date).map((l) => l.task))];
    const mockCount = mocksOn(date).length;
    const did = tasks.length > 0 || mockCount > 0;
    const study = isStudy(date);
    let state;
    let session = null;
    if (date < today) state = did ? "done" : study ? "missed" : "off";
    else if (date === today) {
      session = todaySession;
      state = todaySession ? (todayAllDone ? "done" : "today") : did ? "done" : "off";
    } else {
      session = planned.get(date) ?? null;
      state = session ? "planned" : "off";
    }
    return { date, weekday: isoWeekday(date), label: WEEKDAY_LABELS[isoWeekday(date)], state, isToday: date === today, study, session, doneTasks: tasks, mockCount };
  });

  // Study days from today up to the day before the exam, to say how many sessions are left.
  let available = null;
  if (last !== null) {
    available = 0;
    for (let d = today, guard = 0; d <= last && guard++ < 800; d = addDays(d, 1)) if (isStudy(d)) available++;
  }
  const nextPlan = nextDate ? planned.get(nextDate) : null;
  return {
    settings, todayIsStudy: isStudy(today) && inRange(today), todaySession,
    next: nextPlan ? { date: nextDate, session: nextPlan } : null,
    week,
    progress: {
      practiced: practicedCount(liveLogs), total: PTE_CODES.length, hasExam: last !== null,
      sessionsLeft: available === null ? null : Math.max(0, available - (todayAllDone ? 1 : 0)),
    },
    queue,
  };
}
