// Grammar Notebook (spec 5.8): cards, 10 groups, status filter, sort, search, error cards with details,
// edit panel, merge, bulk actions, exercises from mistakes (step 8c).
import { h, icon, formatDateVi } from "../components/dom.js";
import { openSheet } from "../components/sheet.js";
import { openModal, confirmModal } from "../components/modal.js";
import { showToast } from "../components/toast.js";
import { notesBlock } from "../components/notes-block.js";
import { openEnrich } from "../components/enrich-modal.js";
import { openExerciseStart } from "../components/exercise-start.js";
import { practiceStats, practiceLabel, pickExerciseErrors, unfinishedExercises, recentExercises, exercisesOfExam } from "../services/exercise.js";
import { showOtherToggle, taskSelect, otherPartTag } from "../components/exam-scope-ui.js";
import { getExam, scopeView, taskIndex, filterByTask, idsInExam, occurrencesOf } from "../services/exam.js";
import { loadErrorData, updateError, setStatus, mergeErrors, deleteErrors } from "../services/error-ops.js";
import { STATUS_LABELS, STATUSES, summarizeErrors, filterErrors, sortErrors, normalizeType } from "../services/errors.js";
import { errorTypesFor, errorTypeLabel, sourceLabel, SKILL_LABELS, partLabel } from "../services/taxonomy.js";
import { diffWords } from "../services/diff.js";
import { normalizeText } from "../services/dedupe.js";
import { isoDate } from "../services/leitner.js";
import { notesFor } from "../services/notebook-ops.js";
import { buildErrorEdit } from "./error-detail.js";

const state = {
  active: false,
  container: null,
  data: null, // { errors, occurrences, notes, notebooks }: errors is what the list shows (the open part, plus the other one when switched on)
  raw: null, // everything that was read
  mine: [], // the errors of the open part: every number counts these only
  showOther: false,
  taskIdx: new Map(),
  occBy: new Map(), // error id -> occurrence records, newest first
  filters: { type: null, status: "all", q: "", sort: "occurrences", task: "" },
  selected: new Set(),
  expanded: new Set(),
  sheet: null,
  panelId: null,
  token: 0,
  refs: {},
};

const live = () => state.data.errors.filter((e) => !e.deleted);
const mineLive = () => state.mine.filter((e) => !e.deleted);

// ---- Which errors are shown (step P1b) ----
function setData(raw) {
  state.raw = raw;
  const { mine, shown } = scopeView(raw.errors, getExam(), state.showOther);
  state.mine = mine;
  state.data = { ...raw, errors: shown };
  state.taskIdx = taskIndex(shown, raw.occurrences);
}

function derive() {
  state.practice = new Map();
  for (const e of state.data.errors) {
    const stats = practiceStats(e.id, state.data.exercises ?? []);
    if (stats) state.practice.set(e.id, stats);
  }
  state.occBy = new Map();
  for (const o of state.data.occurrences) {
    if (!state.occBy.has(o.itemId)) state.occBy.set(o.itemId, []);
    state.occBy.get(o.itemId).push(o);
  }
  for (const list of state.occBy.values()) {
    list.sort((a, b) => String(b.date).localeCompare(String(a.date)) || String(b.createdAt).localeCompare(String(a.createdAt)));
  }
  const ids = new Set(live().map((e) => e.id));
  for (const id of [...state.selected]) if (!ids.has(id)) state.selected.delete(id);
}

// ---- Top cards ----
function renderCards() {
  const s = summarizeErrors(mineLive(), occurrencesOf(state.data.occurrences, idsInExam(mineLive(), getExam())), isoDate());
  state.summary = s;
  const pending = mineLive().filter((e) => !e.enriched).length;
  state.refs.enrich.textContent = `Hoàn thiện với Claude (${pending})`;
  state.refs.enrich.disabled = pending === 0;
  const card = (label, value, sub) => h("section", { class: "summary-card" },
    h("p", { class: "summary-label", title: label }, label),
    h("p", { class: "summary-value nowrap" }, value),
    h("p", { class: "summary-sub" }, sub));
  state.refs.cards.replaceChildren(
    card("Tổng lỗi ghi nhận", `${s.total} lỗi`, `${s.typesUsed} nhóm · ${s.totalOccurrences} lần gặp`),
    card("Nhóm nhiều nhất", s.top ? s.top.label : "–", s.top ? `${s.top.count} lỗi · ${s.top.share}% tổng lỗi` : "Chưa có lỗi"),
    card("Đã khắc phục", `${s.fixed} lỗi`, `${s.fixedPct}% tổng lỗi`),
    card("Lặp lại báo động", String(s.alarm), "≥ 3 lần trong 14 ngày"));
}

