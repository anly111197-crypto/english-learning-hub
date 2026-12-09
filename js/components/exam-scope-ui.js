// Small pieces shared by the Vocabulary Bank, the Grammar Notebook and Câu hay (step P1b): the "show the other part"
// switch, the tag + button on an item of the other part, and the "Dạng câu" filter of the PTE part.
import { h } from "./dom.js";
import { showToast } from "./toast.js";
import { getExam, examLabel, examsOf, inExam } from "../services/exam.js";
import { addToThisPart } from "../services/exam-ops.js";
import { PTE_PARTS, pteTasksOfPart } from "../services/pte-taxonomy.js";

// "Hiện cả mục của phần kia": off by default and not remembered (each page starts with it off).
export function showOtherToggle(checked, onChange) {
  const input = h("input", { type: "checkbox", dataset: { role: "show-other" }, checked: checked ? true : null });
  input.addEventListener("change", () => onChange(input.checked));
  return h("label", { class: "exam-toggle nowrap" }, input, h("span", {}, "Hiện cả mục của phần kia"));
}

// The "Dạng câu" filter (22 types, grouped like in quick capture). Used in the PTE part instead of the Cam / Test filters.
export function taskSelect(value, onChange) {
  const sel = h("select", { class: "input", "aria-label": "Lọc theo dạng câu", dataset: { filter: "task" } },
    h("option", { value: "", selected: !value ? true : null }, "Mọi dạng câu"),
    PTE_PARTS.map((part) => h("optgroup", { label: part.label },
      pteTasksOfPart(part.value).map((t) => h("option", { value: t.code, selected: value === t.code ? true : null }, `${t.name} · ${t.code}`)))));
  sel.addEventListener("change", () => onChange(sel.value));
  return sel;
}

// null for an item of the open part. For an item of the other part: its label(s) and a button that adds the open part.
// store: "vocab" | "errors" | "notes".
export function otherPartTag(record, store, exam = getExam()) {
  if (inExam(record, exam)) return null;
  const add = h("button", { type: "button", class: "btn btn-outline btn-sm exam-add", dataset: { role: "add-to-part" }, onClick: async (e) => {
    e.stopPropagation();
    add.disabled = true;
    try {
      await addToThisPart(store, record.id, exam);
      showToast(`Đã thêm vào phần ${examLabel(exam)}.`);
      document.dispatchEvent(new CustomEvent("elh:data-changed"));
    } catch (err) {
      add.disabled = false;
      showToast(err.message || "Không thêm được.", "error");
    }
  } }, "Thêm vào phần này");
  return h("span", { class: "exam-other" },
    examsOf(record).map((e) => h("span", { class: "chip nowrap", dataset: { role: "exam-tag" } }, examLabel(e))), " ", add);
}
