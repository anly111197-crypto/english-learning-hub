// Writing & Speaking AI in the PTE part (#/ai/pte, step P3, spec 11.10), copy / paste mode. The learner practises on APEUni (not
// here): they paste the question and what they wrote (or the transcript), enter the score the practice site gave, copy the prompt to
// Claude, paste the JSON back, read it in three tabs, and save the ticked mistakes, words and templates. Claude gives no score.
// Below the form: the store of written answers (same question grouped, two tries side by side).
// The view never builds prompts or checks JSON itself: that is js/ai/index.js.
import { h, formatDateVi } from "../components/dom.js";
import { showToast } from "../components/toast.js";
import { createCopyPaste } from "../components/copy-paste.js";
import { startTask } from "../ai/index.js";
import { AiFormatError } from "../ai/schema.js";
import { errorTypeLabel } from "../services/taxonomy.js";
import { countWords } from "../services/practice-run.js";
import { diffWords } from "../services/diff.js";
import { knownSignatures } from "../services/enrich.js";
import { locateErrors, buildTray } from "../services/analysis.js";
import { loadPteStudioData, savePteDraft, savePteAnalysis } from "../services/pte-analysis-ops.js";
import { pctOfLog } from "../services/pte-stats.js";
import { pteTask } from "../services/pte-taxonomy.js";
import {
  PTE_WRITING_TASKS, PTE_SPEAKING_TASKS, kindOfTask, claudeTaskOf, TRAIT_LABELS, wordLimitWarning, pteAnswers, groupAnswers, groupsByTask, buildTemplateRows,
} from "../services/pte-writing.js";
import { DEFAULT_PTE_REF } from "../services/capture-source.js";

const DRAFT_DELAY_MS = 1200;
const COMPARE_MAX_CELLS = 1500000;
const SEVERITY_LABEL = { high: "Nặng", medium: "Vừa", low: "Nhẹ" };

let s = null; // the open screen

const optionEl = (value, label, selected) => h("option", { value: String(value), selected: selected ? true : null }, label);
const field = (label, control, id) => h("div", { class: "field" }, h("label", { class: "field-label", for: id }, label), control);
const taskName = (code) => `${pteTask(code)?.name ?? code} · ${code}`;
const dm = (iso) => (iso ? `${iso.slice(8, 10)}/${iso.slice(5, 7)}` : "");

// ---- Saving what is typed ----
function scheduleSave() {
  clearTimeout(s.saveTimer);
  s.saveTimer = setTimeout(() => flushSave().catch(() => {}), DRAFT_DELAY_MS);
}

// One write at a time, in order: the first save creates the record, the next ones update the same record.
function flushSave() {
  clearTimeout(s.saveTimer);
  const x = s;
  x.chain = x.chain.then(async () => {
    if (!x.text.trim() && !x.id) return null;
    const { sub, scoreErrors } = await savePteDraft({
      id: x.id, taskCode: x.task, ref: x.ref, prompt: x.prompt, text: x.text,
      apeuni: { scoreRaw: x.score.raw, scoreMax: x.score.max, scorePct: x.score.pct },
    });
    x.id = sub.id;
    x.sub = sub;
    showScoreErrors(x, scoreErrors);
    return sub;
  });
  return x.chain;
}

function showScoreErrors(x, errors) {
  if (!x.refs.scoreError) return;
  x.refs.scoreError.textContent = errors.map((e) => e.message).join(" ");
  x.refs.scoreError.hidden = errors.length === 0;
}

// ---- Result ----
function traitList(result) {
  return h("ul", { class: "ai-criteria", dataset: { role: "ai-traits" } }, result.traits.map((t) => h("li", { class: "ai-criterion", dataset: { c: t.key } },
    h("p", { class: "ai-criterion-head" }, h("span", { class: "ai-criterion-name" }, TRAIT_LABELS[t.key] ?? t.key)),
    h("p", { class: "ai-criterion-text" }, t.feedbackVi))));
}