// ---- Filters ----
function renderFilters() {
  const f = state.filters;
  const s = state.summary;
  const set = (patch) => {
    const focused = document.activeElement?.textContent;
    Object.assign(f, patch);
    renderFilters();
    renderList();
    [...state.refs.filters.querySelectorAll("button")].find((b) => b.textContent === focused)?.focus();
  };
  const chip = (label, pressed, onClick) => h("button", { type: "button", class: "chip-btn nowrap", "aria-pressed": String(pressed), onClick }, label);
  const types = [
    chip(`Tất cả ${s.total}`, f.type === null, () => set({ type: null })),
    ...errorTypesFor(getExam()).map((t) => chip(`${t.label} ${s.byType[t.slug] ?? 0}`, f.type === t.slug, () => set({ type: t.slug }))),
    chip(`Chưa rõ ${s.byType[""] ?? 0}`, f.type === "", () => set({ type: "" })),
  ];
  const statuses = [["all", "Tất cả"], ["open", "Chưa khắc phục"], ...STATUSES.map((st) => [st, STATUS_LABELS[st]])]
    .map(([key, label]) => chip(label, f.status === key, () => set({ status: key })));

  const search = h("input", { class: "input", type: "search", placeholder: "Tìm câu sai, câu đúng, quy tắc…", "aria-label": "Tìm kiếm", autocomplete: "off", value: f.q });
  search.addEventListener("input", () => { f.q = search.value; renderList(); });
  const sort = h("select", { class: "input", "aria-label": "Sắp xếp" },
    h("option", { value: "occurrences", selected: f.sort === "occurrences" ? true : null }, "Sắp xếp: Số lần lặp"),
    h("option", { value: "recent", selected: f.sort === "recent" ? true : null }, "Sắp xếp: Gần nhất"));
  sort.addEventListener("change", () => { f.sort = sort.value; renderList(); });

  state.refs.filters.replaceChildren(
    h("div", { class: "chip-group", role: "group", "aria-label": "Lọc theo nhóm lỗi" }, types),
    h("div", { class: "filter-row" },
      h("div", { class: "chip-group", role: "group", "aria-label": "Lọc theo trạng thái" }, statuses),
      h("div", { class: "filter-search" }, search, getExam() === "pte" ? taskSelect(f.task, (v) => { f.task = v; renderList(); }) : null, sort),
      showOtherToggle(state.showOther, (on) => { state.showOther = on; setData(state.raw); derive(); renderCards(); renderFilters(); renderList(); })));
}

// ---- Error cards ----
function tokens(list, cls) {
  const nodes = [];
  list.forEach((t, i) => {
    if (i > 0) nodes.push(" ");
    nodes.push(t.changed ? h("span", { class: cls }, t.text) : t.text);
  });
  return nodes;
}

function historyItem(o, error) {
  const s = o.source;
  const where = [];
  if (s?.book && s?.test) where.push(h("a", { class: "link", href: `#/practice/${s.book}/${s.test}` }, `Cam ${s.book} · Test ${s.test}`));
  else if (s?.exam === "pte" && s.task) where.push(sourceLabel(s));
  else if (o.sessionId) where.push("Khởi động 15'");
  else if (o.submissionId) where.push("Bài viết");
  else where.push("Không gắn test");
  if (s?.skill) where.push(` · ${SKILL_LABELS[s.skill]}${s.part ? " " + partLabel(s.skill, s.part) : ""}`);
  const other = normalizeText(o.sentence) && normalizeText(o.sentence) !== normalizeText(error.original);
  return h("li", {},
    h("span", { class: "nowrap" }, formatDateVi(o.date)), " · ", where,
    other ? h("span", { class: "muted" }, ` · “${o.sentence}”`) : null);
}

