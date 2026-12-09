// "Hôm nay bạn luyện gì?" (#/start, spec 11.2): the two parts of the app, IELTS and PTE. Shown when the app is opened
// (once per browser tab session) and from the "Phần: ... ⇄" button. Keys 1 / 2 choose.
import { h } from "../components/dom.js";
import { EXAMS, getExam, setExam, examLabel, routeExam } from "../services/exam.js";

const SUB = { ielts: "Cambridge 10–19", pte: "PTE Academic" };

const state = { active: false, keyHandler: null };

// Where to go after the choice: the page that was asked for (#/start?next=/vocab?due=1), unless it belongs to the other
// part (the choice wins), else the Dashboard.
export function afterChoice(next, exam) {
  if (typeof next !== "string" || !next.startsWith("/") || next.startsWith("//") || /^\/start(\?|$|\/)/.test(next)) return "#/";
  const owner = routeExam(next.split("?")[0]);
  return owner && owner !== exam ? "#/" : `#${next}`;
}

export const startView = {
  mount(container, _params, query = {}) {
    state.active = true;
    const last = getExam();
    const choose = (exam) => {
      setExam(exam);
      location.hash = afterChoice(query.next, exam);
    };
    const cards = EXAMS.map((exam, i) => h("button", {
      type: "button", class: `exam-card${exam === last ? " is-last" : ""}`, dataset: { exam }, onClick: () => choose(exam),
    },
    h("span", { class: "exam-card-name" }, examLabel(exam)),
    h("span", { class: "exam-card-sub" }, SUB[exam]),
    h("kbd", { class: "kbd" }, String(i + 1))));

    container.replaceChildren(h("div", { class: "start" },
      h("p", { class: "start-brand" }, "English Hub"),
      h("h1", { class: "start-title" }, "Hôm nay bạn luyện gì?"),
      h("div", { class: "exam-cards", role: "group", "aria-label": "Chọn phần luyện" }, cards),
      h("p", { class: "start-hint muted" }, "Mỗi phần chỉ hiện dữ liệu của mình. Có thể đổi phần bất cứ lúc nào bằng nút “Phần” ở đầu thanh bên.")));

    state.keyHandler = (e) => {
      if (!state.active || e.ctrlKey || e.metaKey || e.altKey || e.repeat || e.isComposing) return;
      const exam = e.key === "1" ? EXAMS[0] : e.key === "2" ? EXAMS[1] : null;
      if (exam) {
        e.preventDefault();
        choose(exam);
      }
    };
    document.addEventListener("keydown", state.keyHandler);
    // The router moves the focus to the page after mount: put it on the last choice afterwards.
    setTimeout(() => { if (state.active) container.querySelector(`.exam-card[data-exam="${last}"]`)?.focus(); }, 0);
  },

  unmount() {
    state.active = false;
    if (state.keyHandler) document.removeEventListener("keydown", state.keyHandler);
    state.keyHandler = null;
  },
};
