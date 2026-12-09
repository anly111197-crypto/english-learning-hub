// "Câu hay" (sentence bank): rules, the Claude contract, warm-up step 3, and that it rides on the existing backup format.
// All sentences below are written for these tests; none comes from a textbook.
import test from "node:test";
import assert from "node:assert/strict";
import {
  isSentenceNote, liveSentences, sentenceKey, findDuplicate, usageFromSource, cleanSentenceFields, topicSuggestions,
  filterSentences, sentenceStats, pickSentences, suggestTopic, reviewFields, sentencePromptItems, buildSentenceRows,
  validateSentenceValues, sentenceFieldsToSave, FALLBACK_TOPICS, NO_TOPIC,
} from "../js/services/sentences.js";
import { parseEnrichResult, AiFormatError, TASKS } from "../js/ai/schema.js";
import { buildPrompt } from "../js/ai/prompts.js";
import { startTask } from "../js/ai/index.js";
import { afterQuestion, summarizeSession, sessionWarmup, STEP_LIMITS_MS } from "../js/services/warmup.js";
import { computeDashboard, recentActivity } from "../js/services/dashboard-stats.js";
import { notesFor } from "../js/services/notebook-ops.js";
import { mergeData, validateBackup, planImport } from "../js/services/merge.js";
import { withDerived, STORE_NAMES, APP_ID, SCHEMA_VERSION } from "../js/services/schema.js";

const TODAY = "2026-11-30";
const note = (id, extra = {}) => ({
  id, kind: "sentence", text: `Sentence ${id}`, usage: "general", func: "", topic: "", myNote: "", source: null, favorite: false,
  enriched: false, links: [], deleted: false, createdAt: `2026-11-${10 + Number(id.replace(/\D/g, "") || 0)}T08:00:00Z`, updatedAt: "2026-11-20T08:00:00Z", ...extra,
});
const done = (id, extra = {}) => note(id, { enriched: true, frame: `While X, it is undeniable that Y (${id}).`, meaningVi: "nghĩa", exampleEn: "A new sentence.", exampleTopic: "travel", ...extra });

// ---- Saving ----

test("sentenceKey: case, spaces and line breaks do not matter", () => {
  assert.equal(sentenceKey("  While   remote work\nhelps,  it hurts. "), sentenceKey("while remote work helps, it hurts."));
});

test("findDuplicate: same sentence in another spelling; deleted ones and the note itself are ignored", () => {
  const notes = [note("1", { text: "Many people believe that  technology helps." }), note("2", { text: "Gone.", deleted: true })];
  assert.equal(findDuplicate(notes, "MANY people believe that technology helps.")?.id, "1");
  assert.equal(findDuplicate(notes, "many people believe that technology helps.", "1"), undefined);
  assert.equal(findDuplicate(notes, "Gone."), undefined);
  assert.equal(findDuplicate(notes, "   "), undefined);
});

test("a word note without kind is never a sentence", () => {
  const plain = { id: "n", text: "pasted", links: [{ type: "notebook", id: "nb" }] };
  assert.equal(isSentenceNote(plain), false);
  assert.deepEqual(liveSentences([plain, note("1"), note("2", { deleted: true })]).map((n) => n.id), ["1"]);
});

test("cleanSentenceFields: the sentence is required; unknown usage or function fall back; lines are trimmed", () => {
  assert.throws(() => cleanSentenceFields({ text: "  \n " }), /Nhập câu hay/);
  const c = cleanSentenceFields({ text: "  First line. \r\n\r\n  Second line.  ", usage: "essay", func: "nope", topic: "  public   transport ", myNote: " ok " });
  assert.equal(c.text, "First line.\nSecond line.");
  assert.equal(c.usage, "general");
  assert.equal(c.func, "");
  assert.equal(c.topic, "public transport");
  assert.equal(c.myNote, "ok");
  assert.equal(cleanSentenceFields({ text: "x", usage: "task2", func: "opinion" }).func, "opinion");
});

test("usageFromSource: Speaking, Writing Task 1 / 2; anything else gives nothing", () => {
  assert.equal(usageFromSource({ book: 15, test: 1, skill: "S", part: 2 }), "speaking");
  assert.equal(usageFromSource({ book: 15, test: 1, skill: "W", part: 1 }), "task1");
  assert.equal(usageFromSource({ book: 15, test: 1, skill: "W", part: 2 }), "task2");
  assert.equal(usageFromSource({ book: 15, test: 1, skill: "W", part: null }), null);
  assert.equal(usageFromSource({ book: 15, test: 1, skill: "R", part: 1 }), null);
  assert.equal(usageFromSource(null), null);
});