function expandedBody(e) {
  const occs = state.occBy.get(e.id) ?? [];
  return h("div", { class: "error-more" },
    h("h4", { class: "more-label" }, "Quy tắc"),
    e.explanationVi ? h("p", { class: "more-text" }, e.explanationVi) : h("p", { class: "muted" }, "Chưa có giải thích."),
    h("h4", { class: "more-label" }, "Ví dụ đúng"),
    e.correctExample ? h("p", { class: "more-text" }, e.correctExample) : h("p", { class: "muted" }, "Chưa có ví dụ."),
    h("h4", { class: "more-label" }, `Lịch sử các lần gặp (${occs.length})`),
    occs.length ? h("ul", { class: "history-list" }, occs.map((o) => historyItem(o, e))) : h("p", { class: "muted" }, "Chưa có bản ghi nào."),
    notesBlock(notesFor(state.data.notes, "error", e.id), state.data.notebooks),
    h("div", { class: "detail-actions" },
      h("button", { type: "button", class: "btn btn-outline btn-sm", onClick: () => openEdit(e.id) }, "Sửa lỗi"),
      h("button", { type: "button", class: "btn btn-outline btn-sm", onClick: () => openMerge(e.id) }, "Gộp với lỗi khác…")));
}

function errorCard(e) {
  const occs = state.occBy.get(e.id) ?? [];
  const latest = occs[0];
  const d = diffWords(e.original, e.corrected);
  const open = state.expanded.has(e.id);
  const checked = state.selected.has(e.id);

  const box = h("input", { type: "checkbox", "aria-label": "Chọn lỗi này", checked: checked ? true : null });
  box.addEventListener("change", () => {
    if (box.checked) state.selected.add(e.id);
    else state.selected.delete(e.id);
    card.classList.toggle("is-selected", box.checked);
    renderBulk();
  });

  const toggle = h("button", {
    type: "button", class: "btn btn-text btn-sm", "aria-expanded": String(open),
    onClick: () => {
      if (state.expanded.has(e.id)) state.expanded.delete(e.id);
      else state.expanded.add(e.id);
      renderList();
    },
  }, open ? "Thu gọn" : "Xem chi tiết");

  const card = h("article", { class: `error-card${checked ? " is-selected" : ""}`, dataset: { id: e.id } },
    h("div", { class: "error-head" },
      h("label", { class: "check" }, box),
      h("span", { class: "chip nowrap" }, `×${e.occurrences ?? 1}`),
      h("span", { class: "chip chip-type nowrap" }, errorTypeLabel(e.type)),
      h("span", { class: "status-tag nowrap", dataset: { status: e.status } }, STATUS_LABELS[e.status] ?? e.status),
      e.enriched ? null : h("span", { class: "tag nowrap" }, "Chờ hoàn thiện"),
      otherPartTag(e, "errors")),
    h("p", { class: "error-meta" },
      latest ? `${sourceLabel(latest.source)} · ` : "",
      h("span", { class: "nowrap" }, formatDateVi(latest?.date ?? e.lastSeen))),
    state.practice.get(e.id) ? h("p", { class: "error-practice", dataset: { role: "practice-stat" } }, practiceLabel(state.practice.get(e.id))) : null,
    h("div", { class: "error-lines" },
      h("p", { class: `line line-wrong${e.corrected ? "" : " no-fix"}` }, icon("i-x-circle", "line-icon"), h("span", { class: "line-text" }, tokens(d.wrong, "tok-del"))),
      e.corrected
        ? h("p", { class: "line line-right" }, icon("i-check-circle", "line-icon"), h("span", { class: "line-text" }, tokens(d.right, "tok-ins")))
        : h("p", { class: "line line-none muted" }, "(chưa có câu đúng)")),
    h("div", { class: "error-actions" }, toggle,
      h("button", { type: "button", class: "btn btn-text btn-sm", onClick: () => openEdit(e.id) }, "Sửa")),
    open ? expandedBody(e) : null);
  return h("li", {}, card);
}

