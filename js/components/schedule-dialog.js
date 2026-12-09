// "Cài đặt lịch": exam date, study days, minutes per session, session kind and book order (spec 5.1).
import { h } from "./dom.js";
import { openModal } from "./modal.js";
import { showToast } from "./toast.js";
import { saveSchedule } from "../services/schedule-ops.js";
import { savePteSchedule } from "../services/pte-ops.js";
import { normalizeSettings, WEEKDAY_LABELS, MIN_SESSION_MINUTES, WARMUP_MINUTES } from "../services/schedule.js";
import { normalizePteSettings } from "../services/pte-schedule.js";
import { TARGET_MIN, TARGET_MAX } from "../services/pte-stats.js";

// exam "ielts": the Cambridge schedule (key "schedule"); exam "pte": the PTE schedule (key "schedule-pte": target, exam date,
// days, minutes; no session kind and no book order). current: the stored record or null; today: "YYYY-MM-DD"; onSaved(): runs after a save.
export function openScheduleDialog({ current, today, onSaved, exam = "ielts" }) {
  const pte = exam === "pte";
  const s = pte ? normalizePteSettings(current) : normalizeSettings(current);
  const targetInput = pte ? h("input", { type: "number", id: "sch-target", class: "input", inputmode: "numeric", step: "1", min: String(TARGET_MIN), max: String(TARGET_MAX), dataset: { role: "sch-target" } }) : null;
  if (targetInput) targetInput.value = String(s.target);

  const examInput = h("input", { type: "date", id: "sch-exam", class: "input", dataset: { role: "sch-exam" } });
  examInput.value = s.examDate;
  const minutesInput = h("input", { type: "number", id: "sch-minutes", class: "input", inputmode: "numeric", step: "5", dataset: { role: "sch-minutes" } });
  minutesInput.value = String(s.minutes);

  const dayBoxes = Object.entries(WEEKDAY_LABELS).map(([n, label]) => {
    const box = h("input", { type: "checkbox", dataset: { day: n } });
    box.checked = s.days.includes(Number(n));
    return h("label", { class: "sch-day" }, box, h("span", {}, label));
  });

  const radio = (name, value, label, checked) => {
    const r = h("input", { type: "radio", name, dataset: { value } });
    r.checked = checked;
    return h("label", { class: "sch-radio" }, r, h("span", {}, label));
  };
  const modeRadios = pte ? [] : [radio("sch-mode", "skill", "Mỗi buổi 1 kỹ năng", s.mode === "skill"), radio("sch-mode", "test", "Cả test 4 kỹ năng", s.mode === "test")];
  const orderRadios = pte ? [] : [radio("sch-order", "new", "Cam mới trước (19 → 10)", s.order === "new"), radio("sch-order", "old", "Cam cũ trước (10 → 19)", s.order === "old")];

  const err = (field) => h("p", { class: "form-error", role: "alert", hidden: true, dataset: { error: field } });
  const errors = { examDate: err("examDate"), days: err("days"), minutes: err("minutes"), target: err("target") };
  const formError = h("p", { class: "form-error", role: "alert", hidden: true, dataset: { error: "form" } });

  const picked = (radios) => radios.map((l) => l.querySelector("input")).find((r) => r.checked)?.dataset.value;
  const showErrors = (list) => {
    for (const e of Object.values(errors)) { e.hidden = true; e.textContent = ""; }
    formError.hidden = true;
    for (const { field, message } of list) {
      const el = errors[field];
      if (el) { el.textContent = message; el.hidden = false; }
    }
  };

  let busy = false;
  async function submit(e) {
    e.preventDefault();
    if (busy) return;
    busy = true;
    try {
      const base = {
        examDate: examInput.value,
        days: dayBoxes.map((l) => l.querySelector("input")).filter((b) => b.checked).map((b) => Number(b.dataset.day)),
        minutes: minutesInput.value,
      };
      const result = pte
        ? await savePteSchedule({ ...base, target: targetInput.value }, today)
        : await saveSchedule({ ...base, mode: picked(modeRadios), order: picked(orderRadios) }, today);
      if (!result.ok) { showErrors(result.errors); return; }
      modal.close();
      showToast(pte ? "Đã lưu lịch PTE." : "Đã lưu lịch học.");
      document.dispatchEvent(new CustomEvent("elh:data-changed"));
      await onSaved?.();
    } catch (err) {
      formError.textContent = err.message || "Không lưu được.";
      formError.hidden = false;
    } finally {
      busy = false;
    }
  }

  const field = (id, label, control, hint, error) => h("div", { class: "field" },
    h("label", { class: "field-label", for: id }, label), control, hint ? h("p", { class: "form-hint" }, hint) : null, error);

  const form = h("form", { id: "schedule-form", class: "form sch-form", novalidate: true, onSubmit: submit },
    pte ? field("sch-target", "Mục tiêu điểm PTE", targetInput, `Điểm Overall mục tiêu, từ ${TARGET_MIN} đến ${TARGET_MAX} (mặc định 65). Dùng để so với lần thi thử gần nhất.`, errors.target) : null,
    field("sch-exam", "Ngày thi dự kiến", examInput, "Để trống nếu chưa có: lịch xếp đều, không có hạn chót.", errors.examDate),
    h("div", { class: "field" },
      h("p", { class: "field-label" }, "Ngày học trong tuần"),
      h("div", { class: "sch-days", role: "group", "aria-label": "Ngày học trong tuần" }, dayBoxes), errors.days),
    field("sch-minutes", "Số phút mỗi buổi", minutesInput, `Tối thiểu ${MIN_SESSION_MINUTES} phút, đã gồm ${WARMUP_MINUTES} phút khởi động.`, errors.minutes),
    pte ? null : h("div", { class: "field" }, h("p", { class: "field-label" }, "Kiểu buổi"), h("div", { class: "sch-radios", role: "radiogroup", "aria-label": "Kiểu buổi" }, modeRadios)),
    pte ? null : h("div", { class: "field" }, h("p", { class: "field-label" }, "Thứ tự"), h("div", { class: "sch-radios", role: "radiogroup", "aria-label": "Thứ tự" }, orderRadios)),
    h("p", { class: "form-hint" }, "Bài đã có điểm được bỏ qua. Lịch tính lại mỗi lần mở Dashboard: bỏ lỡ một buổi thì phần còn lại tự dời sang buổi học kế tiếp."),
    formError);

  const footer = h("div", { class: "modal-actions" },
    h("button", { type: "button", class: "btn btn-text", onClick: () => modal.close() }, "Hủy"),
    h("button", { type: "submit", form: "schedule-form", class: "btn btn-primary", dataset: { role: "sch-save" } }, "Lưu lịch"));
  const modal = openModal({ title: pte ? "Cài đặt lịch PTE" : "Cài đặt lịch", content: form, footer });
  return modal;
}
