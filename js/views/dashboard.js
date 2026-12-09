// Dashboard (spec 5.1): next practice session, four number cards, recent activity, backup (phones).
// Every number is computed from the tables when the page opens (spec 6.8); nothing is stored for it.
import { h } from "../components/dom.js";
import { mountBackupControls } from "../components/backup-ui.js";
import { mountSyncStatus } from "../components/sync-ui.js";
import { openEnrich } from "../components/enrich-modal.js";
import { scheduleSection } from "../components/dashboard-schedule.js";
import { loadScheduleRecord } from "../services/schedule-ops.js";
import { loadPteScheduleRecord } from "../services/pte-ops.js";
import { pteScheduleSection } from "../components/pte-schedule-ui.js";
import { countPendingByKind } from "../services/enrich-ops.js";
import { loadDashboardData } from "../services/practice-store.js";
import { computeDashboard } from "../services/dashboard-stats.js";
import { formatBand } from "../services/bands.js";
import { isoDate } from "../services/leitner.js";
import { getExam } from "../services/exam.js";

const REASONS = { pinned: "Đã ghim", continue: "Tiếp tục cuốn đang làm", "next-book": "Cuốn kế tiếp", start: "Bắt đầu từ đầu" };
const SKILL_KEYS = ["L", "R", "W", "S"];

// ---- Hero ----
function hero(d) {
  const next = d.next;
  const testText = next ? `Cam ${next.book} · Test ${next.test}` : null;
  const testHref = next ? `#/practice/${next.book}/${next.test}` : null;

  const actions = [];
  if (d.warmedToday) {
    if (next) actions.push(h("a", { class: "btn btn-hero", href: testHref }, `Vào luyện ${testText}`));
    actions.push(h("a", { class: next ? "hero-link" : "btn btn-hero", href: "#/warmup" }, "Khởi động thêm"));
  } else {
    actions.push(h("a", { class: "btn btn-hero", href: "#/warmup" }, "Bắt đầu buổi luyện (khởi động 15 phút)"));
    if (next) actions.push(h("a", { class: "hero-link", href: testHref }, "Bỏ khởi động, mở test luôn"));
  }

  return h("section", { class: "hero", "aria-label": "Buổi luyện tiếp theo" },
    h("p", { class: "hero-chip nowrap", dataset: { role: "due-chip" } }, `Đến hạn ôn: ${d.due.words} từ · ${d.due.errors} lỗi${d.due.sentences ? ` · ${d.due.sentences} câu hay` : ""}`),
    next
      ? h("h2", { class: "hero-title" }, "Buổi luyện tiếp theo: ", h("span", { class: "nowrap" }, testText))
      : h("h2", { class: "hero-title" }, "Bạn đã làm xong mọi test Cam 10–19"),
    next ? h("p", { class: "hero-reason" }, REASONS[next.reason]) : null,
    h("div", { class: "hero-actions" }, actions));
}

// ---- Four number cards (each one is a link to a screen with the filter already set) ----
const bar = (pct, label) => h("div", { class: "bar", role: "progressbar", "aria-label": label, "aria-valuemin": "0", "aria-valuemax": "100", "aria-valuenow": String(pct) },
  h("div", { class: "bar-fill", style: `width:${pct}%` }));

const card = (href, label, value, unit, ...rest) => h("a", { class: "stat-card", href },
  h("p", { class: "stat-label", title: label }, label),
  h("p", { class: "stat-value" }, h("span", { class: "nowrap" }, value), unit ? h("span", { class: "stat-unit nowrap" }, ` ${unit}`) : null),
  ...rest);