function renderList() {
  const f = state.filters;
  const all = live();
  const shown = sortErrors(filterErrors(filterByTask(all, state.taskIdx, f.task), { type: f.type, status: f.status, q: f.q }), f.sort);
  state.shown = shown;
  state.refs.count.textContent = `Đang hiện ${shown.length} / ${mineLive().length} lỗi`;
  if (all.length === 0) {
    state.refs.list.replaceChildren(h("p", { class: "empty-state" }, "Chưa có lỗi nào. Nhấn N hoặc nút Ghi nhanh, chọn tab Lỗi sai để thêm lỗi đầu tiên."));
  } else if (shown.length === 0) {
    state.refs.list.replaceChildren(h("p", { class: "empty-state" }, "Không có lỗi nào khớp bộ lọc."));
  } else {
    state.refs.list.replaceChildren(h("ul", { class: "error-list" }, shown.map(errorCard)));
  }
  renderBulk();
}

// ---- Bulk bar and exercise column ----
// Exercises are made from the mistakes of the open part only.
const selectedErrors = () => mineLive().filter((e) => state.selected.has(e.id));
const startExercise = () => openExerciseStart({ selected: selectedErrors(), allErrors: mineLive() });

// The right-hand column: make an exercise from the ticked mistakes (or the 5 of rule 6.4), continue one, see the last ones.
function renderExerciseCol() {
  const col = state.refs.exercises;
  const n = state.data ? selectedErrors().length : 0;
  const exs = state.data ? exercisesOfExam(state.data.exercises ?? [], state.raw.errors, getExam()) : [];
  const proposed = n === 0 && state.data ? pickExerciseErrors(mineLive()) : [];
  const label = n > 0 ? `Tạo bài tập từ ${n} lỗi` : proposed.length ? `Tạo bài tập (${proposed.length} lỗi ưu tiên)` : "Tạo bài tập";
  const date = (iso) => { const d = new Date(iso); return `${String(d.getDate()).padStart(2, "0")}/${String(d.getMonth() + 1).padStart(2, "0")}`; };
  const open = unfinishedExercises(exs);
  const recent = recentExercises(exs);
  col.replaceChildren(...[
    h("h2", { class: "exercise-title" }, "Bài tập từ lỗi"),
    h("p", { class: "muted" }, "Chọn 1 đến 5 lỗi đã hoàn thiện để Claude soạn 3 câu cho mỗi lỗi (điền, sửa, trắc nghiệm, viết lại). Không chọn gì thì app đề xuất 5 lỗi ưu tiên."),
    h("p", { class: "exercise-selected" }, n ? `Đã chọn ${n} lỗi.` : "Chưa chọn lỗi nào."),
    h("button", { type: "button", class: "btn btn-primary", dataset: { role: "exercise-start" }, disabled: n === 0 && proposed.length === 0, onClick: startExercise }, label),
    n === 0 && proposed.length === 0 && state.data ? h("p", { class: "muted", dataset: { role: "exercise-none" } }, "Chưa có lỗi nào đủ điều kiện: cần hoàn thiện với Claude trước.") : null,
    open.length ? h("h3", { class: "exercise-sub" }, "Đang làm dở") : null,
    open.length ? h("ul", { class: "exercise-list", dataset: { role: "exercise-open" } }, open.map((ex) => h("li", {},
      h("a", { class: "link", href: `#/errors/exercise/${ex.id}` }, `Làm tiếp · ${ex.items.filter((it) => it.userAnswer !== null && it.userAnswer !== undefined).length}/${ex.items.length} câu`)))) : null,
    recent.length ? h("h3", { class: "exercise-sub" }, "Gần đây") : null,
    recent.length ? h("ul", { class: "exercise-list", dataset: { role: "exercise-recent" } }, recent.map((ex) => h("li", {},
      h("a", { class: "link", href: `#/errors/exercise/${ex.id}` }, `${date(ex.doneAt)} · ${ex.errorIds.length} lỗi · đúng ${ex.score ?? 0}/${ex.items.length}`)))) : null,
  ].filter(Boolean));
}
function renderBulk() {
  const n = state.selected.size;
  state.refs.bulk.hidden = n === 0;
  renderExerciseCol();
  if (n === 0) return;
  const ids = [...state.selected];
  state.refs.bulk.replaceChildren(
    h("span", { class: "bulk-count nowrap" }, `${n} đã chọn`),
    h("button", { type: "button", class: "btn btn-outline btn-sm", onClick: async () => {
      const done = await setStatus(ids, "fixed");
      showToast(`Đã đánh dấu ${done} lỗi là đã khắc phục.`);
      await reload();
    } }, "Đánh dấu đã khắc phục"),
    h("button", { type: "button", class: "btn btn-outline btn-sm", dataset: { role: "enrich-selected" }, onClick: () => openEnrich("error", { selectedIds: ids.slice(0, 20) }) }, `Hoàn thiện ${Math.min(n, 20)} lỗi với Claude`),
    h("button", { type: "button", class: "btn btn-outline btn-sm", dataset: { role: "exercise-bulk" }, onClick: startExercise }, `Tạo bài tập từ ${n} lỗi`),
    h("button", { type: "button", class: "btn btn-danger btn-sm", onClick: async () => {
      const ok = await confirmModal({ title: "Xoá lỗi", danger: true, confirmLabel: `Xoá ${n} lỗi`, message: `Xoá ${n} lỗi đã chọn? Việc này không thể hoàn tác từ trong ứng dụng (hãy sao lưu trước nếu cần).` });
      if (!ok) return;
      showToast(`Đã xoá ${await deleteErrors(ids)} lỗi.`);
      state.selected.clear();
      await reload();
    } }, "Xoá"),
    h("button", { type: "button", class: "btn btn-text btn-sm", onClick: () => { state.selected.clear(); renderList(); } }, "Bỏ chọn"));
}

