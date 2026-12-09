// The two forms of PTE Practice (step P2): "Ghi buổi luyện" (one practice session of a question type) and "Thi thử" (a mock test).
// Enter saves. Nothing is written when the check fails: the messages (Vietnamese) come from services/pte-stats.js.
import { h, todayIso } from "./dom.js";
import { openModal } from "./modal.js";
import { showToast } from "./toast.js";
import { saveLog, saveMock } from "../services/pte-ops.js";
import { PTE_PARTS, pteTasksOfPart } from "../services/pte-taxonomy.js";
import { MAX_REF_CHARS, MOCK_FIELDS, MOCK_LABELS, MOCK_MIN, MOCK_MAX } from "../services/pte-stats.js";

const field = (id, label, control, hint, error) => h("div", { class: "field" },
  h("label", { class: "field-label", for: id }, label), control, hint ? h("p", { class: "form-hint" }, hint) : null, error);
const err = (name) => h("p", { class: "form-error", role: "alert", hidden: true, dataset: { error: name } });
const num = (id, role, extra = {}) => h("input", { id, class: "input", type: "number", inputmode: "decimal", step: "any", dataset: { role }, ...extra });

// Shows the problems under their fields (the first field with a problem gets the focus).
function showErrors(errors, list) {
  for (const e of Object.values(errors)) { e.hidden = true; e.textContent = ""; }
  let first = null;
  for (const { field: f, message } of list) {
    const el = errors[f];
    if (el) {
      el.textContent = message;
      el.hidden = false;
      first ??= el;
    }
  }
  first?.closest(".field")?.querySelector("input, select, textarea")?.focus();
}

// log: a stored practice log to edit, or null for a new one. task: the question type to start from (a card of the grid).
export function openLogForm({ log = null, task = null, onSaved } = {}) {
  const taskSel = h("select", { id: "pl-task", class: "input", dataset: { role: "pl-task" } },
    h("option", { value: "" }, "Chọn dạng câu"),
    PTE_PARTS.map((part) => h("optgroup", { label: part.label }, pteTasksOfPart(part.value).map((t) => h("option", { value: t.code }, `${t.name} · ${t.code}`)))));
  taskSel.value = log?.task ?? task ?? "";
  const date = h("input", { id: "pl-date", class: "input", type: "date", max: todayIso(), dataset: { role: "pl-date" } });
  date.value = log?.date ?? todayIso();
  const items = num("pl-items", "pl-items", { step: "1", min: "1", inputmode: "numeric" });
  items.value = String(log?.items ?? 1);
  const raw = num("pl-raw", "pl-raw", { min: "0" });
  const max = num("pl-max", "pl-max", { min: "0" });
  const pct = num("pl-pct", "pl-pct", { min: "0", max: "100" });
  if (log?.scoreRaw !== null && log?.scoreRaw !== undefined) { raw.value = String(log.scoreRaw); max.value = String(log.scoreMax); }
  else if (log?.scorePct !== null && log?.scorePct !== undefined) pct.value = String(log.scorePct);
  const minutes = num("pl-min", "pl-min", { step: "1", min: "0", inputmode: "numeric" });
  if (log?.durationMin !== null && log?.durationMin !== undefined) minutes.value = String(log.durationMin);
  const ref = h("input", { id: "pl-ref", class: "input", type: "text", maxlength: String(MAX_REF_CHARS), autocomplete: "off", placeholder: "ví dụ: APEUni #1234 hoặc Mock 3", dataset: { role: "pl-ref" } });
  ref.value = log?.ref ?? "";
  const note = h("input", { id: "pl-note", class: "input", type: "text", autocomplete: "off", placeholder: "không bắt buộc", dataset: { role: "pl-note" } });
  note.value = log?.note ?? "";

  const errors = { task: err("task"), date: err("date"), items: err("items"), scoreRaw: err("scoreRaw"), scoreMax: err("scoreMax"), scorePct: err("scorePct"), durationMin: err("durationMin") };
  const formError = h("p", { class: "form-error", role: "alert", hidden: true, dataset: { error: "form" } });
  let busy = false;

  async function submit(e) {
    e.preventDefault();
    if (busy) return;
    busy = true;
    formError.hidden = true;
    try {
      const res = await saveLog({
        task: taskSel.value, date: date.value, items: items.value, scoreRaw: raw.value, scoreMax: max.value, scorePct: pct.value,
        durationMin: minutes.value, ref: ref.value, note: note.value,
      }, { id: log?.id ?? null });
      if (!res.ok) { showErrors(errors, res.errors); return; }
      modal.close();
      showToast(log ? "Đã sửa buổi luyện." : "Đã ghi buổi luyện.");
      document.dispatchEvent(new CustomEvent("elh:data-changed"));
      await onSaved?.(res.saved);
    } catch (e2) {
      formError.textContent = e2.message || "Không lưu được.";
      formError.hidden = false;
    } finally {
      busy = false;
    }
  }

  const form = h("form", { id: "pte-log-form", class: "form pte-form", novalidate: true, onSubmit: submit },
    field("pl-task", "Dạng câu", taskSel, null, errors.task),
    h("div", { class: "form-two" },
      field("pl-date", "Ngày", date, null, errors.date),
      field("pl-items", "Số câu đã làm", items, null, errors.items)),
    h("div", { class: "field" },
      h("p", { class: "field-label" }, "Điểm (không bắt buộc)"),
      h("div", { class: "pte-score" },
        field("pl-raw", "Điểm thô", raw, null, errors.scoreRaw),
        field("pl-max", "Tối đa", max, null, errors.scoreMax),
        field("pl-pct", "hoặc %", pct, null, errors.scorePct)),
      h("p", { class: "form-hint" }, "Nhập điểm thô và điểm tối đa (app tự tính %), hoặc chỉ nhập phần trăm do nền tảng luyện đề trả về.")),
    h("div", { class: "form-two" },
      field("pl-min", "Số phút (không bắt buộc)", minutes, null, errors.durationMin),
      field("pl-ref", "Mã đề / ghi chú nguồn", ref)),
    field("pl-note", "Ghi chú", note),
    formError);
  const footer = h("div", { class: "modal-actions" },
    h("button", { type: "button", class: "btn btn-text", onClick: () => modal.close() }, "Hủy"),
    h("button", { type: "submit", form: "pte-log-form", class: "btn btn-primary", dataset: { role: "pl-save" } }, "Lưu (Enter)"));
  const modal = openModal({ title: log ? "Sửa buổi luyện" : "Ghi buổi luyện", content: form, footer });
  (taskSel.value ? items : taskSel).focus();
  return modal;
}

