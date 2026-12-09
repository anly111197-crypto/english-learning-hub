// PTE Practice (#/pte, step P2, spec 11.5): the 22 question types in 3 groups with how often and how well each was practised,
// the way to write down a practice session or a mock test, and the table of mock tests. No Cambridge matrix here, and no
// test or audio from Pearson or anywhere else: the learner types in what the practice platform gave back.
// "Luyện trong app" comes with step P3.
import { h, formatDateVi } from "../components/dom.js";
import { confirmModal } from "../components/modal.js";
import { showToast } from "../components/toast.js";
import { openQuickCapture } from "../components/quick-capture.js";
import { openLogForm, openMockForm } from "../components/pte-forms.js";
import { PTE_PARTS, pteTasksOfPart, pteTaskLabel, isPteCode } from "../services/pte-taxonomy.js";
import { allTaskStats, LOW_PCT, pctOfLog, sortedMocks, MOCK_FIELDS, MOCK_LABELS } from "../services/pte-stats.js";
import { loadPteData, deleteLog, deleteMock } from "../services/pte-ops.js";

const SKILL_NAME = { L: "Listening", R: "Reading", S: "Speaking", W: "Writing" };
const FILTERS = [["all", "Tất cả"], ["new", "Chưa luyện"], ["low", `Điểm thấp (dưới ${LOW_PCT}%)`]];
const RECENT_LOGS = 10;

const state = { active: false, container: null, token: 0, data: null, filter: "all", focus: null, refs: {} };