// ---- Edit panel ----
function openEdit(id) {
  const error = state.data.errors.find((e) => e.id === id);
  if (!error) return;
  const detail = buildErrorEdit(error, {
    async save(fields) {
      await updateError(id, fields);
      showToast("Đã lưu thay đổi.");
      await reload();
    },
    merge: () => openMerge(id),
    async remove() {
      const ok = await confirmModal({ title: "Xoá lỗi", danger: true, confirmLabel: "Xoá", message: "Xoá lỗi này khỏi sổ?" });
      if (!ok) return;
      await deleteErrors([id]);
      closePanel();
      showToast("Đã xoá lỗi.");
      await reload();
    },
  });
  state.panelId = id;
  if (state.sheet?.isOpen()) {
    state.sheet.setHeader({ title: detail.title, badge: detail.badge });
    state.sheet.setContent(detail.node);
    return;
  }
  const sheet = openSheet({
    title: detail.title, badge: detail.badge, content: detail.node,
    onClose: () => { if (state.sheet === sheet) { state.sheet = null; state.panelId = null; } },
  });
  state.sheet = sheet;
}

function closePanel() {
  if (state.sheet?.isOpen()) state.sheet.close();
  state.sheet = null;
  state.panelId = null;
}

// ---- Merge ----
function openMerge(dropId) {
  const drop = state.data.errors.find((e) => e.id === dropId);
  if (!drop) return;
  let target = null;
  const search = h("input", { class: "input", type: "search", placeholder: "Tìm lỗi đích…", "aria-label": "Tìm lỗi đích", autocomplete: "off" });
  const list = h("div", { class: "merge-list", role: "radiogroup", "aria-label": "Lỗi đích" });
  const confirmBtn = h("button", { type: "button", class: "btn btn-primary", disabled: true }, "Gộp vào lỗi đã chọn");

  function renderChoices() {
    const found = sortErrors(filterErrors(live().filter((e) => e.id !== dropId), { q: search.value }), "occurrences").slice(0, 30);
    list.replaceChildren(...(found.length ? found.map((e) => h("button", {
      type: "button", class: "merge-item", role: "radio", "aria-checked": String(target === e.id),
      onClick: () => { target = e.id; confirmBtn.disabled = false; renderChoices(); },
    }, h("span", { class: "merge-text" }, e.original),
      h("span", { class: "muted nowrap" }, `×${e.occurrences ?? 1} · ${errorTypeLabel(e.type)} · ${STATUS_LABELS[e.status]}`)))
      : [h("p", { class: "muted" }, "Không có lỗi nào khác.")]));
  }
  search.addEventListener("input", renderChoices);
  renderChoices();

  const content = h("div", { class: "merge" },
    h("p", {}, "Gộp lỗi này vào lỗi đích: cộng số lần gặp, chuyển lịch sử các lần gặp sang lỗi đích, rồi xoá lỗi này."),
    h("p", { class: "edit-wrong" }, drop.original),
    search, list);
  const footer = h("div", { class: "modal-actions" },
    h("button", { type: "button", class: "btn btn-text", onClick: () => modal.close() }, "Hủy"), confirmBtn);
  const modal = openModal({ title: "Gộp với lỗi khác", content, footer });
  confirmBtn.addEventListener("click", async () => {
    confirmBtn.disabled = true;
    try {
      const merged = await mergeErrors(target, dropId);
      modal.close();
      closePanel();
      state.expanded.delete(dropId);
      state.selected.delete(dropId);
      showToast(`Đã gộp. Lỗi đích hiện có ×${merged.occurrences} lần gặp.`);
      await reload();
    } catch (err) {
      confirmBtn.disabled = false;
      showToast(err.message || "Không gộp được.", "error");
    }
  });
  search.focus();
}

