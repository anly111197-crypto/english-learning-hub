// "Lịch học PTE" on the PTE Dashboard (step P2, spec 11.6): today's session, the 7 days of this week and the progress line.
// Same look as the IELTS schedule (dashboard-schedule.js); computed from the settings + the practice logs every time.
import { h } from "./dom.js";
import { openScheduleDialog } from "./schedule-dialog.js";
import { buildPteSchedule } from "../services/pte-schedule.js";
import { pteTaskLabel } from "../services/pte-taxonomy.js";
import { WARMUP_MINUTES, WEEKDAY_LABELS } from "../services/schedule.js";

const dm = (iso) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}`;
const dayName = (iso) => {
  const [y, m, d] = iso.split("-").map(Number);
  return WEEKDAY_LABELS[new Date(y, m - 1, d).getDay() || 7];
};
const href = (task) => `#/pte?task=${task}`;
const briefTasks = (items) => items.map((it) => it.task).join(" · ");

// record: the stored settings "schedule-pte" or null; logs / mocks: every record; today: "YYYY-MM-DD"; onChange(): reload after saving
export function pteScheduleSection({ record, logs, mocks, today, onChange }) {
  const open = () => openScheduleDialog({ exam: "pte", current: record, today, onSaved: onChange });
  const settingsBtn = (label = "Cài đặt lịch") => h("button", { type: "button", class: "btn btn-outline sch-settings", dataset: { role: "sch-settings" }, onClick: open }, label);

  if (!record) {
    return h("section", { class: "sched sched-invite", "aria-label": "Lịch học PTE", dataset: { role: "sched-invite" } },
      h("div", { class: "sched-head" }, h("h2", { class: "section-title" }, "Lịch học PTE")),
      h("p", {}, "Cài lịch để biết hôm nay và tuần này luyện dạng câu nào, theo thứ tự: dạng chưa luyện, dạng yếu nhất, dạng lâu chưa luyện."),
      settingsBtn("Cài đặt lịch"));
  }
  const s = buildPteSchedule({ settings: record, logs, mocks, today });
  return h("section", { class: "sched", "aria-label": "Lịch học PTE", dataset: { role: "sched" } },
    h("div", { class: "sched-head" }, h("h2", { class: "section-title" }, "Lịch học PTE"), settingsBtn()),
    todayCard(s, today), weekStrip(s), progressLine(s));
}

function itemRow(it) {
  return h("li", { class: "sched-item", dataset: { done: String(Boolean(it.done)), task: it.task, href: href(it.task) } },
    h("span", { class: "sched-mark", "aria-hidden": "true" }, it.done ? "✓" : "○"),
    h("a", { class: "sched-link", href: href(it.task) }, `${pteTaskLabel(it.task)} · ${it.task}`),
    h("span", { class: "sched-min muted nowrap" }, `${it.minutes}'`));
}

function todayCard(s, today) {
  const title = `Hôm nay · ${dayName(today)} ${dm(today)}`;
  if (!s.todaySession) {
    return h("article", { class: "sched-today", dataset: { role: "sched-today", state: s.todayIsStudy ? "done" : "rest" } },
      h("h3", { class: "sched-today-title" }, title),
      h("p", { class: "sched-rest" }, s.todayIsStudy ? "Hôm nay không còn gì cần xếp." : "Hôm nay nghỉ."),
      s.next ? h("p", { class: "muted", dataset: { role: "sched-next" } }, `Buổi kế tiếp: ${dayName(s.next.date)} ${dm(s.next.date)} · ${briefTasks(s.next.session.items)}`) : null);
  }
  const t = s.todaySession;
  const firstOpen = t.items.find((it) => !it.done);
  return h("article", { class: "sched-today", dataset: { role: "sched-today", state: firstOpen ? "todo" : "done" } },
    h("h3", { class: "sched-today-title" }, title),
    h("ul", { class: "sched-items" },
      h("li", { class: "sched-item sched-warm", dataset: { role: "sched-warmup" } },
        h("span", { class: "sched-mark", "aria-hidden": "true" }, "•"),
        h("a", { class: "sched-link", href: "#/warmup" }, "Khởi động 15'"),
        h("span", { class: "sched-min muted nowrap" }, `${WARMUP_MINUTES}'`)),
      t.items.map(itemRow)),
    h("p", { class: "muted sched-note", dataset: { role: "sched-note" } }, `Khoảng ${t.totalMinutes} phút${t.note ? ` · ${t.note}` : ""}`),
    firstOpen
      ? h("a", { class: "btn btn-primary sched-start", href: href(firstOpen.task), dataset: { role: "sched-start" } }, "Bắt đầu")
      : h("p", { class: "sched-done", dataset: { role: "sched-done" } }, "✓ Đã xong buổi hôm nay."));
}

function weekStrip(s) {
  const cell = (d) => {
    let body;
    if (d.state === "done") {
      const shown = [...d.doneTasks, ...(d.mockCount ? ["Thi thử"] : [])].join(" · ") || briefTasks(d.session?.items ?? []);
      body = [h("span", { class: "sched-tick", "aria-label": "Đã xong" }, "✓"), h("span", { class: "sched-day-text" }, shown)];
    } else if (d.state === "missed") body = [h("span", { class: "sched-day-text" }, "Bỏ lỡ")];
    else if (d.state === "off") body = [h("span", { class: "sched-day-text" }, "Nghỉ")];
    else body = [h("span", { class: "sched-day-text" }, briefTasks(d.session.items))];
    return h("li", { class: "sched-day", dataset: { date: d.date, state: d.state, today: String(d.isToday) } },
      h("span", { class: "sched-day-head" }, h("strong", {}, d.label), h("span", { class: "muted nowrap" }, dm(d.date))), body);
  };
  return h("ol", { class: "sched-week", "aria-label": "7 ngày của tuần này", dataset: { role: "sched-week" } }, s.week.map(cell));
}

function progressLine(s) {
  const p = s.progress;
  const left = p.hasExam ? ` · còn ${p.sessionsLeft} buổi đến ngày thi (${s.settings.examDate.split("-").reverse().join("/")})` : "";
  return h("p", { class: "sched-progress", dataset: { role: "sched-progress" } }, h("span", { class: "nowrap" }, `Đã luyện ${p.practiced}/${p.total} dạng`), left ? h("span", {}, left) : null);
}
