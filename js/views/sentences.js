// "Câu hay" (#/vocab/sentences): the sentence bank. Filters, search, favourites, a panel to edit, and the
// "Hoàn thiện với Claude" results (meaning, frame, phrases, a new example). Data: notes with kind "sentence".
import { h } from "../components/dom.js";
import { openSheet } from "../components/sheet.js";
import { confirmModal } from "../components/modal.js";
import { showToast } from "../components/toast.js";
import { openEnrich } from "../components/enrich-modal.js";
import { openQuickCapture } from "../components/quick-capture.js";
import { vocabTabs } from "../components/vocab-tabs.js";
import { sourceLabel, hasSource, sentenceSectionName, SENTENCE_FUNCTIONS, sentenceUsageLabel, sentenceFunctionLabel, sentenceUsageList } from "../services/taxonomy.js";
import { getExam, scopeView, taskIndex, filterByTask } from "../services/exam.js";
import { showOtherToggle, taskSelect, otherPartTag } from "../components/exam-scope-ui.js";
import { filterSentences, sentenceStats, NO_TOPIC } from "../services/sentences.js";
import { loadSentenceData, updateSentence, setFavorite, deleteSentence, addPhraseToVocab } from "../services/sentence-ops.js";

const state = {
  active: false, container: null, data: null, token: 0, refs: {}, sheet: null, panelId: null,
  raw: null, // everything that was read; data.sentences is what the list shows (the open part, plus the other one when switched on)
  mine: [], // the sentences of the open part: every number counts these only
  showOther: false,
  taskIdx: new Map(),
  filters: { q: "", usage: "", func: "", topic: "", task: "", fav: false, pending: false },
};

// ---- Which sentences are shown (step P1b) ----
function setData(raw) {
  state.raw = raw;
  const { mine, shown } = scopeView(raw.sentences, getExam(), state.showOther);
  state.mine = mine;
  state.data = { ...raw, sentences: shown };
  state.taskIdx = taskIndex(shown, []);
}

const opt = (value, label, selected) => h("option", { value, selected: selected ? true : null }, label);

// ---- List ----
function sourceChip(n) {
  return hasSource(n.source) ? h("span", { class: "chip nowrap" }, sourceLabel(n.source, { short: true })) : null;
}

function starButton(n) {
  const btn = h("button", {
    type: "button", class: "star-btn", dataset: { role: "star" }, "aria-pressed": String(Boolean(n.favorite)),
    "aria-label": n.favorite ? "Bỏ đánh dấu yêu thích" : "Đánh dấu yêu thích", title: "Yêu thích",
    onClick: async (e) => {
      e.stopPropagation();
      try {
        await setFavorite(n.id, !n.favorite);
        document.dispatchEvent(new CustomEvent("elh:data-changed"));
      } catch (err) {
        showToast(err.message || "Không lưu được.", "error");
      }
    },
  }, n.favorite ? "★" : "☆");
  return btn;
}

function card(n) {
  return h("li", { class: "sent-card", dataset: { id: n.id, fav: String(Boolean(n.favorite)) } },
    starButton(n),
    h("div", { class: "sent-main" },
      h("button", { type: "button", class: "sent-text", dataset: { role: "open" }, onClick: () => openPanel(n.id) }, n.text),
      h("p", { class: "sent-meta" },
        h("span", { class: "chip nowrap" }, sentenceUsageLabel(n.usage)),
        n.func ? h("span", { class: "chip nowrap" }, sentenceFunctionLabel(n.func)) : null,
        n.topic ? h("span", { class: "chip nowrap" }, n.topic) : null,
        sourceChip(n),
        n.enriched ? null : h("span", { class: "tag nowrap" }, "Chờ hoàn thiện"),
        otherPartTag(n, "notes"))));
}