function highlightPanel(result) {
  const { segments, missing } = locateErrors(s.text, result.errors);
  const pop = h("div", { class: "ai-pop", hidden: true, dataset: { role: "ai-pop" }, role: "status" });
  const text = h("p", { class: "ai-hl-text", dataset: { role: "ai-hl-text" } },
    ...segments.map((seg) => {
      if (seg.errorIndex === null) return seg.text;
      const err = result.errors[seg.errorIndex];
      const mark = h("mark", { class: "ai-hl", tabindex: "0", dataset: { i: String(seg.errorIndex), severity: err.severity }, title: err.explanationVi, "aria-label": `Lỗi: ${seg.text}. Sửa thành: ${err.corrected}` }, seg.text);
      const open = () => showPop(pop, result, seg.errorIndex);
      mark.addEventListener("click", open);
      mark.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); open(); } });
      return mark;
    }));
  return h("div", { class: "ai-panel", dataset: { panel: "hl" } },
    h("p", { class: "form-hint" }, "Bấm vào chỗ được tô để xem lỗi."), text, pop,
    missing.length ? h("p", { class: "form-hint", dataset: { role: "ai-missing" } }, `${missing.length} lỗi không tìm thấy vị trí trong bài (bài có thể đã được sửa sau khi phân tích). Các lỗi này vẫn nằm trong khay bên dưới.`) : null);
}

function showPop(pop, result, index) {
  const err = result.errors[index];
  pop.replaceChildren(
    h("p", { class: "ai-pop-line" }, h("span", { class: "ai-pop-wrong" }, err.original), " → ", h("strong", {}, err.corrected)),
    h("p", { class: "ai-pop-meta" }, `${errorTypeLabel(err.type)} · ${err.signature} · ${SEVERITY_LABEL[err.severity]}`),
    h("p", {}, err.explanationVi));
  pop.hidden = false;
}

function comparePanel(result) {
  const { wrong, right } = diffWords(s.text, result.minimalCorrectedText, { maxCells: COMPARE_MAX_CELLS });
  const run = (tokens, cls) => tokens.flatMap((t, i) => [i ? " " : "", t.changed ? h("span", { class: cls }, t.text) : t.text]);
  return h("div", { class: "ai-panel", dataset: { panel: "cmp" } },
    h("p", { class: "form-hint" }, "Chỉ sửa lỗi, giữ nguyên ý và từ của bạn. Cách diễn đạt hay hơn nằm ở tab Bản nâng cấp."),
    h("div", { class: "ai-compare" },
      h("section", {}, h("h3", { class: "ai-compare-title" }, "Bài gốc"), h("p", { class: "ai-compare-text", dataset: { role: "ai-cmp-wrong" } }, ...run(wrong, "ai-del"))),
      h("section", {}, h("h3", { class: "ai-compare-title" }, "Bản sửa tối thiểu"), h("p", { class: "ai-compare-text", dataset: { role: "ai-cmp-right" } }, ...run(right, "ai-ins")))));
}

function upgradePanel(result) {
  return h("div", { class: "ai-panel", dataset: { panel: "b7" } },
    h("p", { class: "form-hint" }, "Bản viết lại tham khảo, giữ ý của bạn. Đây không phải bản sửa lỗi và không phải bài mẫu chính thức."),
    h("p", { class: "ai-band7-text", dataset: { role: "ai-upgrade" } }, result.improvedText));
}

// ---- The three trays and the save bar ----
const rowsOf = () => [...s.tray.errors, ...s.tray.vocab, ...s.templates];
const selectedRows = () => rowsOf().filter((r) => r.checked && !r.saved);

function trayRow(row) {
  const check = h("input", { type: "checkbox", checked: row.checked && !row.saved, disabled: row.saved, dataset: { role: "ai-check" }, "aria-label": `Lưu: ${row.item?.original ?? row.item?.word ?? row.text}` });
  check.addEventListener("change", () => { row.checked = check.checked; refreshSaveBar(); });
  const tag = h("span", { class: `ai-tag${row.saved ? " is-saved" : row.existing ? " is-known" : " is-new"}`, dataset: { role: "ai-label" } }, row.label);
  const it = row.item;
  const body = row.kind === "error"
    ? [h("p", { class: "ai-row-title" }, h("span", { class: "ai-pop-wrong" }, it.original), " → ", h("strong", {}, it.corrected)),
      h("p", { class: "ai-row-meta" }, `${errorTypeLabel(it.type)} · ${it.signature}`), h("p", { class: "ai-row-text" }, it.explanationVi)]
    : row.kind === "vocab"
      ? [h("p", { class: "ai-row-title" }, h("strong", {}, it.word), ` · ${it.pos}`, it.ipa ? ` · ${it.ipa}` : ""), h("p", { class: "ai-row-text" }, it.meaningVi),
        it.collocations.length ? h("p", { class: "ai-row-meta" }, it.collocations.join(" · ")) : null]
      : [h("p", { class: "ai-row-title ai-template" }, row.text)];
  const sev = row.kind === "error" ? h("span", { class: "ai-tag ai-sev", dataset: { severity: it.severity } }, SEVERITY_LABEL[it.severity]) : null;
  return h("label", { class: "ai-row", dataset: { kind: row.kind, index: String(row.index), saved: String(row.saved) } },
    check, h("div", { class: "ai-row-body" }, h("div", { class: "ai-row-tags" }, tag, sev), ...body.filter(Boolean)));
}

