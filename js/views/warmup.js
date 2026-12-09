// The 15-minute warm-up (#/warmup, full screen): step 1 vocabulary (10'), step 2 grammar (5'), summary.
// Everything is saved after each answer. Keys: Space flip/confirm, 1-3 rate a flashcard, 1-4 choose, Enter check/next.
import { h, icon } from "../components/dom.js";
import { showToast } from "../components/toast.js";
import { isoDate, pickDueCards, chooseKind, buildQuestion, outcomeMessage } from "../services/leitner.js";
import {
  STEP_LIMITS_MS, remainingMs, formatClock, afterQuestion, pickErrorQueue, summarizeSession, sessionWarmup, shouldSuggestFixed,
} from "../services/warmup.js";
import { loadWarmupData, reviewVocab, reviewError, reviewSentence, saveSession, markErrorsFixed } from "../services/warmup-ops.js";
import { pickSentences, suggestTopic, topicSuggestions } from "../services/sentences.js";
import { loadPracticeData } from "../services/practice-store.js";
import { nextTest } from "../services/next-test.js";
import { errorTypeLabel, sentenceSectionName } from "../services/taxonomy.js";
import { getExam } from "../services/exam.js";
import { renderVocabQuestion, renderErrorQuestion, renderSentenceQuestion, renderMessage, renderSummary } from "./warmup-render.js";

const state = {};

function freshState() {
  Object.assign(state, {
    active: false, token: 0, container: null, main: null, headerHost: null, refs: {},
    phase: "loading", // loading | vocab | vocab-empty | errors | errors-empty | summary | failed
    data: null, today: isoDate(),
    deck: [], idx: 0, queue: [], eidx: 0, sentences: [], sidx: 0, // sentences: step 3, only when a sentence is due
    results: { vocab: [], errors: [], sentences: [] }, errorStates: new Map(), // error id -> { streak, status, original, corrected }
    sessionId: null, startedAt: 0, limitMs: 0, timeUp: false, answered: false,
    ui: null, timer: null, keyHandler: null,
  });
}
freshState();

// ?dev=1&clock=SECONDS shortens both step clocks so "time is up" can be tested.
function limitFor(step) {
  const q = new URLSearchParams(location.search);
  const secs = q.get("dev") === "1" ? Number(q.get("clock")) : NaN;
  return Number.isFinite(secs) && secs > 0 ? secs * 1000 : STEP_LIMITS_MS[step];
}

// ---- Header (one header for every screen, including the summary) ----
const hasStep3 = () => state.sentences.length > 0;
const step = () => (state.phase === "summary" ? (hasStep3() ? 4 : 3) : state.phase === "sentences" ? 3 : state.phase.startsWith("errors") ? 2 : 1);
const inQuestion = () => state.phase === "vocab" || state.phase === "errors" || state.phase === "sentences";

function buildHeader() {
  const s = step();
  const stepEl = (n, label, limit) => h("li", {
    class: "wu-step", "aria-current": s === n ? "step" : null, dataset: { done: s > n ? "true" : "false" },
  }, s > n ? icon("i-check-circle", "wu-step-icon") : null, label, h("span", { class: "muted" }, ` (${limit})`));

  const clock = h("span", { class: "wu-clock nowrap", "aria-label": "Thời gian còn lại" }, formatClock(state.limitMs || 0));
  const progress = h("span", { class: "wu-progress nowrap", "aria-label": "Tiến độ" });
  const skip = h("button", { type: "button", class: "btn btn-text wu-skip", onClick: onSkip }, "Bỏ qua");
  state.refs = { clock, progress, skip };

  const header = h("header", { class: "wu-header" },
    h("a", { class: "btn btn-text wu-exit", href: "#/" }, icon("i-arrow-left"), h("span", {}, "Thoát")),
    h("ol", { class: "wu-steps", "aria-label": "Các bước" }, stepEl(1, "1. Từ vựng", "10'"), stepEl(2, "2. Ngữ pháp", "5'"), hasStep3() ? stepEl(3, `3. ${sentenceSectionName(getExam())}`, "3'") : null),
    inQuestion() ? h("div", { class: "wu-meta" }, h("span", { class: "wu-clock-wrap" }, icon("i-timer"), clock), progress, skip) : h("div", { class: "wu-meta" }));
  state.headerHost.replaceChildren(header);
  updateHeader();
}

