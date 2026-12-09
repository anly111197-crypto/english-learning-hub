// Everything the Dashboard shows, computed from the tables each time the page opens (spec 6.8).
// Pure functions. Numbers come from the same helpers as the other screens, so they always agree.
import { BOOKS, TESTS, indexAttempts, totalDone, averageSummary, SKILL_NAMES } from "./progress.js";
import { nextTest, latestAttempt } from "./next-test.js";
import { isDue, isoDate } from "./leitner.js";
import { summarizeErrors } from "./errors.js";
import { pickErrorQueue } from "./warmup.js";
import { pickSentences } from "./sentences.js";
import { filterByExam, filterSessionsByExam, idsInExam, occurrencesOf } from "./exam.js";
import { pteTaskLabel } from "./pte-taxonomy.js";
import { pctOfLog, mockSummary, sessionsThisWeek, practicedCount, TOTAL_TASKS } from "./pte-stats.js";
import { priorityQueue, normalizePteSettings } from "./pte-schedule.js";
import { formatBand } from "./bands.js";

export const TARGET_BAND = 7.0;
export const ACTIVITY_LIMIT = 5;
export const BACKUP_WARN_DAYS = 3;
export const TOTAL_TESTS = BOOKS.length * TESTS.length;

const live = (list) => list.filter((r) => !r.deleted);
const pad = (n) => String(n).padStart(2, "0");

// ---- Dates ----
function daysBetween(fromIso, toIso) {
  const [fy, fm, fd] = fromIso.split("-").map(Number);
  const [ty, tm, td] = toIso.split("-").map(Number);
  return Math.round((Date.UTC(ty, tm - 1, td) - Date.UTC(fy, fm - 1, fd)) / 86400000);
}

export function viDate(iso) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso ?? "");
  return m ? `${m[3]}/${m[2]}/${m[1]}` : "";
}

// "Hôm nay" / "Hôm qua" / dd/mm/yyyy
export function dateLabel(iso, today) {
  const d = daysBetween(String(iso).slice(0, 10), today);
  return d === 0 ? "Hôm nay" : d === 1 ? "Hôm qua" : viDate(iso);
}

// ---- Recent activity ----
const testLabel = (s) => `Cam ${s.book} Test ${s.test}`;

function attemptItem(a) {
  const skill = a.skill === "W" && a.task ? `Writing Task ${a.task}` : SKILL_NAMES[a.skill] ?? a.skill;
  const detail = typeof a.rawScore === "number" ? `${a.rawScore}/40 · Band ${formatBand(a.band)}` : `Band ${formatBand(a.band)}`;
  return {
    id: `attempt:${a.id}`, kind: "attempt", date: a.date, ts: a.updatedAt ?? "",
    title: `Cam ${a.book} · Test ${a.test} · ${skill}`, detail,
    href: `#/practice/${a.book}/${a.test}`, linkLabel: "Xem test",
  };
}

function sessionItem(s) {
  const w = s.warmup ?? {};
  const parts = [];
  if (w.vocabTotal) parts.push(`nhớ ${w.vocabCorrect}/${w.vocabTotal} từ`);
  if (w.errorsTotal) parts.push(`sửa đúng ${w.errorsCorrect}/${w.errorsTotal} lỗi`);
  if (w.sentencesTotal) parts.push(`câu hay dùng được ${w.sentencesUsable ?? 0}/${w.sentencesTotal}`);
  return {
    id: `session:${s.id}`, kind: "warmup", date: s.date, ts: s.updatedAt ?? "",
    title: "Khởi động", detail: parts.join(" · "), href: "#/warmup", linkLabel: "Khởi động",
  };
}