test("topicSuggestions: topics of sentences and words, one spelling each; a short list when there are none", () => {
  const vocab = [{ id: "v", topic: "Environment" }, { id: "w", topic: "" }, { id: "x", topic: "health", deleted: true }];
  const notes = [note("1", { topic: "environment" }), note("2", { topic: "education" }), note("3", { topic: "gone", deleted: true })];
  assert.deepEqual(topicSuggestions(vocab, notes), ["education", "environment"].map((t) => (t === "environment" ? "environment" : t)).sort());
  assert.deepEqual(topicSuggestions([], []), FALLBACK_TOPICS);
  assert.deepEqual(topicSuggestions([], [], { fallback: false }), []);
});

// ---- List ----

test("filterSentences: search ignores accents; filters by usage, function, topic, favourite, pending; newest first", () => {
  const notes = [
    done("1", { text: "Alpha sentence", usage: "task2", func: "opinion", topic: "Education", favorite: true, meaningVi: "Không thể phủ nhận" }),
    note("2", { text: "Beta sentence", usage: "speaking", topic: "" }),
    note("3", { text: "Gamma sentence", usage: "task2", func: "conclusion", topic: "technology", myNote: "dùng ở cuối bài" }),
  ];
  assert.deepEqual(filterSentences(notes, {}).map((n) => n.id), ["3", "2", "1"]);
  assert.deepEqual(filterSentences(notes, { q: "khong the phu nhan" }).map((n) => n.id), ["1"]);
  assert.deepEqual(filterSentences(notes, { q: "CUOI BAI" }).map((n) => n.id), ["3"]);
  assert.deepEqual(filterSentences(notes, { usage: "task2" }).map((n) => n.id), ["3", "1"]);
  assert.deepEqual(filterSentences(notes, { func: "opinion" }).map((n) => n.id), ["1"]);
  assert.deepEqual(filterSentences(notes, { topic: "education" }).map((n) => n.id), ["1"]);
  assert.deepEqual(filterSentences(notes, { topic: NO_TOPIC }).map((n) => n.id), ["2"]);
  assert.deepEqual(filterSentences(notes, { fav: true }).map((n) => n.id), ["1"]);
  assert.deepEqual(filterSentences(notes, { pending: true }).map((n) => n.id), ["3", "2"]);
  assert.deepEqual(sentenceStats(notes), { total: 3, favorites: 1, pending: 2 });
});

test("sentences never show up in the notebook, test, word or error panels", () => {
  const notes = [note("1"), { id: "n", text: "x", links: [{ type: "test", id: "15-1" }], origin: "notebooklm" }];
  assert.deepEqual(notesFor(notes, "test", "15-1").map((n) => n.id), ["n"]);
  assert.deepEqual(notesFor(notes, "notebook", "nb"), []);
  assert.deepEqual(withDerived("notes", { ...note("1") }).linkKeys, []);
});

// ---- Warm-up step 3 ----

test("pickSentences: only completed sentences; favourites, then 'again', then least recently reviewed; at most 2; not twice a day", () => {
  const notes = [
    note("1"), // not completed: never asked
    done("2", { lastReviewedAt: "2026-11-01" }),
    done("3", { lastReviewedAt: "2026-10-01" }),
    done("4", { favorite: true, lastReviewedAt: "2026-11-28" }),
    done("5", { lastReviewedAt: TODAY }), // already reviewed today
    done("6", { lastReviewedAt: "2026-11-29", lastResult: "again" }),
    done("7", { deleted: true }),
    done("8", { frame: "   " }),
  ];
  assert.deepEqual(pickSentences(notes, TODAY).map((n) => n.id), ["4", "6"]);
  assert.deepEqual(pickSentences(notes, TODAY, 5).map((n) => n.id), ["4", "6", "3", "2"]);
  assert.deepEqual(pickSentences([done("9"), done("2", { lastReviewedAt: "2026-11-01" })], TODAY).map((n) => n.id), ["9", "2"]); // never reviewed counts as oldest
  assert.deepEqual(pickSentences([note("1")], TODAY), []);
  assert.deepEqual(pickSentences([], TODAY), []);
});

test("suggestTopic: never the sentence's own topic", () => {
  for (let seed = 0; seed < 12; seed++) assert.notEqual(suggestTopic({ topic: "Education" }, ["education", "health", "work"], seed), "education");
  assert.ok(FALLBACK_TOPICS.includes(suggestTopic({ topic: "" }, [], 3)));
  assert.notEqual(suggestTopic({ topic: "education" }, ["education"], 0), "education"); // only one known topic: fall back to the short list
});