function renderTray() {
  const section = (title, rows, role, empty) => h("section", { class: "ai-tray", dataset: { role } },
    h("h3", { class: "ai-tray-title" }, `${title} (${rows.length})`),
    rows.length ? h("div", { class: "ai-rows" }, ...rows.map(trayRow)) : h("p", { class: "muted" }, empty));
  s.refs.tray.replaceChildren(
    section("Lỗi phát hiện", s.tray.errors, "ai-tray-errors", "Claude không thấy lỗi nào."),
    section("Từ vựng nên học", s.tray.vocab, "ai-tray-vocab", "Claude không gợi ý từ nào."),
    section("Template", s.templates, "ai-tray-templates", "Claude không gợi ý câu khung nào."));
  refreshSaveBar();
}

function refreshSaveBar() {
  if (!s.refs.save) return;
  const n = selectedRows().length;
  s.refs.save.textContent = `Lưu kết quả và ${n} mục đã chọn`;
  s.refs.save.disabled = s.saving;
}

function renderResult() {
  const result = s.result;
  s.root.dataset.hasResult = "true";
  s.tray = buildTray(result, { errors: s.data.errors, vocab: s.data.vocab, occurrences: s.data.occurrences, saved: s.sub?.saved });
  s.templates = buildTemplateRows(result.templateTips, s.data.notes, s.sub?.saved?.templates);
  const panels = { hl: highlightPanel(result), cmp: comparePanel(result), b7: upgradePanel(result) };
  const tabs = h("div", { class: "seg ai-tabs", role: "tablist", "aria-label": "Cách xem kết quả" },
    [["hl", "Bài gốc có highlight"], ["cmp", "So sánh gốc–sửa"], ["b7", "Bản nâng cấp"]].map(([id, label]) => h("button", {
      type: "button", class: "seg-btn", role: "tab", dataset: { tab: id }, "aria-selected": String(s.tab === id), onClick: () => { s.tab = id; showTab(); },
    }, label)));
  s.refs.tabs = tabs;
  s.refs.panels = h("div", { class: "ai-panels" }, ...Object.values(panels));
  s.refs.tray = h("div", { class: "ai-trays" });
  s.refs.save = h("button", { type: "button", class: "btn btn-primary", dataset: { role: "ai-save" }, onClick: onSave }, "Lưu kết quả");
  const isSpeaking = kindOfTask(s.task) === "speaking";
  s.refs.result.replaceChildren(
    h("p", { class: "ai-noscore", dataset: { role: "ai-noscore" } }, `Điểm do APEUni chấm. Claude chỉ nhận xét${isSpeaking ? ", không chấm phát âm" : ""}.`),
    ...(isSpeaking ? [h("p", { class: "ai-p-note", dataset: { role: "ai-p-note" } }, "Không chấm phát âm: app chỉ đọc phần chữ, không nghe được giọng của bạn.")] : []),
    ...(result.warnings ?? []).map((w) => h("p", { class: "form-hint ai-warning", dataset: { role: "ai-warning" } }, w)),
    traitList(result), tabs, s.refs.panels, s.refs.tray, h("div", { class: "ai-savebar" }, s.refs.save));
  s.refs.result.hidden = false;
  showTab();
  renderTray();
}

function showTab() {
  for (const b of s.refs.tabs.children) b.setAttribute("aria-selected", String(b.dataset.tab === s.tab));
  for (const p of s.refs.panels.children) p.hidden = p.dataset.panel !== s.tab;
}