const dm = (iso) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}`;

function matches(stats) {
  if (state.filter === "new") return stats.count === 0;
  if (state.filter === "low") return stats.low;
  return true;
}

// ---- Grid ----
function taskCard(task, stats) {
  const last = stats.count === 0
    ? h("p", { class: "pte-card-meta muted", dataset: { role: "pte-last" } }, "Chưa luyện")
    : h("p", { class: "pte-card-meta", dataset: { role: "pte-last" } }, `Gần nhất: ${dm(stats.lastDate)}${stats.lastPct !== null ? ` · ${stats.lastPct}%` : ""}`);
  return h("article", { class: "pte-card", dataset: { task: task.code, focus: String(state.focus === task.code), low: String(stats.low) } },
    h("div", { class: "pte-card-head" },
      h("h3", { class: "pte-card-name" }, pteTaskLabel(task.code)),
      h("span", { class: "chip nowrap" }, task.code)),
    h("p", { class: "pte-skills", "aria-label": "Kỹ năng", dataset: { role: "pte-skills", priority: task.priority } },
      task.skills.map((k) => h("span", { class: "pte-skill", dataset: { skill: k }, title: SKILL_NAME[k] }, k))),
    h("p", { class: "pte-card-count", dataset: { role: "pte-count" } }, stats.count === 0 ? "Đã luyện 0 lần" : `Đã luyện ${stats.count} lần`),
    last,
    stats.avgPct !== null ? h("p", { class: "pte-card-meta", dataset: { role: "pte-avg" } }, `Trung bình ${stats.scoredCount >= 5 ? "5" : stats.scoredCount} lần gần nhất: ${stats.avgPct}%`,
      stats.low ? h("span", { class: "tag nowrap pte-low" }, `Điểm thấp`) : null) : null,
    h("div", { class: "pte-card-actions" },
      h("button", { type: "button", class: "btn btn-outline btn-sm", dataset: { role: "pte-log" }, onClick: () => openLogForm({ task: task.code }) }, "Ghi buổi luyện"),
      h("button", { type: "button", class: "btn btn-text btn-sm", dataset: { role: "pte-quick" }, onClick: () => openQuickCapture({ source: { exam: "pte", task: task.code, ref: "" }, tab: "word" }) }, "+ Ghi nhanh cho dạng này")));
}

function renderGrid() {
  const stats = allTaskStats(state.data.logs);
  const groups = PTE_PARTS.map((part) => {
    const cards = pteTasksOfPart(part.value).filter((t) => matches(stats.get(t.code)));
    return cards.length
      ? h("section", { class: "pte-group", dataset: { part: part.value } },
        h("h2", { class: "section-title" }, part.label), h("div", { class: "pte-grid" }, cards.map((t) => taskCard(t, stats.get(t.code)))))
      : null;
  }).filter(Boolean);
  state.refs.grid.replaceChildren(...(groups.length ? groups : [h("p", { class: "empty-state" }, "Không có dạng câu nào khớp bộ lọc.")]));
}

// ---- Recent practice logs ----
function renderLogs() {
  const logs = state.data.logs.filter((l) => !l.deleted)
    .sort((a, b) => String(b.date).localeCompare(String(a.date)) || String(b.createdAt ?? "").localeCompare(String(a.createdAt ?? ""))).slice(0, RECENT_LOGS);
  if (logs.length === 0) {
    state.refs.logs.replaceChildren(h("p", { class: "muted", dataset: { role: "pte-logs-empty" } }, "Chưa có buổi luyện nào. Bấm \"Ghi buổi luyện\" ở một dạng câu."));
    return;
  }
  state.refs.logs.replaceChildren(h("ul", { class: "pte-log-list", dataset: { role: "pte-logs" } }, logs.map((l) => {
    const pct = pctOfLog(l);
    return h("li", { class: "pte-log", dataset: { id: l.id } },
      h("span", { class: "pte-log-date nowrap" }, formatDateVi(l.date).slice(0, 5)),
      h("span", { class: "pte-log-main" }, h("strong", {}, pteTaskLabel(l.task)), ` · ${l.items} câu`, pct !== null ? ` · ${pct}%` : "", l.durationMin ? ` · ${l.durationMin} phút` : "", l.ref ? ` · ${l.ref}` : ""),
      h("span", { class: "pte-row-actions" },
        h("button", { type: "button", class: "btn btn-text btn-sm", dataset: { role: "pte-log-edit" }, onClick: () => openLogForm({ log: l }) }, "Sửa"),
        h("button", { type: "button", class: "btn btn-text btn-sm", dataset: { role: "pte-log-delete" }, onClick: () => removeLog(l) }, "Xoá")));
  })));
}

async function removeLog(l) {
  const ok = await confirmModal({ title: "Xoá buổi luyện", danger: true, confirmLabel: "Xoá", message: `Xoá buổi luyện ${pteTaskLabel(l.task)} ngày ${formatDateVi(l.date)}?` });
  if (!ok) return;
  await deleteLog(l.id);
  showToast("Đã xoá buổi luyện.");
  document.dispatchEvent(new CustomEvent("elh:data-changed"));
}

// ---- Mock tests ----
function renderMocks() {
  const mocks = sortedMocks(state.data.mocks);
  if (mocks.length === 0) {
    state.refs.mocks.replaceChildren(h("p", { class: "muted", dataset: { role: "pte-mocks-empty" } }, "Chưa có lần thi thử nào."));
    return;
  }
  const head = h("tr", {}, h("th", { scope: "col" }, "Ngày"), MOCK_FIELDS.map((f) => h("th", { scope: "col", title: MOCK_LABELS[f] }, f === "overall" ? "Overall" : f)),
    h("th", { scope: "col" }, "Đề / ghi chú"), h("th", { scope: "col" }, ""));
  const rows = mocks.map((m) => h("tr", { dataset: { id: m.id } },
    h("td", { class: "nowrap" }, formatDateVi(m.date)),
    MOCK_FIELDS.map((f) => h("td", { class: `nowrap${f === "overall" ? " pte-overall" : ""}` }, String(m[f]))),
    h("td", {}, [m.ref, m.note].filter(Boolean).join(" · ") || "–"),
    h("td", { class: "pte-row-actions" },
      h("button", { type: "button", class: "btn btn-text btn-sm", dataset: { role: "pte-mock-edit" }, onClick: () => openMockForm({ mock: m }) }, "Sửa"),
      h("button", { type: "button", class: "btn btn-text btn-sm", dataset: { role: "pte-mock-delete" }, onClick: () => removeMock(m) }, "Xoá"))));
  state.refs.mocks.replaceChildren(h("div", { class: "table-scroll" }, h("table", { class: "pte-mock-table", dataset: { role: "pte-mocks" } }, h("thead", {}, head), h("tbody", {}, rows))));
}

async function removeMock(m) {
  const ok = await confirmModal({ title: "Xoá lần thi thử", danger: true, confirmLabel: "Xoá", message: `Xoá lần thi thử ngày ${formatDateVi(m.date)} (Overall ${m.overall})?` });
  if (!ok) return;
  await deleteMock(m.id);
  showToast("Đã xoá lần thi thử.");
  document.dispatchEvent(new CustomEvent("elh:data-changed"));
}

function renderAll() {
  renderGrid();
  renderLogs();
  renderMocks();
  if (state.focus) {
    const card = state.refs.grid.querySelector(`.pte-card[data-task="${state.focus}"]`);
    card?.scrollIntoView({ block: "center" });
  }
}

async function reload() {
  const data = await loadPteData();
  if (!state.active) return;
  state.data = data;
  renderAll();
}

document.addEventListener("elh:data-changed", () => { if (state.active) reload().catch(() => {}); });

export const ptePracticeView = {
  mount(container, _params, query = {}) {
    state.active = true;
    state.container = container;
    state.data = null;
    state.filter = "all";
    state.focus = isPteCode(query.task) ? query.task : null; // ?task=DI makes that card stand out
    const token = ++state.token;

    state.refs.grid = h("div", { class: "pte-groups" });
    state.refs.logs = h("div", {});
    state.refs.mocks = h("div", {});
    const chips = FILTERS.map(([key, label]) => h("button", {
      type: "button", class: "chip-btn nowrap", dataset: { role: `pte-filter-${key}` }, "aria-pressed": String(key === state.filter),
      onClick: () => {
        state.filter = key;
        for (const b of chips) b.setAttribute("aria-pressed", String(b.dataset.role === `pte-filter-${key}`));
        if (state.data) renderGrid();
      },
    }, label));

    container.replaceChildren(h("div", { class: "pte" },
      h("div", { class: "vocab-head" },
        h("div", {}, h("h1", { class: "page-title" }, "PTE Practice"), h("p", { class: "vocab-stats" }, "22 dạng câu. Ghi lại buổi luyện và điểm mà nền tảng luyện đề trả về.")),
        h("div", { class: "vocab-actions" },
          h("button", { type: "button", class: "btn btn-primary", dataset: { role: "pte-log-new" }, onClick: () => openLogForm({}) }, "+ Ghi buổi luyện"),
          h("button", { type: "button", class: "btn btn-outline", dataset: { role: "pte-mock-new" }, onClick: () => openMockForm({}) }, "+ Thi thử"))),
      h("div", { class: "chip-group pte-filters", role: "group", "aria-label": "Lọc dạng câu" }, chips),
      state.refs.grid,
      h("section", { class: "pte-section" }, h("h2", { class: "section-title" }, "Buổi luyện gần đây"), state.refs.logs),
      h("section", { class: "pte-section" }, h("h2", { class: "section-title" }, "Thi thử (mock)"), state.refs.mocks)));

    loadPteData().then((data) => {
      if (token !== state.token) return;
      state.data = data;
      renderAll();
    }).catch((err) => {
      if (token !== state.token) return;
      state.refs.grid.replaceChildren(h("p", { class: "form-error" }, `Không đọc được dữ liệu: ${err.message}`));
    });
  },

  unmount() {
    state.active = false;
    state.token++;
  },
};