test("reviewFields: usable / again, count up, date of the review", () => {
  assert.deepEqual(reviewFields({ reviewCount: 1 }, true, TODAY), { lastReviewedAt: TODAY, lastResult: "usable", reviewCount: 2 });
  assert.deepEqual(reviewFields({}, false, TODAY), { lastReviewedAt: TODAY, lastResult: "again", reviewCount: 1 });
});

test("afterQuestion: step 2 goes to step 3 only when sentences are due; step 3 always ends in the summary", () => {
  assert.equal(afterQuestion({ step: 2, timeUp: false, hasMore: false, hasStep3: true }), "step3");
  assert.equal(afterQuestion({ step: 2, timeUp: true, hasMore: true, hasStep3: true }), "step3");
  assert.equal(afterQuestion({ step: 2, timeUp: false, hasMore: false, hasStep3: false }), "summary");
  assert.equal(afterQuestion({ step: 2, timeUp: false, hasMore: false }), "summary");
  assert.equal(afterQuestion({ step: 2, timeUp: false, hasMore: true, hasStep3: true }), "next");
  assert.equal(afterQuestion({ step: 3, timeUp: false, hasMore: true }), "next");
  assert.equal(afterQuestion({ step: 3, timeUp: false, hasMore: false, hasStep3: true }), "summary");
  assert.equal(afterQuestion({ step: 3, timeUp: true, hasMore: true }), "summary");
  assert.equal(STEP_LIMITS_MS[3], 3 * 60 * 1000);
});

test("summarizeSession and sessionWarmup: sentence fields appear only when a sentence was graded", () => {
  const s = summarizeSession([{ id: "v", outcome: "correct" }], [], [{ id: "a", usable: true }, { id: "b", usable: false }, { id: "c", skipped: true }]);
  assert.equal(s.sentencesTotal, 2);
  assert.equal(s.sentencesUsable, 1);
  assert.equal(s.sentencesSkipped, 1);
  assert.deepEqual(s.againSentenceIds, ["b"]);
  assert.deepEqual(sessionWarmup(s), { vocabTotal: 1, vocabCorrect: 1, errorsTotal: 0, errorsCorrect: 0, wrongVocabIds: [], sentencesTotal: 2, sentencesUsable: 1 });
  const none = summarizeSession([{ id: "v", outcome: "correct" }], []);
  assert.equal(none.sentencesTotal, 0);
  assert.equal("sentencesTotal" in sessionWarmup(none), false); // 15-minute sessions keep the old shape
  assert.equal("sentencesTotal" in sessionWarmup(summarizeSession([], [], [{ id: "a", skipped: true }])), false);
});

test("Dashboard: the due chip counts sentences (at most 2); a session with only sentences counts as warmed up", () => {
  const notes = [done("1"), done("2"), done("3"), note("4")];
  assert.equal(computeDashboard({ notes, today: TODAY }).due.sentences, 2);
  assert.equal(computeDashboard({ notes: [note("4")], today: TODAY }).due.sentences, 0);
  assert.equal(computeDashboard({ today: TODAY }).due.sentences, 0);
  const sessions = [{ id: "s", date: TODAY, updatedAt: "2026-11-30T09:00:00Z", deleted: false, warmup: { vocabTotal: 0, vocabCorrect: 0, errorsTotal: 0, errorsCorrect: 0, wrongVocabIds: [], sentencesTotal: 2, sentencesUsable: 1 } }];
  assert.equal(computeDashboard({ sessions, today: TODAY }).warmedToday, true);
  const [item] = recentActivity({ sessions }, TODAY);
  assert.equal(item.kind, "warmup");
  assert.match(item.detail, /câu hay dùng được 1\/2/);
  const old = [{ ...sessions[0], warmup: { vocabTotal: 3, vocabCorrect: 2, errorsTotal: 1, errorsCorrect: 1, wrongVocabIds: [] } }];
  assert.equal(recentActivity({ sessions: old }, TODAY)[0].detail, "nhớ 2/3 từ · sửa đúng 1/1 lỗi");
});

// ---- Claude ----