async function onSave() {
  if (s.saving) return;
  s.saving = true;
  refreshSaveBar();
  const x = s;
  try {
    await flushSave();
    if (!x.sub?.id) throw new Error("Chưa có bài để lưu.");
    const rows = selectedRows();
    const res = await savePteAnalysis({
      sub: x.sub, result: x.result, errors: rows.filter((r) => r.kind === "error"), vocab: rows.filter((r) => r.kind === "vocab"), templates: rows.filter((r) => r.kind === "template"),
    });
    x.data = await loadPteStudioData();
    x.sub = x.data.submissions.find((r) => r.id === x.sub.id) ?? x.sub;
    document.dispatchEvent(new CustomEvent("elh:data-changed"));
    const parts = [];
    if (res.errors) parts.push(`${res.errors} lỗi${res.mergedErrors ? ` (${res.mergedErrors} cộng vào lỗi có sẵn)` : ""}`);
    if (res.vocab) parts.push(`${res.vocab} từ${res.mergedVocab ? ` (${res.mergedVocab} đã có thẻ)` : ""}`);
    if (res.templates) parts.push(`${res.templates} template`);
    let msg = parts.length ? `Đã lưu ${parts.join(", ")}` : "Đã lưu kết quả phân tích";
    if (res.templatesKnown) msg += ` · ${res.templatesKnown} template đã có trong Template & câu hay`;
    showToast(msg);
    if (s === x) { renderResult(); renderStore(); }
  } catch (e) {
    showToast(e.message || "Không lưu được.", "error");
  } finally {
    x.saving = false;
    if (s === x) refreshSaveBar();
  }
}

// ---- Copy prompt / paste JSON ----
async function onAnalyze() {
  if (!s.task) { showToast("Chọn dạng câu trước.", "error"); s.refs.task.focus(); return; }
  if (!s.text.trim()) {
    showToast(kindOfTask(s.task) === "speaking" ? "Hãy dán phần chữ APEUni nhận dạng được trước." : "Hãy dán bài bạn đã làm trước.", "error");
    s.refs.text.focus();
    return;
  }
  if ((s.task === "WE" || s.task === "SWT") && !s.prompt.trim()) {
    showToast("Hãy gõ đề bài: Claude cần đề để nhận xét Content.", "error");
    s.refs.prompt.focus();
    return;
  }
  const x = s;
  try {
    await flushSave();
    if (s !== x) return;
    const pct = pctOfLog({ scorePct: x.sub?.apeuni?.scorePct, scoreRaw: x.sub?.apeuni?.scoreRaw, scoreMax: x.sub?.apeuni?.scoreMax });
    const session = startTask(claudeTaskOf(x.task), {
      taskCode: x.task, questionText: x.prompt, text: x.text, wordCount: countWords(x.text),
      apeuniPct: pct === null ? undefined : pct, signatures: knownSignatures(x.data.errors),
    });
    const cp = createCopyPaste({ prompt: session.prompt, prefix: "ai", before: [] });
    const read = h("button", {
      type: "button", class: "btn btn-primary", dataset: { role: "ai-read" },
      onClick: () => {
        try {
          x.result = session.accept(cp.getText());
          x.tab = "hl";
          renderResult();
          x.refs.result.scrollIntoView({ block: "start" });
        } catch (e) {
          cp.showError(e instanceof AiFormatError ? e.message : "Không đọc được câu trả lời.");
        }
      },
    }, "Đọc JSON");
    x.refs.panel.replaceChildren(cp.node, h("div", { class: "ai-panel-actions" }, read));
    x.refs.panel.hidden = false;
    cp.node.scrollIntoView({ block: "nearest" });
  } catch (e) {
    showToast(e.message || "Không tạo được prompt.", "error");
  }
}

// ---- The store of written answers ----
function attemptRow(g, a) {
  const picked = (s.picks.get(g.key) ?? []).includes(a.id);
  const check = h("input", { type: "checkbox", checked: picked, dataset: { role: "store-pick" }, "aria-label": `Chọn lần ${dm(a.date)} để so sánh` });
  check.addEventListener("change", () => {
    const list = (s.picks.get(g.key) ?? []).filter((id) => id !== a.id);
    if (check.checked) list.push(a.id);
    s.picks.set(g.key, list.slice(-2)); // two at most: the newest ticks stay
    renderStore();
  });
  return h("li", { class: "store-attempt", dataset: { id: a.id } },
    h("label", { class: "check" }, check),
    h("span", { class: "store-attempt-main" },
      h("strong", { class: "nowrap" }, formatDateVi(a.date).slice(0, 5)),
      ` · ${a.words} từ`, a.scorePct !== null ? ` · APEUni ${a.scorePct}%` : " · chưa có điểm APEUni",
      a.errors !== null ? ` · ${a.errors} lỗi` : " · chưa phân tích"),
    h("a", { class: "btn btn-text btn-sm", href: `#/ai/pte?id=${a.id}`, dataset: { role: "store-open" } }, "Mở"));
}