function updateHeader() {
  const { clock, progress, skip } = state.refs;
  if (!progress || !progress.isConnected) return;
  const left = remainingMs(state.startedAt, Date.now(), state.limitMs);
  clock.textContent = formatClock(left);
  clock.dataset.low = String(left === 0);
  if (state.phase === "vocab") progress.textContent = `${state.results.vocab.length}/${state.deck.length}`;
  if (state.phase === "errors") progress.textContent = `${state.results.errors.length}/${state.queue.length}`;
  if (state.phase === "sentences") progress.textContent = `${state.results.sentences.length}/${state.sentences.length}`;
  skip.disabled = state.answered;
}

function tick() {
  if (!state.active || !inQuestion()) return;
  const left = remainingMs(state.startedAt, Date.now(), state.limitMs);
  if (left === 0 && !state.timeUp) {
    state.timeUp = true;
    state.ui?.refreshNext?.(); // "Câu tiếp theo" becomes "Sang bước 2" / "Xem tổng kết"
  }
  updateHeader();
}

// ---- Showing a screen ----
function show(ui) {
  state.ui = ui;
  state.main.replaceChildren(ui.node);
  state.answered = false;
  updateHeader();
  window.scrollTo(0, 0);
  ui.focus?.();
}

const nextLabel = () => {
  const stepNo = state.phase === "vocab" ? 1 : state.phase === "sentences" ? 3 : 2;
  const hasMore = state.phase === "vocab" ? state.idx + 1 < state.deck.length
    : state.phase === "sentences" ? state.sidx + 1 < state.sentences.length : state.eidx + 1 < state.queue.length;
  const action = afterQuestion({ step: stepNo, timeUp: state.timeUp, hasMore, hasStep3: hasStep3() });
  return action === "next" ? "Câu tiếp theo" : action === "step2" ? "Sang bước 2" : action === "step3" ? "Sang bước 3" : "Xem tổng kết";
};

async function persistSession() {
  const warmup = sessionWarmup(summarizeSession(state.results.vocab, state.results.errors, state.results.sentences));
  const gradedAny = warmup.vocabTotal + warmup.errorsTotal + (warmup.sentencesTotal ?? 0) > 0;
  if (!gradedAny) return;
  const rec = await saveSession(state.sessionId, state.today, warmup);
  state.sessionId = rec.id;
}

// ---- Step 1: vocabulary ----
function startVocab() {
  const { vocab, occurrences } = state.data;
  state.sentences = pickSentences(state.data.notes, state.today);
  state.deck = pickDueCards(vocab, occurrences, state.today);
  state.idx = 0;
  state.phase = state.deck.length ? "vocab" : "vocab-empty";
  state.startedAt = Date.now();
  state.limitMs = limitFor(1);
  state.timeUp = false;
  buildHeader();
  if (!state.deck.length) {
    show(renderMessage({
      title: "Hôm nay chưa có từ nào đến hạn ôn",
      text: "Không có từ nào cần ôn lúc này. Chuyển sang bước 2: ngữ pháp.",
      buttonLabel: "Sang bước 2",
      onContinue: startErrors,
    }));
    return;
  }
  showVocabQuestion();
}

function showVocabQuestion() {
  const word = state.deck[state.idx];
  const kind = chooseKind(word, state.data.vocab);
  const q = buildQuestion(word, kind, state.data.vocab);
  const hooks = {
    nextLabel,
    next: () => advanceVocab(),
    async commit(outcome, { hintsUsed = 0 } = {}) {
      state.answered = true;
      updateHeader();
      const extra = q.kind === "type" ? { lastCollocation: q.collocation } : {};
      let message;
      try {
        const res = await reviewVocab(q.wordId, outcome, state.today, extra);
        message = outcomeMessage(outcome, res.fromBox, res.box);
      } catch (err) {
        showToast(err.message || "Không lưu được kết quả.", "error");
        message = outcomeMessage(outcome, q.box, q.box);
      }
      state.results.vocab.push({ id: q.wordId, outcome });
      await persistSession().catch(() => {});
      updateHeader();
      return { message };
    },
  };
  show(renderVocabQuestion(q, hooks));
}