test("sentence_enrich is a task; the prompt carries the sentence, usage, function and topic but no source or progress", () => {
  assert.ok(TASKS.includes("sentence_enrich"));
  const batch = [note("1", { text: "While cars are fast, it is undeniable that they pollute.", usage: "task2", topic: "transport", source: { book: 15, test: 2, skill: "W", part: 2 }, favorite: true, reviewCount: 4 })];
  const prompt = buildPrompt("sentence_enrich", { items: sentencePromptItems(batch) });
  assert.match(prompt, /TASK sentence_enrich/);
  assert.match(prompt, /While cars are fast/);
  assert.match(prompt, /"usage": "task2"/);
  assert.match(prompt, /"topic": "transport"/);
  assert.doesNotMatch(prompt, /"book"|Cam 15|reviewCount|favorite|lastReviewed/);
  assert.doesNotMatch(prompt.split("Input (")[1], /"function"/); // the learner left the function empty: nothing to send
  assert.throws(() => buildPrompt("sentence_enrich", { items: [] }), /Không có mục nào/);
  assert.equal(startTask("sentence_enrich", { items: sentencePromptItems(batch) }).mode, "manual");
});

const answer = (items, over = {}) => JSON.stringify({ schemaVersion: 1, task: "sentence_enrich", items, ...over });
const good = (id, over = {}) => ({
  id, meaningVi: "Dù X, không thể phủ nhận Y.", frame: "While X, it is undeniable that Y.",
  phrases: [{ phrase: "it is undeniable that", meaningVi: "không thể phủ nhận rằng" }], example: "While remote work saves time, it is undeniable that it can feel lonely.",
  exampleTopic: "work", function: "concession", ...over,
});

test("parseEnrichResult(sentence_enrich): a good answer, in a code fence, with chatter around it", () => {
  const res = parseEnrichResult("sentence_enrich", `Here you go:\n\`\`\`json\n${answer([good("a"), good("b", { phrases: undefined, exampleTopic: undefined, function: undefined })])}\n\`\`\``, ["a", "b", "c"]);
  assert.equal(res.items.length, 2);
  assert.deepEqual(res.missingIds, ["c"]);
  assert.equal(res.items[0].frame, "While X, it is undeniable that Y.");
  assert.equal(res.items[0].func, "concession");
  assert.deepEqual(res.items[1].phrases, []);
  assert.equal(res.items[1].func, "");
});

test("parseEnrichResult(sentence_enrich): at most 2 phrases are kept; an unknown function is dropped, not an error", () => {
  const three = [1, 2, 3].map((i) => ({ phrase: `p${i}`, meaningVi: `m${i}` }));
  const res = parseEnrichResult("sentence_enrich", answer([good("a", { phrases: three, function: "persuasion" })]), ["a"]);
  assert.deepEqual(res.items[0].phrases.map((p) => p.phrase), ["p1", "p2"]);
  assert.equal(res.items[0].func, "");
});

test("parseEnrichResult(sentence_enrich): problems are named in Vietnamese and nothing is accepted", () => {
  const bad = (items, re) => assert.throws(() => parseEnrichResult("sentence_enrich", answer(items), ["a"]), (e) => e instanceof AiFormatError && re.test(e.message));
  bad([good("a", { meaningVi: "" })], /thiếu meaningVi/);
  bad([good("a", { frame: undefined })], /thiếu frame/);
  bad([good("a", { example: " " })], /thiếu example/);
  bad([good("a", { phrases: "it is" })], /phrases phải là một danh sách/);
  bad([good("a", { phrases: [{ phrase: "x" }] })], /phrases\[0\] cần có phrase và meaningVi/);
  bad([good("zzz")], /không khớp/);
  assert.throws(() => parseEnrichResult("sentence_enrich", answer([good("a")], { task: "vocab_enrich" }), ["a"]), /không phải "sentence_enrich"/);
  assert.throws(() => parseEnrichResult("sentence_enrich", "not json at all", ["a"]), /Không thấy JSON/);
});

test("buildSentenceRows: Claude's function suggestion is used only for a sentence that has none", () => {
  const batch = [note("1", { func: "" }), note("2", { func: "opening" })];
  const items = [good("1", { function: "concession" }), good("2", { function: "conclusion" })].map((g) => parseEnrichResult("sentence_enrich", answer([g]), [g.id]).items[0]);
  const rows = buildSentenceRows(batch, items);
  assert.equal(rows[0].values.func, "concession");
  assert.equal(rows[1].values.func, "opening");
  assert.equal(rows[0].values.phrases.length, 2); // always two slots to edit
  assert.equal(rows[0].values.phrases[1].phrase, "");
});