function compareView(g, ids) {
  const [older, newer] = ids.map((id) => g.attempts.find((a) => a.id === id)).sort((a, b) => String(a.sub.createdAt).localeCompare(String(b.sub.createdAt)));
  const { wrong, right } = diffWords(older.sub.text, newer.sub.text, { maxCells: COMPARE_MAX_CELLS });
  const run = (tokens, cls) => tokens.flatMap((t, i) => [i ? " " : "", t.changed ? h("span", { class: cls }, t.text) : t.text]);
  const head = (a) => `${formatDateVi(a.date)} · ${a.words} từ${a.scorePct !== null ? ` · APEUni ${a.scorePct}%` : ""}${a.errors !== null ? ` · ${a.errors} lỗi` : ""}`;
  return h("div", { class: "ai-compare store-compare", dataset: { role: "store-compare" } },
    h("section", {}, h("h4", { class: "ai-compare-title" }, `Lần trước · ${head(older)}`), h("p", { class: "ai-compare-text", dataset: { role: "store-cmp-old" } }, ...run(wrong, "ai-del"))),
    h("section", {}, h("h4", { class: "ai-compare-title" }, `Lần sau · ${head(newer)}`), h("p", { class: "ai-compare-text", dataset: { role: "store-cmp-new" } }, ...run(right, "ai-ins"))));
}

function renderStore() {
  const groups = groupAnswers(s.data.submissions);
  if (!s.refs.store) return;
  if (groups.length === 0) {
    s.refs.store.replaceChildren(h("p", { class: "muted", dataset: { role: "store-empty" } }, "Chưa có bài nào. Dán bài đầu tiên ở trên."));
    return;
  }
  s.refs.store.replaceChildren(...groupsByTask(groups).map(({ task, groups: list }) => h("section", { class: "store-task", dataset: { task } },
    h("h3", { class: "ai-tray-title" }, `${taskName(task)} (${list.length} đề)`),
    h("ul", { class: "store-groups" }, list.map((g) => {
      const picks = (s.picks.get(g.key) ?? []).filter((id) => g.attempts.some((a) => a.id === id));
      return h("li", { class: "store-group", dataset: { key: g.key, attempts: String(g.attempts.length) } },
        h("p", { class: "store-question", title: g.prompt }, g.prompt || "(không ghi đề)"),
        h("p", { class: "form-hint" }, `${g.attempts.length} lần${g.attempts.length > 1 ? " · tick hai lần để xem cạnh nhau" : ""}`),
        h("ul", { class: "store-attempts" }, g.attempts.map((a) => attemptRow(g, a))),
        picks.length === 2 ? compareView(g, picks) : null,
        h("a", { class: "btn btn-outline btn-sm", href: `#/ai/pte?rewrite=${g.attempts[0].id}`, dataset: { role: "store-rewrite" } }, "Viết lại đề này"));
    })))));
}