function advanceVocab() {
  const hasMore = state.idx + 1 < state.deck.length;
  const action = afterQuestion({ step: 1, timeUp: state.timeUp, hasMore });
  if (action === "next") {
    state.idx++;
    showVocabQuestion();
  } else {
    startErrors();
  }
}

// ---- Step 2: grammar ----
function startErrors() {
  state.queue = pickErrorQueue(state.data.errors);
  state.eidx = 0;
  state.phase = state.queue.length ? "errors" : "errors-empty";
  state.startedAt = Date.now();
  state.limitMs = limitFor(2);
  state.timeUp = false;
  buildHeader();
  if (!state.queue.length) {
    show(renderMessage({
      title: "Chưa có lỗi nào để luyện",
      text: "Chưa có lỗi nào có câu đúng để luyện. Hãy thêm câu đúng cho các lỗi trong Grammar Notebook.",
      buttonLabel: hasStep3() ? "Sang bước 3" : "Xem tổng kết",
      onContinue: startSentences,
    }));
    return;
  }
  showErrorQuestion();
}

function showErrorQuestion() {
  const e = state.queue[state.eidx];
  const q = {
    errorId: e.id, original: e.original, corrected: e.corrected, typeLabel: errorTypeLabel(e.type),
    occurrences: e.occurrences ?? 1, explanationVi: e.explanationVi ?? "", correctExample: e.correctExample ?? "",
  };
  const hooks = {
    nextLabel,
    next: () => advanceErrors(),
    async commit(correct) {
      state.answered = true;
      updateHeader();
      try {
        const res = await reviewError(e.id, correct);
        state.errorStates.set(e.id, { ...res, id: e.id, explanationVi: q.explanationVi });
      } catch (err) {
        showToast(err.message || "Không lưu được kết quả.", "error");
      }
      state.results.errors.push({ id: e.id, correct });
      await persistSession().catch(() => {});
      updateHeader();
    },
  };
  show(renderErrorQuestion(q, hooks));
}

function advanceErrors() {
  const hasMore = state.eidx + 1 < state.queue.length;
  const action = afterQuestion({ step: 2, timeUp: state.timeUp, hasMore, hasStep3: hasStep3() });
  if (action === "next") {
    state.eidx++;
    showErrorQuestion();
  } else {
    startSentences();
  }
}

// ---- Step 3: sentences (only when a completed sentence is due; otherwise the warm-up stays at 15 minutes) ----
function startSentences() {
  if (!hasStep3()) {
    showSummary();
    return;
  }
  state.sidx = 0;
  state.phase = "sentences";
  state.startedAt = Date.now();
  state.limitMs = limitFor(3);
  state.timeUp = false;
  buildHeader();
  showSentenceQuestion();
}

function showSentenceQuestion() {
  const n = state.sentences[state.sidx];
  const topics = topicSuggestions(state.data.vocab, state.data.notes);
  const q = {
    id: n.id, frame: n.frame, meaningVi: n.meaningVi ?? "", sentence: n.text, source: n.source, usage: n.usage,
    exampleEn: n.exampleEn ?? "", exampleTopic: n.exampleTopic ?? "", topicHint: suggestTopic(n, topics, state.sidx + (n.reviewCount ?? 0)),
  };
  const hooks = {
    nextLabel,
    next: () => advanceSentences(),
    async commit(usable) {
      state.answered = true;
      updateHeader();
      try {
        await reviewSentence(n.id, usable, state.today);
      } catch (err) {
        showToast(err.message || "Không lưu được kết quả.", "error");
      }
      state.results.sentences.push({ id: n.id, usable });
      await persistSession().catch(() => {});
      updateHeader();
    },
  };
  show(renderSentenceQuestion(q, hooks));
}

