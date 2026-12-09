// Two pages of the same area: "Từ vựng" (#/vocab) and "Câu hay" (#/vocab/sentences). active: "words" | "sentences".
import { h } from "./dom.js";
import { getExam } from "../services/exam.js";
import { sentenceSectionName } from "../services/taxonomy.js";

export function vocabTabs(active) {
  const tab = (id, href, label) => h("a", { class: "seg-btn vocab-tab", href, dataset: { tab: id }, "aria-current": active === id ? "page" : null }, label);
  return h("nav", { class: "seg seg-small vocab-tabs", "aria-label": "Từ vựng và câu hay" },
    tab("words", "#/vocab", "Từ vựng"), tab("sentences", "#/vocab/sentences", sentenceSectionName(getExam())));
}