function renderList() {
  const all = state.data.sentences;
  const shown = filterSentences(filterByTask(all, state.taskIdx, state.filters.task), state.filters);
  const stats = sentenceStats(state.mine); // the numbers count the sentences of the open part only
  state.refs.stats.replaceChildren(...[
    h("span", { class: "nowrap" }, `Tổng ${stats.total} câu`), " · ",
    h("span", { class: "nowrap" }, `★ ${stats.favorites}`), " · ",
    h("span", { class: "nowrap" }, `Chờ hoàn thiện ${stats.pending}`),
    shown.length !== stats.total ? h("span", { class: "nowrap" }, ` · đang hiện ${shown.length}`) : null,
  ].filter(Boolean)); // replaceChildren would print a null as the text "null"
  state.refs.enrich.textContent = stats.pending ? `Hoàn thiện với Claude (${stats.pending})` : "Hoàn thiện với Claude";
  state.refs.enrich.disabled = stats.pending === 0;
  if (all.length === 0) {
    state.refs.list.replaceChildren(h("p", { class: "empty-state" }, "Chưa có câu hay nào. Nhấn N rồi chọn tab Câu hay (Alt+3) để ghi câu đầu tiên."));
  } else if (shown.length === 0) {
    state.refs.list.replaceChildren(h("p", { class: "empty-state" }, "Không có câu nào khớp bộ lọc."));
  } else {
    state.refs.list.replaceChildren(h("ul", { class: "sent-list" }, shown.map(card)));
  }
}

function renderFilterOptions() {
  const f = state.filters;
  const topics = state.data.topics;
  if (f.topic && f.topic !== NO_TOPIC && !topics.some((t) => t.toLowerCase() === f.topic.toLowerCase())) f.topic = "";
  // The "Dạng câu" filter exists in the PTE part only.
  state.refs.task.hidden = getExam() !== "pte";
  if (getExam() !== "pte") f.task = "";
  const usages = sentenceUsageList(getExam());
  if (f.usage && !usages.some((u) => u.value === f.usage)) f.usage = "";
  state.refs.usage.replaceChildren(opt("", "Mọi nơi dùng", !f.usage), ...usages.map((u) => opt(u.value, u.label, f.usage === u.value)));
  state.refs.func.replaceChildren(opt("", "Mọi chức năng", !f.func), ...SENTENCE_FUNCTIONS.map((x) => opt(x.value, x.label, f.func === x.value)));
  state.refs.topic.replaceChildren(opt("", "Mọi chủ đề", !f.topic), ...topics.map((t) => opt(t, t, f.topic === t)), opt(NO_TOPIC, "Chưa có chủ đề", f.topic === NO_TOPIC));
}

function buildFilters() {
  const f = state.filters;
  const search = h("input", { class: "input", type: "search", placeholder: "Tìm câu, nghĩa, khung, chủ đề, ghi chú…", "aria-label": "Tìm kiếm", autocomplete: "off", value: f.q, dataset: { role: "search" } });
  search.addEventListener("input", () => { f.q = search.value; renderList(); });
  const select = (key, label) => {
    const el = h("select", { class: "input", "aria-label": label, dataset: { filter: key } });
    el.addEventListener("change", () => { f[key] = el.value; renderList(); });
    state.refs[key] = el;
    return el;
  };
  const chip = (label, key, role) => {
    const b = h("button", { type: "button", class: "chip-btn nowrap", dataset: { role }, "aria-pressed": String(f[key]), onClick: () => {
      f[key] = !f[key];
      b.setAttribute("aria-pressed", String(f[key]));
      renderList();
    } }, label);
    return b;
  };
  return h("div", { class: "vocab-filters" },
    h("div", { class: "vocab-search" }, search),
    h("div", { class: "vocab-selects" }, select("usage", "Lọc theo nơi dùng"), select("func", "Lọc theo chức năng"), select("topic", "Lọc theo chủ đề"),
      state.refs.task = taskSelect(f.task, (v) => { f.task = v; renderList(); })),
    h("div", { class: "chip-group", role: "group", "aria-label": "Lọc nhanh" }, chip("★ Yêu thích", "fav", "filter-fav"), chip("Chờ hoàn thiện", "pending", "filter-pending"),
      showOtherToggle(state.showOther, (on) => { state.showOther = on; setData(state.raw); renderFilterOptions(); renderList(); })));
}

// ---- Panel ----
function highlightFrame(frame) {
  // Capital-letter slots (X, Y, Z) stand out from the fixed words of the frame.
  const out = [];
  String(frame).split(/(\b[XYZ]\b|\.\.\.)/).forEach((part) => out.push(/^(?:[XYZ]|\.\.\.)$/.test(part) ? h("mark", { class: "frame-slot" }, part) : part));
  return out;
}