// ---- The PTE part (step P2, spec 11.6) ----
const PTE_REASONS = { never: "Chưa luyện bao giờ", weakest: "Dạng yếu nhất của bạn", oldest: "Lâu chưa luyện" };
const SKILL_NAMES = { L: "Listening", R: "Reading", S: "Speaking", W: "Writing" };
const dmShort = (iso) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}`;

function pteHero(d) {
  const pte = d.pte;
  const label = `Đến hạn ôn: ${d.due.words} từ · ${d.due.errors} lỗi${d.due.sentences ? ` · ${d.due.sentences} câu hay` : ""}`;
  const next = pte.hero;
  const reason = next?.reason === "skill" ? `${SKILL_NAMES[next.skill]} thấp nhất trong lần thi thử ${dmShort(next.mockDate)}` : next ? `${PTE_REASONS[next.reason]}${next.reason === "weakest" && next.avgPct !== null ? ` (${next.avgPct}%)` : ""}${next.reason === "oldest" && next.lastDate ? ` (từ ${next.lastDate.slice(8, 10)}/${next.lastDate.slice(5, 7)})` : ""}` : "";
  return h("section", { class: "hero", "aria-label": "Luyện PTE", dataset: { part: "pte" } },
    h("p", { class: "hero-chip nowrap", dataset: { role: "due-chip" } }, label),
    next ? h("h2", { class: "hero-title", dataset: { role: "pte-next" } }, "Luyện tiếp: ", h("span", { class: "nowrap" }, next.label)) : h("h2", { class: "hero-title" }, "Buổi luyện PTE"),
    next ? h("p", { class: "hero-reason" }, reason) : null,
    h("div", { class: "hero-actions" },
      h("a", { class: "btn btn-hero", href: "#/warmup" }, d.warmedToday ? "Khởi động thêm" : "Bắt đầu buổi luyện (khởi động 15 phút)"),
      next ? h("a", { class: "hero-link", href: `#/pte?task=${next.task}` }, "Mở dạng câu này") : null));
}

function pteCards(d) {
  const { pte, vocab: v, errors: e } = d;
  const m = pte.mock;
  const mock = m.latest
    ? card("#/pte", "Mock gần nhất", String(m.latest.overall), "Overall",
      h("p", { class: "stat-skills", dataset: { role: "pte-skill-scores" } }, ["L", "R", "S", "W"].map((k) => h("span", { class: `nowrap${m.lowSkills.includes(k) ? " skill-low" : ""}`, dataset: { skill: k, low: String(m.lowSkills.includes(k)) } }, `${k} ${m.latest[k]}`))),
      bar(Math.min(100, Math.round((m.latest.overall / pte.target) * 100)), "Mock gần nhất so với mục tiêu"),
      h("p", { class: "stat-sub", dataset: { role: "pte-target" } }, `Mục tiêu ${pte.target}${m.reached ? " · Đã đạt mục tiêu" : ` · còn thiếu ${m.gap}`}`))
    : card("#/pte", "Mock gần nhất", "–", null, h("p", { class: "stat-sub" }, "Chưa có lần thi thử nào"), h("p", { class: "stat-sub", dataset: { role: "pte-target" } }, `Mục tiêu ${pte.target}`));
  const pr = pte.practiced;
  const practiced = card("#/pte", "Đã luyện", `${pr.done}/${pr.total}`, "dạng",
    bar(Math.round((pr.done / pr.total) * 100), "Số dạng câu đã luyện"),
    h("p", { class: "stat-sub", dataset: { role: "pte-week" } }, `${pr.weekSessions} buổi tuần này`));
  const vocab = card(v.href, "Từ vựng đã lưu", String(v.total), "từ",
    h("p", { class: "stat-sub" }, h("span", { class: "nowrap" }, `+ ${v.due} đến hạn`), " · ", h("span", { class: "nowrap" }, `+ ${v.pending} chờ hoàn thiện`)));
  const errSub = e.top ? `Nhóm nhiều nhất: ${e.top.label} (${e.top.count} lỗi)` : e.total === 0 ? "Chưa có lỗi nào" : "Đã khắc phục hết";
  const errors = card(e.href, "Lỗi cần khắc phục", String(e.open), "lỗi", h("p", { class: "stat-sub" }, errSub));
  return h("section", { class: "stat-grid", "aria-label": "Tóm tắt" }, mock, practiced, vocab, errors);
}