// mock: a stored mock test to edit, or null for a new one.
export function openMockForm({ mock = null, onSaved } = {}) {
  const date = h("input", { id: "pm-date", class: "input", type: "date", max: todayIso(), dataset: { role: "pm-date" } });
  date.value = mock?.date ?? todayIso();
  const scores = Object.fromEntries(MOCK_FIELDS.map((f) => {
    const el = h("input", { id: `pm-${f}`, class: "input", type: "number", inputmode: "numeric", step: "1", min: String(MOCK_MIN), max: String(MOCK_MAX), dataset: { role: `pm-${f}` } });
    if (mock?.[f] !== undefined && mock?.[f] !== null) el.value = String(mock[f]);
    return [f, el];
  }));
  const ref = h("input", { id: "pm-ref", class: "input", type: "text", maxlength: String(MAX_REF_CHARS), autocomplete: "off", placeholder: "tên đề hoặc nền tảng", dataset: { role: "pm-ref" } });
  ref.value = mock?.ref ?? "";
  const note = h("input", { id: "pm-note", class: "input", type: "text", autocomplete: "off", placeholder: "không bắt buộc", dataset: { role: "pm-note" } });
  note.value = mock?.note ?? "";

  const errors = { date: err("date"), ...Object.fromEntries(MOCK_FIELDS.map((f) => [f, err(f)])) };
  const formError = h("p", { class: "form-error", role: "alert", hidden: true, dataset: { error: "form" } });
  let busy = false;

  async function submit(e) {
    e.preventDefault();
    if (busy) return;
    busy = true;
    formError.hidden = true;
    try {
      const res = await saveMock({ date: date.value, ...Object.fromEntries(MOCK_FIELDS.map((f) => [f, scores[f].value])), ref: ref.value, note: note.value }, { id: mock?.id ?? null });
      if (!res.ok) { showErrors(errors, res.errors); return; }
      modal.close();
      showToast(mock ? "Đã sửa lần thi thử." : "Đã ghi lần thi thử.");
      document.dispatchEvent(new CustomEvent("elh:data-changed"));
      await onSaved?.(res.saved);
    } catch (e2) {
      formError.textContent = e2.message || "Không lưu được.";
      formError.hidden = false;
    } finally {
      busy = false;
    }
  }

  const form = h("form", { id: "pte-mock-form", class: "form pte-form", novalidate: true, onSubmit: submit },
    field("pm-date", "Ngày thi thử", date, null, errors.date),
    h("div", { class: "pte-score pte-score-5" }, MOCK_FIELDS.map((f) => field(`pm-${f}`, MOCK_LABELS[f], scores[f], null, errors[f]))),
    h("p", { class: "form-hint" }, `Số nguyên từ ${MOCK_MIN} đến ${MOCK_MAX}. Overall nhập theo điểm nền tảng trả về (không phải trung bình bốn kỹ năng).`),
    field("pm-ref", "Tên đề / nền tảng", ref),
    field("pm-note", "Ghi chú", note),
    formError);
  const footer = h("div", { class: "modal-actions" },
    h("button", { type: "button", class: "btn btn-text", onClick: () => modal.close() }, "Hủy"),
    h("button", { type: "submit", form: "pte-mock-form", class: "btn btn-primary", dataset: { role: "pm-save" } }, "Lưu (Enter)"));
  const modal = openModal({ title: mock ? "Sửa lần thi thử" : "Thi thử", content: form, footer });
  scores.overall.focus();
  return modal;
}