// ---- Lifecycle ----
async function reload() {
  const raw = await loadErrorData();
  if (!state.active) return;
  setData(raw);
  derive();
  renderCards();
  renderFilters();
  renderList();
  if (state.panelId) {
    if (state.data.errors.some((e) => e.id === state.panelId && !e.deleted)) openEdit(state.panelId);
    else closePanel();
  }
}

document.addEventListener("elh:data-changed", () => { if (state.active) reload().catch(() => {}); });
// The part changed: start again with the new part's errors.
document.addEventListener("elh:exam-changed", () => {
  if (!state.active || !state.raw) return;
  state.showOther = false;
  Object.assign(state.filters, { task: "" });
  state.selected.clear();
  closePanel();
  setData(state.raw);
  derive();
  renderCards();
  renderFilters();
  renderList();
});

export const errorsView = {
  mount(container, _params, query = {}) {
    state.active = true;
    state.container = container;
    state.data = null;
    state.raw = null;
    state.mine = [];
    state.showOther = false;
    state.selected.clear();
    // Filters start clean on every visit; the Dashboard can ask for some, e.g. #/errors?type=tenses&status=open
    const type = query.type === "unknown" ? "" : errorTypesFor(getExam()).some((t) => t.slug === query.type) ? query.type : null;
    const status = query.status === "open" || STATUSES.includes(query.status) ? query.status : "all";
    state.filters = { type, status, q: "", sort: "occurrences", task: "" };
    const token = ++state.token;

    state.refs.enrich = h("button", { type: "button", class: "btn btn-outline", dataset: { role: "enrich-open" }, onClick: () => openEnrich("error") }, "Hoàn thiện với Claude");
    state.refs.cards = h("div", { class: "summary-grid" });
    state.refs.filters = h("div", { class: "error-filters" });
    state.refs.count = h("p", { class: "muted list-count" }, "Đang tải…");
    state.refs.bulk = h("div", { class: "bulk-bar", hidden: true });
    state.refs.list = h("div", { class: "error-list-host" });
    state.refs.exercises = h("aside", { class: "exercise-col" });
    renderExerciseCol();

    container.replaceChildren(h("div", { class: "errors" },
      h("h1", { class: "page-title" }, "Grammar Notebook"),
      h("p", { class: "page-sub" }, "Các lỗi bạn đã ghi, gom theo nhóm và theo số lần lặp lại."),
      h("div", { class: "errors-actions" }, state.refs.enrich),
      state.refs.cards, state.refs.filters,
      h("div", { class: "errors-layout" },
        h("div", { class: "errors-main" }, state.refs.count, state.refs.bulk, state.refs.list),
        state.refs.exercises)));

    loadErrorData().then((data) => {
      if (token !== state.token) return;
      setData(data);
      derive();
      renderCards();
      renderFilters();
      renderList();
    }).catch((err) => {
      if (token !== state.token) return;
      state.refs.list.replaceChildren(h("p", { class: "form-error" }, `Không đọc được dữ liệu: ${err.message}`));
    });
  },

  unmount() {
    state.active = false;
    state.token++;
    closePanel();
  },
};
