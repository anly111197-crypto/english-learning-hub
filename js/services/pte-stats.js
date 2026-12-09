// PTE Practice numbers and checks (step P2, spec 11.5 and 11.6). Pure functions: no IndexedDB, no DOM.
// A practice log is { task, date, items, scoreRaw?, scoreMax?, scorePct?, durationMin?, ref, note }; a mock is
// { date, overall, L, R, S, W, ref, note }. Deleted records are ignored everywhere.
import { PTE_CODES, PTE_SKILLS } from "./pte-taxonomy.js";
import { isIsoDate, mondayOf } from "./schedule.js";

export const LOW_PCT = 60; // a question type whose recent average is below this is "Điểm thấp"
export const MIN_SCORED_FOR_STATS = 2; // the average / weakest type needs at least this many scored logs
export const RECENT_SCORED = 5; // the average of the latest 5 scored logs
export const MAX_REF_CHARS = 40;
export const MAX_NOTE_CHARS = 500;
export const MOCK_MIN = 10;
export const MOCK_MAX = 90;
export const MOCK_FIELDS = ["overall", "L", "R", "S", "W"];
export const MOCK_LABELS = { overall: "Overall", L: "Listening", R: "Reading", S: "Speaking", W: "Writing" };
export const TARGET_MIN = 10;
export const TARGET_MAX = 90;
export const TOTAL_TASKS = PTE_CODES.length; // 22

const live = (rows) => (rows ?? []).filter((r) => r && !r.deleted);
const byNewest = (a, b) => String(b.date).localeCompare(String(a.date)) || String(b.createdAt ?? "").localeCompare(String(a.createdAt ?? "")) || String(b.id ?? "").localeCompare(String(a.id ?? ""));

// ---- Scores ----

// raw / max x 100, rounded to a whole number.
export const pctFromRaw = (raw, max) => Math.round((raw / max) * 100);

// The percentage of a stored log: the stored `scorePct`, else computed from raw / max, else null (no score).
export function pctOfLog(log) {
  if (Number.isFinite(log?.scorePct)) return log.scorePct;
  if (Number.isFinite(log?.scoreRaw) && Number.isFinite(log?.scoreMax) && log.scoreMax > 0) return pctFromRaw(log.scoreRaw, log.scoreMax);
  return null;
}

const blank = (v) => v === undefined || v === null || (typeof v === "string" && v.trim() === "");
// "3,5" and "3.5" are both 3.5; anything that is not a number gives NaN; blank gives null.
function toNumber(v) {
  if (blank(v)) return null;
  if (typeof v === "number") return v;
  return Number(String(v).trim().replace(",", "."));
}
const tidy = (v, max) => String(v ?? "").trim().replace(/\s+/g, " ").slice(0, max);

// ---- Checking what a form sends ----

// The score part of a form, shared by the practice log and the APEUni score of a written answer (step P3): raw + max (the app
// computes the %), or just a %; raw and max win when both ways are filled in. Returns { errors, score: { scoreRaw, scoreMax, scorePct } }
// with nulls when there is no score.
export function validateScore(input) {
  const i = input ?? {};
  const errors = [];
  const raw = toNumber(i.scoreRaw);
  const max = toNumber(i.scoreMax);
  const pct = toNumber(i.scorePct);
  let scoreRaw = null;
  let scoreMax = null;
  let scorePct = null;
  if (raw !== null || max !== null) {
    if (raw === null || max === null) errors.push({ field: "scoreRaw", message: "Nhập đủ điểm thô và điểm tối đa, hoặc chỉ nhập phần trăm." });
    else if (!Number.isFinite(raw) || !Number.isFinite(max) || raw < 0) errors.push({ field: "scoreRaw", message: "Điểm thô phải là số từ 0 trở lên." });
    else if (max <= 0) errors.push({ field: "scoreMax", message: "Điểm tối đa phải lớn hơn 0." });
    else if (raw > max) errors.push({ field: "scoreRaw", message: "Điểm thô không được lớn hơn điểm tối đa." });
    else {
      scoreRaw = raw;
      scoreMax = max;
      scorePct = pctFromRaw(raw, max);
    }
  } else if (pct !== null) {
    if (!Number.isFinite(pct) || pct < 0 || pct > 100) errors.push({ field: "scorePct", message: "Phần trăm phải là số từ 0 đến 100." });
    else scorePct = Math.round(pct * 10) / 10;
  }
  return { errors, score: { scoreRaw, scoreMax, scorePct } };
}