// ---- Page ----
function buildForm() {
  const x = s;
  const picker = h("select", { id: "ai-picker", class: "input", dataset: { role: "ai-picker" }, onChange: () => { location.hash = picker.value ? `#/ai/pte?id=${picker.value}` : "#/ai/pte"; } },
    optionEl("", "Bài mới", !x.id),
    ...pteAnswers(x.data.submissions).map((p) => optionEl(p.id, `${p.source.task} · ${p.source.ref || "–"} · ${Number(p.wordCount) || 0} từ · ${p.status === "analyzed" ? "Đã phân tích" : "Nháp"}`, p.id === x.id)));

  const task = h("select", { id: "ai-pte-task", class: "input", dataset: { role: "ai-pte-task" } },
    optionEl("", "Chọn dạng câu", !x.task),
    h("optgroup", { label: "Writing" }, PTE_WRITING_TASKS.map((c) => optionEl(c, taskName(c), x.task === c))),
    h("optgroup", { label: "Speaking (phần chữ APEUni nhận dạng)" }, PTE_SPEAKING_TASKS.map((c) => optionEl(c, taskName(c), x.task === c))));
  const ref = h("input", { id: "ai-pte-ref", class: "input", type: "text", maxlength: "40", autocomplete: "off", spellcheck: "false", dataset: { role: "ai-pte-ref" }, placeholder: "ví dụ: APEUni #1234" });
  ref.value = x.ref;
  ref.addEventListener("focus", () => setTimeout(() => { if (ref.selectionStart === 0 && ref.selectionEnd === ref.value.length) ref.setSelectionRange(ref.value.length, ref.value.length); }, 0));
  const num = (id, role) => h("input", { id, class: "input", type: "number", inputmode: "decimal", step: "any", min: "0", dataset: { role } });
  const raw = num("ai-pte-raw", "ai-pte-raw");
  const max = num("ai-pte-max", "ai-pte-max");
  const pct = num("ai-pte-pct", "ai-pte-pct");
  pct.max = "100";
  raw.value = x.score.raw ?? "";
  max.value = x.score.max ?? "";
  pct.value = x.score.pct ?? "";
  const scoreError = h("p", { class: "form-error", role: "alert", hidden: true, dataset: { role: "ai-pte-score-error" } });

  const label = () => (kindOfTask(x.task) === "speaking" ? "Câu hỏi hoặc ghi chú (bạn tự gõ, chỉ lưu trong dữ liệu riêng của bạn)" : "Đề bài (bạn tự gõ, chỉ lưu trong dữ liệu riêng của bạn)");
  const prompt = h("textarea", { id: "ai-prompt", class: "input textarea ai-textarea", rows: "3", dataset: { role: "ai-prompt" }, placeholder: "Gõ hoặc dán đề bài ngắn (với Describe Image: mô tả ngắn hình)" });
  prompt.value = x.prompt;
  const text = h("textarea", {
    id: "ai-text", class: "input textarea ai-textarea ai-main-text", rows: "12", dataset: { role: "ai-text" },
    placeholder: "Bài bạn đã làm trên APEUni (Speaking: phần chữ APEUni nhận dạng được)", spellcheck: "false", autocorrect: "off", autocapitalize: "off", autocomplete: "off",
  });
  text.value = x.text;
  const count = h("span", { class: "ai-count nowrap", dataset: { role: "ai-count" } });
  const limit = h("p", { class: "ai-limit", hidden: true, role: "status", dataset: { role: "ai-limit" } });
  const speakNote = h("p", { class: "form-hint", dataset: { role: "ai-nospeech" }, hidden: kindOfTask(x.task) !== "speaking" }, "Không chấm phát âm: Claude chỉ đọc phần chữ (nội dung, template, ngữ pháp, từ vựng).");
  const promptLabel = h("label", { class: "field-label", for: "ai-prompt" }, label());
  const refresh = () => {
    const w = wordLimitWarning(x.task, x.text);
    count.textContent = `${w.words} từ`;
    limit.textContent = w.messages.join(" ");
    limit.hidden = w.level !== "warn";
    limit.dataset.level = w.level;
    speakNote.hidden = kindOfTask(x.task) !== "speaking";
    promptLabel.textContent = label();
  };

  task.addEventListener("change", () => { x.task = task.value; refresh(); scheduleSave(); });
  ref.addEventListener("input", () => { x.ref = ref.value; scheduleSave(); });
  for (const [el, key] of [[raw, "raw"], [max, "max"], [pct, "pct"]]) {
    el.addEventListener("input", () => { x.score[key] = el.value; scheduleSave(); });
  }
  prompt.addEventListener("input", () => { x.prompt = prompt.value; scheduleSave(); });
  text.addEventListener("input", () => { x.text = text.value; refresh(); scheduleSave(); });

  x.refs = {
    ...x.refs, task, text, prompt, scoreError, panel: h("div", { class: "ai-copy-panel", hidden: true, dataset: { role: "ai-panel" } }),
    result: h("section", { class: "ai-result", hidden: true, dataset: { role: "ai-result" }, "aria-label": "Kết quả" }), store: h("div", { class: "store", dataset: { role: "store" } }),
  };
  refresh();
  return h("section", { class: "ai-input", "aria-label": "Bài của bạn" },
    field("Bài đã lưu", picker, "ai-picker"),
    h("div", { class: "ai-source ai-source-pte" }, field("Dạng câu", task, "ai-pte-task"), field("Số câu APEUni (mã đề)", ref, "ai-pte-ref")),
    h("div", { class: "field" },
      h("p", { class: "field-label" }, "Điểm APEUni (không bắt buộc)"),
      h("div", { class: "pte-score" }, field("Điểm thô", raw, "ai-pte-raw"), field("Tối đa", max, "ai-pte-max"), field("hoặc %", pct, "ai-pte-pct")),
      h("p", { class: "form-hint" }, "Điểm do APEUni chấm, bạn tự nhập: thô / tối đa (app tính %), hoặc chỉ phần trăm."), scoreError),
    h("div", { class: "field" }, promptLabel, prompt),
    h("div", { class: "field" },
      h("div", { class: "ai-text-head" }, h("label", { class: "field-label", for: "ai-text" }, "Bài làm / phần chữ APEUni"), count),
      text, limit),
    speakNote,
    h("div", { class: "ai-analyze" }, h("button", { type: "button", class: "btn btn-primary", dataset: { role: "ai-analyze" }, onClick: onAnalyze }, "Phân tích với Claude")),
    x.refs.panel);
}