function panelFor(n) {
  const form = { text: n.text, usage: n.usage ?? "general", func: n.func ?? "", topic: n.topic ?? "", myNote: n.myNote ?? "" };
  const field = (label, el, id) => h("div", { class: "field" }, h("label", { class: "field-label", for: id }, label), el);
  const err = h("p", { class: "form-error", role: "alert", hidden: true });

  const text = h("textarea", { id: "sp-text", class: "input textarea", rows: "3", dataset: { f: "text" } }, form.text);
  text.addEventListener("input", () => { form.text = text.value; });
  // The choices of the open part, plus the value the sentence already has (it may come from the other part).
  const usageChoices = sentenceUsageList(getExam()).slice();
  if (!usageChoices.some((u) => u.value === form.usage)) usageChoices.push({ value: form.usage, label: sentenceUsageLabel(form.usage) });
  const usage = h("select", { id: "sp-usage", class: "input", dataset: { f: "usage" } }, usageChoices.map((u) => opt(u.value, u.label, form.usage === u.value)));
  usage.addEventListener("change", () => { form.usage = usage.value; });
  const func = h("select", { id: "sp-func", class: "input", dataset: { f: "func" } }, opt("", "Chưa chọn", !form.func), ...SENTENCE_FUNCTIONS.map((x) => opt(x.value, x.label, form.func === x.value)));
  func.addEventListener("change", () => { form.func = func.value; });
  const listId = "sp-topics";
  const topic = h("input", { id: "sp-topic", class: "input", type: "text", list: listId, autocomplete: "off", dataset: { f: "topic" }, value: form.topic });
  topic.addEventListener("input", () => { form.topic = topic.value; });
  const myNote = h("textarea", { id: "sp-note", class: "input textarea", rows: "2", dataset: { f: "myNote" } }, form.myNote);
  myNote.addEventListener("input", () => { form.myNote = myNote.value; });

  const save = h("button", { type: "button", class: "btn btn-primary", dataset: { role: "sentence-save" }, onClick: async () => {
    err.hidden = true;
    try {
      const res = await updateSentence(n.id, form);
      if (res.status === "duplicate") {
        err.textContent = "Câu này giống một câu đã có trong Câu hay.";
        err.hidden = false;
        return;
      }
      showToast("Đã lưu thay đổi.");
      document.dispatchEvent(new CustomEvent("elh:data-changed"));
    } catch (e) {
      err.textContent = e.message || "Không lưu được.";
      err.hidden = false;
    }
  } }, "Lưu thay đổi");
  const remove = h("button", { type: "button", class: "btn btn-outline", dataset: { role: "sentence-delete" }, onClick: async () => {
    const ok = await confirmModal({ title: "Xoá câu", danger: true, confirmLabel: "Xoá", message: "Xoá câu này khỏi Câu hay?" });
    if (!ok) return;
    await deleteSentence(n.id);
    closePanel();
    showToast("Đã xoá câu.");
    document.dispatchEvent(new CustomEvent("elh:data-changed"));
  } }, "Xoá");

  const claude = n.enriched ? claudeBlock(n) : h("section", { class: "sent-claude" },
    h("p", { class: "muted" }, "Câu này chưa được Claude hoàn thiện (nghĩa, khung câu, cụm từ, câu ví dụ mới)."),
    h("button", { type: "button", class: "btn btn-outline", dataset: { role: "sentence-enrich" }, onClick: () => openEnrich("sentence", { selectedIds: [n.id] }) }, "Hoàn thiện câu này với Claude"));

  return h("div", { class: "sent-panel" },
    h("div", { class: "sent-panel-top" }, starButton(n), h("span", { class: "muted" }, hasSource(n.source) ? sourceLabel(n.source) : "Không gắn test")),
    h("form", { class: "form", novalidate: true, onSubmit: (e) => e.preventDefault() },
      field("Câu", text, "sp-text"),
      h("div", { class: "sent-two" }, field("Dùng cho", usage, "sp-usage"), field("Chức năng", func, "sp-func")),
      field("Chủ đề", topic, "sp-topic"),
      h("datalist", { id: listId }, state.data.topics.map((t) => h("option", { value: t }))),
      field("Ghi chú của tôi", myNote, "sp-note"),
      err,
      h("div", { class: "sent-actions" }, save, remove)),
    claude);
}