function pteActivity(d) {
  const section = h("section", { class: "activity", dataset: { role: "pte-activity" } }, h("h2", { class: "section-title" }, "Hoạt động gần đây"));
  if (d.activity.length === 0) {
    section.append(h("p", { class: "muted" }, "Chưa có hoạt động nào được ghi lại. Ghi buổi luyện hoặc lần thi thử ở PTE Practice."));
    return section;
  }
  section.append(activityList(d.activity));
  return section;
}

function statCards(d) {
  const p = d.progress;
  const b = d.band;
  const v = d.vocab;
  const e = d.errors;

  const progress = card(p.href, "Tiến độ Cam 10–19", `${p.done}/${p.total}`, `test (${p.pct}%)`,
    bar(p.pct, "Tiến độ Cam 10–19"),
    h("p", { class: "stat-sub" }, p.currentBook ? `Đang học quyển Cam ${p.currentBook}` : "Chưa làm test nào"));

  const bandSub = b.overall === null ? "Cần ít nhất 2 kỹ năng" : b.estimated ? `Overall ước tính (${b.count}/4)` : "Overall";
  const target = `Mục tiêu ${formatBand(b.target)}${b.overall === null ? "" : b.reached ? " · Đã đạt mục tiêu" : ` · còn thiếu ${b.gap.toFixed(1)}`}`;
  const band = card(b.href, "Band trung bình", b.overall === null ? "–" : formatBand(b.overall), null,
    h("p", { class: "stat-sub" }, bandSub),
    h("p", { class: "stat-skills" }, SKILL_KEYS.map((k) => h("span", { class: "nowrap" }, `${k} ${b.skills[k] === null ? "–" : formatBand(b.skills[k])}`))),
    bar(b.pct, "Band trung bình so với mục tiêu"),
    h("p", { class: "stat-sub" }, target));

  const vocab = card(v.href, "Từ vựng đã lưu", String(v.total), "từ",
    h("p", { class: "stat-sub" }, h("span", { class: "nowrap" }, `+ ${v.due} đến hạn`), " · ", h("span", { class: "nowrap" }, `+ ${v.pending} chờ hoàn thiện`)));

  const errSub = e.top ? `Nhóm nhiều nhất: ${e.top.label} (${e.top.count} lỗi)` : e.total === 0 ? "Chưa có lỗi nào" : "Đã khắc phục hết";
  const errors = card(e.href, "Lỗi cần khắc phục", String(e.open), "lỗi", h("p", { class: "stat-sub" }, errSub));

  return h("section", { class: "stat-grid", "aria-label": "Tóm tắt" }, progress, band, vocab, errors);
}

// ---- "Hoàn thiện với Claude": only when something waits for it (spec 6.6) ----
function enrichCard(pending) {
  const total = pending.vocab + pending.errors + (pending.sentences ?? 0);
  if (total === 0) return null;
  const btn = (kind, label, n) => (n ? h("button", { type: "button", class: "btn btn-outline", dataset: { role: `enrich-${kind}` }, onClick: () => openEnrich(kind) }, `${label} (${n})`) : null);
  return h("section", { class: "enrich-card", "aria-label": "Hoàn thiện với Claude", dataset: { role: "enrich-card" } },
    h("p", { class: "enrich-card-text" }, `${total} mục đang chờ Claude hoàn thiện (nghĩa, IPA, collocation, nhóm lỗi, khung câu).`),
    h("div", { class: "enrich-card-actions" }, btn("vocab", "Từ vựng", pending.vocab), btn("error", "Lỗi sai", pending.errors), btn("sentence", "Câu hay", pending.sentences ?? 0)));
}