async function start(container, query) {
  const x = {
    container, root: null, refs: {}, id: null, sub: null, data: null, result: null, tab: "hl", tray: null, templates: [], saving: false,
    task: "", ref: DEFAULT_PTE_REF, score: { raw: "", max: "", pct: "" }, prompt: "", text: "", saveTimer: null, chain: Promise.resolve(), picks: new Map(),
  };
  s = x;
  container.replaceChildren(h("p", { class: "muted" }, "Đang tải…"));
  try {
    x.data = await loadPteStudioData();
  } catch (err) {
    if (s === x) container.replaceChildren(h("p", { class: "form-error" }, `Không đọc được dữ liệu: ${err.message}`));
    return;
  }
  if (s !== x) return;

  const find = (id) => pteAnswers(x.data.submissions).find((r) => r.id === id) ?? null;
  const sub = query?.id ? find(query.id) : null;
  if (query?.id && !sub) showToast("Không tìm thấy bài này.", "error");
  if (sub) {
    const a = sub.apeuni ?? {};
    Object.assign(x, { id: sub.id, sub, task: sub.source.task, ref: sub.source.ref ?? "", prompt: sub.prompt ?? "", text: sub.text ?? "" });
    x.score = { raw: a.scoreRaw ?? "", max: a.scoreMax ?? "", pct: a.scoreRaw === null || a.scoreRaw === undefined ? (a.scorePct ?? "") : "" };
  }
  // "Viết lại đề này": a new answer to the same question (same type, question and reference); the answer and the score start empty.
  const again = query?.rewrite && !sub ? find(query.rewrite) : null;
  if (again) Object.assign(x, { task: again.source.task, ref: again.source.ref ?? DEFAULT_PTE_REF, prompt: again.prompt ?? "" });

  const form = buildForm();
  x.root = h("div", { class: "ai ai-pte", dataset: { mode: "pte", hasResult: "false" } },
    h("h1", { class: "page-title" }, "Writing & Speaking AI"),
    h("p", { class: "page-sub" }, "Làm bài trên APEUni, rồi dán bài đã làm vào đây: Claude chỉ nhận xét (điểm do APEUni chấm), bạn lưu lỗi, từ và template vào sổ tay."),
    h("div", { class: "ai-layout" }, form, x.refs.result),
    h("section", { class: "store-section", "aria-label": "Kho bài viết" }, h("h2", { class: "section-title" }, "Kho bài viết"), x.refs.store));
  container.replaceChildren(x.root);
  renderStore();
  if (again) { showToast("Đề đã được điền sẵn. Dán bài làm mới của bạn."); x.refs.text.focus(); }

  if (sub?.status === "analyzed" && sub.result) {
    x.result = { warnings: [], templateTips: [], vocabularySuggestions: [], ...sub.result };
    renderResult();
  }
}

function stop() {
  if (!s) return;
  const x = s;
  clearTimeout(x.saveTimer);
  if (x.text.trim() || x.id) flushSave().catch(() => {}); // leaving: do not lose the last words
  s = null;
}

export const aiPteView = {
  mount(container, _params, query = {}) {
    stop();
    start(container, query);
  },
  unmount: stop,
};