function claudeBlock(n) {
  const phrases = (n.phrases ?? []).map((p, i) => {
    const add = h("button", { type: "button", class: "btn btn-outline btn-sm", dataset: { role: "phrase-add", i: String(i) }, disabled: p.added ? true : null, onClick: async () => {
      add.disabled = true;
      try {
        const res = await addPhraseToVocab(n.id, i);
        showToast(`Đã thêm "${res.word}" vào Vocabulary Bank.`);
        document.dispatchEvent(new CustomEvent("elh:data-changed"));
      } catch (e) {
        add.disabled = false;
        showToast(e.message || "Không thêm được.", "error");
      }
    } }, p.added ? "Đã thêm vào kho" : "Thêm vào Vocabulary Bank");
    return h("li", { class: "sent-phrase" }, h("div", {}, h("strong", {}, p.phrase), p.meaningVi ? h("span", { class: "muted" }, ` · ${p.meaningVi}`) : null), add);
  });
  return h("section", { class: "sent-claude", dataset: { role: "sentence-claude" } },
    h("h3", { class: "sent-h" }, "Nghĩa"), h("p", {}, n.meaningVi),
    h("h3", { class: "sent-h" }, "Khung câu"), h("p", { class: "sent-frame" }, highlightFrame(n.frame)),
    phrases.length ? [h("h3", { class: "sent-h" }, "Cụm từ đáng học"), h("ul", { class: "sent-phrases" }, phrases)] : null,
    h("h3", { class: "sent-h" }, `Ví dụ của Claude${n.exampleTopic ? ` · chủ đề ${n.exampleTopic}` : ""}`), h("p", {}, n.exampleEn));
}

function openPanel(id) {
  const n = state.data.sentences.find((s) => s.id === id);
  if (!n) return;
  state.panelId = id;
  const node = panelFor(n);
  if (state.sheet?.isOpen()) {
    state.sheet.setContent(node);
    return;
  }
  const sheet = openSheet({
    title: sentenceSectionName(getExam()), content: node,
    onClose: () => { if (state.sheet === sheet) { state.sheet = null; state.panelId = null; } },
  });
  state.sheet = sheet;
}

function closePanel() {
  if (state.sheet?.isOpen()) state.sheet.close();
  state.sheet = null;
  state.panelId = null;
}

// ---- Lifecycle ----
async function reload() {
  const data = await loadSentenceData();
  if (!state.active) return;
  setData(data);
  renderFilterOptions();
  renderList();
  if (state.panelId) {
    if (data.sentences.some((s) => s.id === state.panelId)) {
      // Keep what the learner is typing: only refresh the panel when it is not being edited.
      if (!state.sheet?.el.contains(document.activeElement) || document.activeElement.dataset?.role === "phrase-add") openPanel(state.panelId);
    } else closePanel();
  }
}

document.addEventListener("elh:data-changed", () => { if (state.active) reload().catch(() => {}); });
// The part changed: start again with the new part's sentences.
document.addEventListener("elh:exam-changed", () => {
  if (!state.active || !state.raw) return;
  state.showOther = false;
  Object.assign(state.filters, { usage: "", task: "" });
  closePanel();
  setData(state.raw);
  const sw = state.container?.querySelector("[data-role=show-other]");
  if (sw) sw.checked = false;
  const heading = state.container?.querySelector(".page-title");
  if (heading) heading.textContent = sentenceSectionName(getExam());
  renderFilterOptions();
  renderList();
});

export const sentencesView = {
  mount(container, _params, query = {}) {
    state.active = true;
    state.container = container;
    state.data = null;
    state.raw = null;
    state.mine = [];
    state.showOther = false;
    state.filters = { q: "", usage: "", func: "", topic: "", task: "", fav: query.fav === "1", pending: query.pending === "1" };
    const token = ++state.token;

    state.refs.stats = h("p", { class: "vocab-stats" }, "Đang tải…");
    state.refs.list = h("div", { class: "vocab-list" });
    state.refs.enrich = h("button", { type: "button", class: "btn btn-outline", dataset: { role: "enrich-open" }, onClick: () => openEnrich("sentence") }, "Hoàn thiện với Claude");

    container.replaceChildren(h("div", { class: "vocab sentences" },
      vocabTabs("sentences"),
      h("div", { class: "vocab-head" },
        h("div", {}, h("h1", { class: "page-title" }, sentenceSectionName(getExam())), state.refs.stats),
        h("div", { class: "vocab-actions" },
          h("button", { type: "button", class: "btn btn-primary", dataset: { role: "sentence-add" }, onClick: () => openQuickCapture({ tab: "sentence" }) }, "+ Thêm câu"),
          state.refs.enrich)),
      buildFilters(),
      state.refs.list));

    loadSentenceData().then((data) => {
      if (token !== state.token) return;
      setData(data);
      // A link to a sentence of the other part (the "đã có" message) shows it by switching the other part on.
      if (query.id && !state.data.sentences.some((s) => s.id === query.id) && data.sentences.some((s) => s.id === query.id)) {
        state.showOther = true;
        setData(data);
      }
      renderFilterOptions();
      renderList();
      if (query.id) openPanel(query.id);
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