// Returns { ok, errors: [{ field, message }], log }. Nothing is saved when it is not ok.
export function validateLog(input, today) {
  const i = input ?? {};
  const errors = [];
  const task = String(i.task ?? "").trim();
  if (!PTE_CODES.includes(task)) errors.push({ field: "task", message: "Chọn dạng câu." });

  const date = String(i.date ?? "").trim();
  if (!isIsoDate(date)) errors.push({ field: "date", message: "Ngày không hợp lệ." });
  else if (date > today) errors.push({ field: "date", message: "Ngày luyện không được ở tương lai." });

  const itemsNum = toNumber(i.items);
  if (!Number.isInteger(itemsNum) || itemsNum < 1 || itemsNum > 999) errors.push({ field: "items", message: "Số câu đã làm phải là số nguyên từ 1 đến 999." });

  const { errors: scoreErrors, score } = validateScore(i);
  errors.push(...scoreErrors);
  const { scoreRaw, scoreMax, scorePct } = score;

  const dur = toNumber(i.durationMin);
  let durationMin = null;
  if (dur !== null) {
    if (!Number.isInteger(dur) || dur < 0 || dur > 600) errors.push({ field: "durationMin", message: "Số phút phải là số nguyên từ 0 đến 600." });
    else durationMin = dur;
  }

  return {
    ok: errors.length === 0, errors,
    log: { task, date, items: Number.isInteger(itemsNum) ? itemsNum : 1, scoreRaw, scoreMax, scorePct, durationMin, ref: tidy(i.ref, MAX_REF_CHARS), note: tidy(i.note, MAX_NOTE_CHARS) },
  };
}

// Mock test: the date and five whole numbers from 10 to 90. Overall is typed in (it is not the mean of the four skills).
export function validateMock(input, today) {
  const i = input ?? {};
  const errors = [];
  const date = String(i.date ?? "").trim();
  if (!isIsoDate(date)) errors.push({ field: "date", message: "Ngày không hợp lệ." });
  else if (date > today) errors.push({ field: "date", message: "Ngày thi thử không được ở tương lai." });
  const mock = { date, ref: tidy(i.ref, MAX_REF_CHARS), note: tidy(i.note, MAX_NOTE_CHARS) };
  for (const f of MOCK_FIELDS) {
    const n = toNumber(i[f]);
    if (!Number.isInteger(n) || n < MOCK_MIN || n > MOCK_MAX) {
      errors.push({ field: f, message: `${MOCK_LABELS[f]} phải là số nguyên từ ${MOCK_MIN} đến ${MOCK_MAX}.` });
      mock[f] = null;
    } else mock[f] = n;
  }
  return { ok: errors.length === 0, errors, mock };
}

// ---- Per question type ----

// Everything the grid shows for one type: how many times, the latest, and the average of the latest 5 scored logs.
export function taskStats(logs, task) {
  const mine = live(logs).filter((l) => l.task === task).sort(byNewest);
  const scored = mine.map((l) => ({ l, pct: pctOfLog(l) })).filter((x) => x.pct !== null);
  const recent = scored.slice(0, RECENT_SCORED);
  const avg = recent.length >= MIN_SCORED_FOR_STATS ? recent.reduce((s, x) => s + x.pct, 0) / recent.length : null;
  return {
    task, count: mine.length, lastDate: mine[0]?.date ?? null, lastPct: mine[0] ? pctOfLog(mine[0]) : null,
    scoredCount: scored.length, avg, avgPct: avg === null ? null : Math.round(avg), low: avg !== null && avg < LOW_PCT,
  };
}

export function allTaskStats(logs) {
  const out = new Map();
  for (const code of PTE_CODES) out.set(code, taskStats(logs, code));
  return out;
}

// The practised type with the lowest average (needs 2 scored logs); ties go to the type that comes first in the list.
export function weakestTask(statsMap) {
  let best = null;
  for (const code of PTE_CODES) {
    const s = statsMap.get(code);
    if (s && s.avg !== null && (best === null || s.avg < statsMap.get(best).avg)) best = code;
  }
  return best;
}

export const practicedCount = (logs) => new Set(live(logs).map((l) => l.task).filter((t) => PTE_CODES.includes(t))).size;

// Days of this week (Monday to today) on which something was practised: the number of sessions "tuần này".
export function sessionsThisWeek(logs, today) {
  const monday = mondayOf(today);
  return new Set(live(logs).filter((l) => PTE_CODES.includes(l.task)).map((l) => l.date).filter((d) => d >= monday && d <= today)).size;
}

// ---- Mock tests ----
export const sortedMocks = (mocks) => live(mocks).sort(byNewest);

// The lowest of the four skills of a mock test: { skill, score }; a tie goes to the skill that comes first in L, R, S, W.
export function lowestSkill(mock) {
  let best = null;
  for (const skill of PTE_SKILLS) {
    const score = mock?.[skill];
    if (Number.isFinite(score) && (best === null || score < best.score)) best = { skill, score };
  }
  return best;
}

// { latest, previous, delta, target, gap, reached, lowest, lowSkills }: delta = overall now - overall before; gap = what is
// missing to the target; lowSkills = the skills of the latest mock under the target (the target applies to every skill).
export function mockSummary(mocks, target) {
  const [latest = null, previous = null] = sortedMocks(mocks);
  const t = Number.isInteger(target) ? target : null;
  return {
    latest, previous,
    lowest: lowestSkill(latest),
    lowSkills: latest && t !== null ? PTE_SKILLS.filter((k) => latest[k] < t) : [],
    delta: latest && previous ? latest.overall - previous.overall : null,
    target: t, gap: latest && t !== null ? Math.max(0, t - latest.overall) : null,
    reached: Boolean(latest && t !== null && latest.overall >= t),
  };
}