// Words and errors written down with quick capture, grouped by (day, test). Counts are the number of times
// something was written down (occurrence records), so writing a known word again counts again.
function captureItems(occurrences) {
  const groups = new Map();
  for (const o of live(occurrences)) {
    if (!o.date || o.sessionId || o.submissionId || (o.itemType !== "vocab" && o.itemType !== "error")) continue;
    const s = o.source;
    const key = `${o.date}|${s?.book && s?.test ? `${s.book}-${s.test}` : "none"}`;
    const g = groups.get(key) ?? { date: o.date, source: s?.book && s?.test ? s : null, words: 0, errors: 0, ts: "" };
    if (o.itemType === "vocab") g.words++;
    else g.errors++;
    if ((o.createdAt ?? "") > g.ts) g.ts = o.createdAt ?? "";
    groups.set(key, g);
  }
  return [...groups.entries()].map(([key, g]) => {
    const what = [g.words ? `${g.words} từ` : null, g.errors ? `${g.errors} lỗi` : null].filter(Boolean).join(", ");
    const href = g.source ? `#/practice/${g.source.book}/${g.source.test}` : g.words ? "#/vocab" : "#/errors";
    return {
      id: `capture:${key}`, kind: "capture", date: g.date, ts: g.ts,
      title: `${g.words + g.errors} lần ghi (${what})`, detail: g.source ? testLabel(g.source) : "Không gắn test",
      href, linkLabel: g.source ? "Xem test" : g.words ? "Xem từ vựng" : "Xem lỗi",
    };
  });
}

const gradedWarmup = (s) => (s.warmup?.vocabTotal ?? 0) + (s.warmup?.errorsTotal ?? 0) + (s.warmup?.sentencesTotal ?? 0) > 0;

// PTE practice logs and mock tests as activity items.
const pteLogItem = (l) => {
  const pct = pctOfLog(l);
  return {
    id: `ptelog:${l.id}`, kind: "pte-log", date: l.date, ts: l.updatedAt ?? "", title: `${pteTaskLabel(l.task)} · ${l.items ?? 1} câu`,
    detail: [pct !== null ? `điểm ${pct}%` : "", l.ref ?? ""].filter(Boolean).join(" · "), href: `#/pte?task=${l.task}`, linkLabel: "Xem dạng câu",
  };
};
const pteMockItem = (m) => ({
  id: `ptemock:${m.id}`, kind: "pte-mock", date: m.date, ts: m.updatedAt ?? "", title: `Thi thử · Overall ${m.overall}`,
  detail: `L ${m.L} · R ${m.R} · S ${m.S} · W ${m.W}${m.ref ? ` · ${m.ref}` : ""}`, href: "#/pte", linkLabel: "Xem thi thử",
});

// The newest `limit` items from attempts, warm-up sessions, quick capture and (PTE) practice logs and mock tests, newest first.
export function recentActivity({ attempts = [], sessions = [], occurrences = [], pteLogs = [], pteMocks = [] }, today, limit = ACTIVITY_LIMIT) {
  const gradedSessions = live(sessions).filter(gradedWarmup);
  return [...live(attempts).map(attemptItem), ...gradedSessions.map(sessionItem), ...captureItems(occurrences), ...live(pteLogs).map(pteLogItem), ...live(pteMocks).map(pteMockItem)]
    .sort((a, b) => String(b.date).localeCompare(String(a.date)) || String(b.ts).localeCompare(String(a.ts)) || a.id.localeCompare(b.id))
    .slice(0, limit)
    .map((item) => ({ ...item, dateLabel: dateLabel(item.date, today) }));
}

// ---- The numbers ----

// The data of one part (step P1b): the words, errors and sentences labelled with it, the occurrences of those items and
// the warm-up sessions done in it. Attempts and tests are IELTS records already and are left as they are.
export function scopeDashboardInput(input, exam) {
  if (!exam) return input;
  const vocab = filterByExam(input.vocab ?? [], exam);
  const errors = filterByExam(input.errors ?? [], exam);
  const ids = new Set([...idsInExam(vocab, exam), ...idsInExam(errors, exam)]);
  return {
    ...input, vocab, errors, notes: filterByExam(input.notes ?? [], exam),
    occurrences: occurrencesOf(input.occurrences ?? [], ids), sessions: filterSessionsByExam(input.sessions ?? [], exam),
    // Cambridge attempts and tests are IELTS records: they are not part of the PTE numbers or its activity (step P2).
    ...(exam === "pte" ? { attempts: [], tests: [] } : {}),
  };
}