function advanceSentences() {
  const hasMore = state.sidx + 1 < state.sentences.length;
  const action = afterQuestion({ step: 3, timeUp: state.timeUp, hasMore, hasStep3: true });
  if (action === "next") {
    state.sidx++;
    showSentenceQuestion();
  } else {
    showSummary();
  }
}

// ---- Skip: leaves the card as it is (not graded, still due) ----
function onSkip() {
  if (state.answered) return;
  if (state.phase === "vocab") {
    state.results.vocab.push({ id: state.deck[state.idx].id, outcome: "skipped" });
    advanceVocab();
  } else if (state.phase === "errors") {
    state.results.errors.push({ id: state.queue[state.eidx].id, skipped: true });
    advanceErrors();
  } else if (state.phase === "sentences") {
    state.results.sentences.push({ id: state.sentences[state.sidx].id, skipped: true });
    advanceSentences();
  }
}

// ---- Summary ----
async function showSummary() {
  state.phase = "summary";
  state.limitMs = 0;
  buildHeader();
  const summary = summarizeSession(state.results.vocab, state.results.errors, state.results.sentences);
  const wordById = new Map(state.data.vocab.map((w) => [w.id, w]));
  const wrongWords = summary.wrongVocabIds.map((id) => wordById.get(id)).filter(Boolean).map((w) => ({ word: w.word, meaningVi: w.meaningVi }));
  const errorById = new Map(state.data.errors.map((e) => [e.id, e]));
  const wrongErrors = summary.wrongErrorIds.map((id) => errorById.get(id)).filter(Boolean)
    .map((e) => ({ original: e.original, corrected: e.corrected, explanationVi: e.explanationVi }));
  const sentenceById = new Map(state.data.notes.map((n) => [n.id, n]));
  const againSentences = summary.againSentenceIds.map((id) => sentenceById.get(id)).filter(Boolean).map((n) => ({ text: n.text, frame: n.frame }));
  const suggestions = [...state.errorStates.values()]
    .filter((e) => shouldSuggestFixed({ warmupStreak: e.warmupStreak, status: e.status }))
    .map((e) => ({ id: e.id, original: e.original, corrected: e.corrected, streak: e.warmupStreak }));
  let next = null;
  try {
    next = nextTest(await loadPracticeData());
  } catch { /* the button is optional */ }
  if (!state.active) return;
  show(renderSummary({ summary, wrongWords, wrongErrors, suggestions, next, hasSentences: hasStep3(), againSentences }, {
    async markFixed(id) {
      await markErrorsFixed([id], "fixed");
      showToast("Đã đánh dấu đã khắc phục.");
    },
  }));
}

// ---- Keys ----
function onKeydown(e) {
  if (!state.active || e.ctrlKey || e.metaKey || e.altKey || e.repeat || e.isComposing) return;
  const t = e.target;
  if (t instanceof Element && t.closest("input, textarea, select")) return; // typing: the field handles Enter itself
  if (state.ui?.onKey?.(e)) e.preventDefault();
}

export const warmupView = {
  mount(container) {
    freshState();
    state.active = true;
    state.container = container;
    const token = ++state.token;
    state.today = isoDate();

    state.headerHost = h("div", { class: "wu-header-host" });
    state.main = h("main", { class: "wu-main" }, h("p", { class: "muted" }, "Đang tải…"));
    container.replaceChildren(h("div", { class: "wu" }, state.headerHost, state.main));
    buildHeader();

    state.keyHandler = onKeydown;
    document.addEventListener("keydown", state.keyHandler);
    state.timer = setInterval(tick, 500);

    loadWarmupData().then((data) => {
      if (token !== state.token) return;
      state.data = data;
      startVocab();
    }).catch((err) => {
      if (token !== state.token) return;
      state.phase = "failed";
      state.main.replaceChildren(h("p", { class: "form-error" }, `Không đọc được dữ liệu: ${err.message}`));
    });
  },

  unmount() {
    state.active = false;
    state.token++;
    clearInterval(state.timer);
    if (state.keyHandler) document.removeEventListener("keydown", state.keyHandler);
  },
};
