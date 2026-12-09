import { addRoute, initRouter, setRouteGuard } from "./router.js";
import { startView } from "./views/start.js";
import { ptePracticeView } from "./views/pte-practice.js";
import { getExam, setExam, examLabel, isExamChosen, routeExam } from "./services/exam.js";
import { showToast } from "./components/toast.js";
import { sentenceSectionName } from "./services/taxonomy.js";
import { placeholderView } from "./views/placeholder.js";
import { dashboardView } from "./views/dashboard.js";
import { devView } from "./views/dev.js";
import { practiceView } from "./views/practice.js";
import { practiceRunView } from "./views/practice-run.js";
import { practiceNotebooksView } from "./views/practice-notebooks.js";
import { aiWritingView, aiSpeakingView } from "./views/ai-studio.js";
import { aiPteView } from "./views/ai-pte.js";
import { exerciseView } from "./views/exercise.js";
import { vocabView } from "./views/vocab.js";
import { sentencesView } from "./views/sentences.js";
import { errorsView } from "./views/errors.js";
import { warmupView } from "./views/warmup.js";
import { initQuickCapture } from "./components/quick-capture.js";
import { mountBackupControls } from "./components/backup-ui.js";
import { mountSyncStatus } from "./components/sync-ui.js";
import { initSync } from "./services/sync-controller.js";

const ROUTES = [
  { path: "/",                    key: "dashboard",          nav: "dashboard", title: "Dashboard" },
  { path: "/practice",            key: "practice",           nav: "practice",  title: "Cambridge Practice" },
  { path: "/practice/notebooks",  key: "practice-notebooks", nav: "practice",  title: "Cambridge Practice · Notebook & tài liệu" },
  { path: "/ai/writing",          key: "ai-writing",         nav: "ai",        title: "Writing & Speaking AI" },
  { path: "/ai/speaking",         key: "ai-speaking",        nav: "ai",        title: "Writing & Speaking AI" },
  { path: "/ai/pte",              key: "ai-pte",             nav: "ai",        title: "Writing & Speaking AI · PTE" },
  { path: "/vocab",               key: "vocab",              nav: "vocab",     title: "Vocabulary Bank" },
  { path: "/vocab/sentences",    key: "sentences",         nav: "vocab",     title: () => sentenceSectionName(getExam()) },
  { path: "/errors",              key: "errors",             nav: "errors",    title: "Grammar Notebook" },
  { path: "/start",              key: "start",              nav: null,        title: "Chọn phần" },
  { path: "/pte",                key: "pte",                nav: "practice",  title: "PTE Practice" },
  { path: "/warmup",              key: "warmup",             nav: null,        title: "Khởi động 15'" },
];

const VIEWS = {
  dashboard: dashboardView,
  practice: practiceView,
  "practice-notebooks": practiceNotebooksView,
  "ai-writing": aiWritingView,
  "ai-speaking": aiSpeakingView,
  "ai-pte": aiPteView,
  vocab: vocabView,
  sentences: sentencesView,
  errors: errorsView,
  warmup: warmupView,
  start: startView,
  pte: ptePracticeView,
};
for (const r of ROUTES) addRoute(r.path, { ...r, view: VIEWS[r.key] ?? placeholderView(r.title) });

// Test panel over the matrix: same view object as "/practice", so the page is not rebuilt.
addRoute("/practice/:book/:test", {
  key: "practice-test",
  nav: "practice",
  title: (p) => `Cam ${p.book} · Test ${p.test}`,
  view: practiceView,
  fallback: "/practice",
  validate: (p) => /^(1\d)$/.test(p.book) && /^[1-4]$/.test(p.test),
});

// In-app practice screen (spec 5.9). Full screen: the nav and the FAB are hidden by css/practice-run.css.
addRoute("/practice/:book/:test/:skill", {
  key: "practice-run",
  nav: "practice",
  title: (p) => `Luyện Cam ${p.book} Test ${p.test} · ${({ L: "Listening", R: "Reading", W: "Writing" })[p.skill]}`,
  view: practiceRunView,
  fallback: "/practice",
  validate: (p) => /^(1\d)$/.test(p.book) && /^[1-4]$/.test(p.test) && /^[LRW]$/.test(p.skill),
});