// ---- Recent activity, or the three first steps when there is nothing yet ----
function activitySection(d) {
  const section = h("section", { class: "activity" });
  if (d.isEmpty) {
    section.append(
      h("h2", { class: "section-title" }, "Bắt đầu trong 3 bước"),
      h("ol", { class: "guide" },
        guideStep("Làm một đề Cam trên sách hoặc PDF của bạn, rồi nhập điểm.", "#/practice", "Mở Cambridge Practice"),
        guideStep("Ghi nhanh từ mới và lỗi trong lúc làm bài (nhấn N).", "#/vocab", "Mở Từ vựng"),
        guideStep("Mỗi ngày khởi động 15 phút để ôn từ đến hạn và luyện lại lỗi.", "#/warmup", "Bắt đầu khởi động")));
    return section;
  }
  section.append(h("h2", { class: "section-title" }, "Hoạt động gần đây"));
  if (d.activity.length === 0) {
    section.append(h("p", { class: "muted" }, "Chưa có hoạt động nào được ghi lại."));
    return section;
  }
  section.append(activityList(d.activity));
  return section;
}

const activityList = (items) => h("ul", { class: "activity-list" }, items.map((a) => h("li", { class: "activity-item", dataset: { kind: a.kind } },
  h("span", { class: "activity-date nowrap" }, a.dateLabel),
  h("div", { class: "activity-main" },
    h("p", { class: "activity-title" }, a.title),
    a.detail ? h("p", { class: "activity-detail" }, a.detail) : null),
  h("a", { class: "link activity-link", href: a.href }, a.linkLabel))));

const guideStep = (text, href, linkLabel) => h("li", { class: "guide-step" },
  h("span", { class: "guide-text" }, text), h("a", { class: "link", href }, linkLabel));

// ---- Page ----
export function dashboardView(container) {
  const body = h("div", { class: "dashboard-body" }, h("p", { class: "muted" }, "Đang tải…"));

  const backupHost = h("div", {});
  const syncHost = h("div", {});
  const backup = h("section", { class: "dashboard-backup" }, h("h2", { class: "section-label" }, "Dữ liệu"), backupHost, syncHost);
  mountBackupControls(backupHost, "outline");
  mountSyncStatus(syncHost, "card");

  container.replaceChildren(h("h1", { class: "page-title" }, "Dashboard"), body, backup);

  const load = () => Promise.all([loadDashboardData(), loadScheduleRecord().catch(() => null), loadPteScheduleRecord().catch(() => null)]).then(([data, scheduleRecord, pteRecord]) => {
    if (!container.contains(body)) return; // the user already moved to another page
    const exam = getExam();
    const d = computeDashboard({ ...data, exam, pteSettings: pteRecord, today: isoDate() }); // the numbers of the open part only
    countPendingByKind().catch(() => ({ vocab: 0, errors: 0, sentences: 0 })).then((pending) => {
      if (!container.contains(body)) return;
      if (exam === "pte") {
        // The PTE part: no Cambridge hero, schedule, progress or band.
        const pteSchedule = pteScheduleSection({ record: pteRecord, logs: data.pteLogs, mocks: data.pteMocks, today: isoDate(), onChange: load });
        body.replaceChildren(pteHero(d), pteSchedule, pteCards(d), enrichCard(pending), pteActivity(d));
        return;
      }
      const schedule = scheduleSection({ record: scheduleRecord, attempts: data.attempts, today: isoDate(), onChange: load });
      body.replaceChildren(...[hero(d), schedule, statCards(d), enrichCard(pending), activitySection(d)].filter(Boolean));
    });
  }).catch((err) => {
    if (container.contains(body)) body.replaceChildren(h("p", { class: "form-error" }, `Không đọc được dữ liệu: ${err.message}`));
  });
  load();

  // Quick capture and restore announce new data: refresh the numbers while this page is open.
  // A change of part (IELTS / PTE) reloads it too.
  const onChange = () => {
    if (!container.contains(body)) {
      document.removeEventListener("elh:data-changed", onChange);
      document.removeEventListener("elh:exam-changed", onChange);
    } else load();
  };
  document.addEventListener("elh:data-changed", onChange);
  document.addEventListener("elh:exam-changed", onChange);
}