// exam: "ielts" | "pte" counts that part only; without it everything is counted as before the PTE part existed.
export function computeDashboard(raw = {}) {
  const { attempts = [], tests = [], vocab = [], errors = [], occurrences = [], sessions = [], notes = [], bookOrder, today = isoDate() } = scopeDashboardInput(raw, raw.exam);
  const pteLogs = raw.exam === "pte" ? live(raw.pteLogs ?? []) : [];
  const pteMocks = raw.exam === "pte" ? live(raw.pteMocks ?? []) : [];
  const liveAttempts = live(attempts);
  const liveVocab = live(vocab);
  const liveErrors = live(errors);
  const index = indexAttempts(liveAttempts);

  const next = nextTest({ attempts: liveAttempts, tests, bookOrder });
  const latest = latestAttempt(liveAttempts);

  const done = totalDone(index);
  const avg = averageSummary(index);
  const overall = avg.overall.value;

  const openErrors = liveErrors.filter((e) => e.status !== "fixed");
  const errorSummary = summarizeErrors(openErrors, occurrences, today);
  const top = errorSummary.top;

  const dueWords = liveVocab.filter((w) => isDue(w, today)).length;
  const warmedToday = live(sessions).some((s) => s.date === today && gradedWarmup(s));

  const gap = overall === null ? null : Math.max(0, TARGET_BAND - overall);
  const typeQuery = top ? (top.slug === "" ? "unknown" : top.slug) : null;

  return {
    next,
    due: { words: dueWords, errors: pickErrorQueue(liveErrors).length, sentences: pickSentences(notes, today).length },
    warmedToday,
    progress: {
      done, total: TOTAL_TESTS, pct: Math.round((done / TOTAL_TESTS) * 100),
      currentBook: latest?.book ?? null,
      href: "#/practice",
    },
    band: {
      overall, count: avg.overall.count, estimated: avg.overall.estimated, skills: avg.rounded,
      target: TARGET_BAND, gap, reached: overall !== null && overall >= TARGET_BAND,
      pct: overall === null ? 0 : Math.min(100, Math.round((overall / TARGET_BAND) * 100)),
      href: "#/practice?status=improve",
    },
    vocab: {
      total: liveVocab.length, due: dueWords, pending: liveVocab.filter((w) => !w.enriched).length,
      href: dueWords > 0 ? "#/vocab?due=1" : "#/vocab",
    },
    errors: {
      open: openErrors.length, fixed: liveErrors.length - openErrors.length, total: liveErrors.length,
      top: top ? { slug: top.slug, label: top.label, count: top.count } : null,
      href: typeQuery ? `#/errors?type=${typeQuery}&status=open` : "#/errors?status=open",
    },
    activity: recentActivity({ attempts, sessions, occurrences, pteLogs, pteMocks }, today),
    pte: raw.exam === "pte" ? ptePart({ logs: pteLogs, mocks: pteMocks, settings: raw.pteSettings, sessions, today }) : null,
    isEmpty: liveAttempts.length === 0 && liveVocab.length === 0 && liveErrors.length === 0 && live(sessions).length === 0,
  };
}

// ---- The PTE part (step P2): what the PTE Dashboard shows besides words and errors ----
// hero: what to practise next (the first of the priority queue: never practised, then the weakest, then the one practised longest ago).
// mock: the latest mock test against the target. practiced: x of 22 types and the sessions (days) practised this week.
export function ptePart({ logs = [], mocks = [], settings, today = isoDate() }) {
  const s = normalizePteSettings(settings);
  const first = priorityQueue(logs, mocks)[0] ?? null;
  return {
    target: s.target, examDate: s.examDate,
    hero: first ? { task: first.task, label: pteTaskLabel(first.task), reason: first.reason, lastDate: first.lastDate, avgPct: first.avgPct, skill: first.skill ?? null, mockDate: first.mockDate ?? null } : null,
    mock: mockSummary(mocks, s.target),
    practiced: { done: practicedCount(logs), total: TOTAL_TASKS, weekSessions: sessionsThisWeek(logs, today) },
    hasLogs: logs.length > 0,
  };
}

// ---- Backup reminder ----
// lastBackupAt: ISO time of the last export (or null). hasData: any record exists. hasNewData: a record was
// updated after that export. Returns { text, level: "none" | "ok" | "warn" }.
export function backupStatus({ lastBackupAt = null, hasData = false, hasNewData = false, today = isoDate() } = {}) {
  if (!lastBackupAt) return hasData ? { text: "Sao lưu lần cuối: chưa sao lưu lần nào", level: "warn" } : { text: "", level: "none" };
  const d = new Date(lastBackupAt);
  if (Number.isNaN(d.getTime())) return { text: "", level: "none" };
  const last = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const days = Math.max(0, daysBetween(last, today));
  const when = days === 0 ? "hôm nay" : `${days} ngày trước`;
  return { text: `Sao lưu lần cuối: ${when}`, level: days > BACKUP_WARN_DAYS && hasNewData ? "warn" : "ok" };
}