test("sentenceFieldsToSave: keeps an existing function and the 'added to the bank' mark; drops empty phrase slots", () => {
  const cur = note("1", { func: "opening", phrases: [{ phrase: "It Is Undeniable That", meaningVi: "cũ", added: true, vocabId: "v1" }] });
  const saved = sentenceFieldsToSave(cur, {
    meaningVi: " nghĩa ", frame: " While X, Y. ", example: " Ex. ", exampleTopic: " work ", func: "conclusion",
    phrases: [{ phrase: "it is undeniable that", meaningVi: "mới" }, { phrase: "  ", meaningVi: "" }],
  });
  assert.equal(saved.func, "opening");
  assert.deepEqual(saved.phrases, [{ phrase: "it is undeniable that", meaningVi: "mới", added: true, vocabId: "v1" }]);
  assert.equal(saved.frame, "While X, Y.");
  assert.equal(saved.exampleEn, "Ex.");
  assert.equal(sentenceFieldsToSave(note("2"), { meaningVi: "a", frame: "b", example: "c", func: "conclusion", phrases: [] }).func, "conclusion");
  assert.equal(sentenceFieldsToSave(note("2"), { meaningVi: "a", frame: "b", example: "c", func: "bogus", phrases: [] }).func, "");
  assert.equal(validateSentenceValues({ meaningVi: "a", frame: "b", example: "c" }), "");
  assert.match(validateSentenceValues({ meaningVi: "", frame: "b", example: "c" }), /nghĩa/);
  assert.match(validateSentenceValues({ meaningVi: "a", frame: " ", example: "c" }), /khung/);
  assert.match(validateSentenceValues({ meaningVi: "a", frame: "b", example: "" }), /ví dụ/);
});

// ---- Backup and sync: no new store, no new schema version ----

const empty = () => Object.fromEntries(STORE_NAMES.map((s) => [s, []]));
const file = (d, over = {}) => ({ app: APP_ID, schemaVersion: SCHEMA_VERSION, exportedAt: "2026-11-30T00:00:00Z", data: d, ...over });

test("sentences ride in `notes` (no store of their own); step P2 later moved the backup format to schema 4 for the PTE stores", () => {
  assert.equal(SCHEMA_VERSION, 4);
  assert.equal(STORE_NAMES.includes("sentences"), false);
  assert.ok(STORE_NAMES.includes("notes"));
});

test("backup with sentences validates, restores intact, and merges by record (newer updatedAt wins)", () => {
  const mine = done("1", { favorite: true, phrases: [{ phrase: "p", meaningVi: "m", added: true }] });
  const backup = file({ ...empty(), notes: [mine] });
  assert.doesNotThrow(() => validateBackup(backup));
  const replaced = planImport(empty(), backup, "replace", { now: Date.parse("2026-11-30T00:00:00Z") });
  assert.equal(replaced.notes[0].text, mine.text);
  assert.equal(replaced.notes[0].kind, "sentence");
  assert.deepEqual(replaced.notes[0].phrases, mine.phrases);
  const newer = { ...mine, favorite: false, updatedAt: "2026-11-29T08:00:00Z" };
  const merged = mergeData({ ...empty(), notes: [mine] }, { ...empty(), notes: [newer] }, { now: Date.parse("2026-11-30T00:00:00Z") });
  assert.equal(merged.notes.length, 1);
  assert.equal(merged.notes[0].favorite, false);
  assert.deepEqual(merged.notes[0].linkKeys, []);
});

test("an old backup (no sentences, notes without kind) still restores and keeps its notebook notes", () => {
  const oldNote = { id: "n1", text: "pasted from a notebook", example: "", citation: "", origin: "notebooklm", links: [{ type: "notebook", id: "nb" }, { type: "vocab", id: "v1" }], createdAt: "2026-01-01T00:00:00Z", updatedAt: "2026-01-01T00:00:00Z", deleted: false };
  const oldFile = file({ ...empty(), notes: [oldNote] }, { schemaVersion: 2 });
  assert.doesNotThrow(() => validateBackup(oldFile));
  const merged = mergeData({ ...empty(), notes: [done("1")] }, oldFile.data, { now: Date.parse("2026-11-30T00:00:00Z") });
  assert.deepEqual(merged.notes.map((n) => n.id).sort(), ["1", "n1"]);
  assert.deepEqual(notesFor(merged.notes, "vocab", "v1").map((n) => n.id), ["n1"]);
  assert.equal(liveSentences(merged.notes).length, 1);
});

test("two devices that saved the same sentence offline keep both records (no unique index)", () => {
  const a = note("a", { text: "Same sentence.", updatedAt: "2026-11-21T08:00:00Z" });
  const b = note("b", { text: "Same sentence.", updatedAt: "2026-11-22T08:00:00Z" });
  const merged = mergeData({ ...empty(), notes: [a] }, { ...empty(), notes: [b] }, { now: Date.parse("2026-11-30T00:00:00Z") });
  assert.equal(merged.notes.length, 2);
});