// Exercise made from mistakes (spec 5.8, step 8c): one question at a time, then the result.
addRoute("/errors/exercise/:id", { key: "exercise", nav: "errors", title: "Bài tập từ lỗi", view: exerciseView, fallback: "/errors" });

// Dev tools exist only when the page is opened with ?dev=1 (the query comes before the #).
if (new URLSearchParams(location.search).get("dev") === "1") {
  addRoute("/dev", { key: "dev", nav: null, title: "Dev", view: devView });
}

// ---- The part of the app: IELTS or PTE (spec 11.2) ----
// The second nav item follows the part; the switch buttons say which part is open.
function applyExam() {
  const exam = getExam();
  const label = examLabel(exam);
  document.body.dataset.exam = exam;
  for (const btn of document.querySelectorAll(".exam-switch")) {
    btn.querySelector(".exam-switch-name").textContent = label;
    btn.setAttribute("aria-label", `Đang ở phần ${label}. Bấm để đổi phần`);
  }
  // The name of the sentence bank follows the part, also when the page is already open.
  document.title = document.title.replace(/^(Template & câu hay|Câu hay)(?= · )/, sentenceSectionName(exam));
  for (const t of document.querySelectorAll(".vocab-tab[data-tab=sentences]")) t.textContent = sentenceSectionName(exam);
  const sub = document.querySelector(".nav-brand-sub");
  if (sub) sub.textContent = exam === "pte" ? "PTE Academic" : "Cambridge IELTS 10–19";
  // In the PTE part the AI item opens the PTE tab straight away (the IELTS Writing / Speaking tabs belong to the IELTS part).
  const ai = document.querySelector('[data-nav="ai"]');
  if (ai) ai.setAttribute("href", exam === "pte" ? "#/ai/pte" : "#/ai/writing");
  const link = document.querySelector('[data-nav="practice"]');
  if (link) {
    const pte = exam === "pte";
    link.setAttribute("href", pte ? "#/pte" : "#/practice");
    link.setAttribute("title", pte ? "PTE Practice" : "Cambridge Practice");
    link.querySelector(".nav-label-full").textContent = pte ? "PTE Practice" : "Cambridge Practice";
    link.querySelector(".nav-label-short").textContent = pte ? "PTE" : "Cambridge";
  }
}
applyExam();
document.addEventListener("elh:exam-changed", applyExam);

// Before a route opens: ask for the part once per tab session (not for #/dev), and follow a link that belongs to one part only
// (#/practice* is IELTS, #/pte* is PTE). Shared routes never change the part.
setRouteGuard(({ path, query }) => {
  if (path === "/start" || path === "/dev") return null;
  if (!isExamChosen()) {
    const asked = path === "/" && Object.keys(query).length === 0 ? "" : `?next=${encodeURIComponent(location.hash.replace(/^#/, ""))}`;
    return `#/start${asked}`;
  }
  const owner = routeExam(path);
  if (owner && owner !== getExam()) {
    setExam(owner);
    showToast(`Đã chuyển sang phần ${examLabel(owner)}`);
  }
  return null;
});

mountBackupControls(document.getElementById("backup-controls"), "navy");
initQuickCapture();
mountSyncStatus(document.getElementById("sync-status"), "navy");
initSync();

initRouter(document.getElementById("view"), "/");

// "Ghi nhanh" (Step 4 wires the real sheet; shortcut key N comes with it).
document.getElementById("fab-quick-capture").addEventListener("click", () => {
  document.dispatchEvent(new CustomEvent("elh:quick-capture"));
});

if ("serviceWorker" in navigator) {
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("sw.js").catch((err) => console.warn("SW registration failed:", err));
  });
}
