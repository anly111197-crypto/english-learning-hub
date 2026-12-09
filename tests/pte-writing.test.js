// Step P3: written answers of PTE with Claude (spec 11.10): the JSON of pte_writing / pte_speaking, the prompt, the length rules, the store of
// answers grouped by question, and the one practice log per answer.
import test from "node:test";
import assert from "node:assert/strict";
import { parsePteResult, AiFormatError, TASKS, MAX_TEMPLATE_TIPS } from "../js/ai/schema.js";
import { buildPtePrompt } from "../js/ai/prompts.js";
import { startTask } from "../js/ai/index.js";
import {
  PTE_WRITING_TASKS, PTE_SPEAKING_TASKS, PTE_ANALYSIS_TASKS, PTE_TRAITS, kindOfTask, claudeTaskOf, sentenceCount, wordLimitWarning, limitRuleText,
  submissionsOfPart, questionKey, pteAnswers, groupAnswers, groupsByTask, logFieldsOf, hasApeuniScore, planPteLog, buildTemplateRows, isPteSubmission,
} from "../js/services/pte-writing.js";
import { pickerSubmissions } from "../js/services/analysis.js";
import { validateScore } from "../js/services/pte-stats.js";

const stamp = { createdAt: "2026-12-01T08:00:00Z", updatedAt: "2026-12-01T08:00:00Z", deleted: false };
let n = 0;
const sub = (task, extra = {}) => ({
  id: `s${++n}`, exam: "pte", kind: kindOfTask(task), taskType: task, source: { exam: "pte", task, ref: "APEUni #1" }, apeuni: { scoreRaw: null, scoreMax: null, scorePct: null },
  prompt: "Some question", text: "Some answer text here.", wordCount: 4, status: "draft", origin: "studio", ...stamp, ...extra,
});

// ---- Question types of this screen ----

test("question types: WE, SWT, SST are writing; DI, RL, SGD, RTS are speaking; each has its Claude task and its criteria", () => {
  assert.deepEqual(PTE_WRITING_TASKS, ["WE", "SWT", "SST"]);
  assert.deepEqual(PTE_SPEAKING_TASKS, ["DI", "RL", "SGD", "RTS"]);
  assert.equal(PTE_ANALYSIS_TASKS.length, 7);
  for (const c of PTE_WRITING_TASKS) assert.deepEqual([kindOfTask(c), claudeTaskOf(c)], ["writing", "pte_writing"]);
  for (const c of PTE_SPEAKING_TASKS) assert.deepEqual([kindOfTask(c), claudeTaskOf(c)], ["speaking", "pte_speaking"]);
  assert.deepEqual([kindOfTask("RA"), claudeTaskOf("RA"), kindOfTask(undefined)], [null, null, null]);
  assert.deepEqual(PTE_TRAITS.SWT, ["content", "form", "grammar", "vocabulary"]);
  assert.deepEqual(PTE_TRAITS.WE, ["content", "form", "development", "grammar", "linguistic-range", "vocabulary", "spelling"]);
  assert.deepEqual(PTE_TRAITS.SST, ["content", "form", "grammar", "vocabulary", "spelling"]);
  for (const c of PTE_SPEAKING_TASKS) assert.deepEqual(PTE_TRAITS[c], ["content", "grammar", "vocabulary"]); // no pronunciation, no fluency
  assert.ok(TASKS.includes("pte_writing") && TASKS.includes("pte_speaking"));
});

// ---- The JSON of Claude ----

const err = (extra = {}) => ({ original: "the technology has changed", corrected: "technology has changed", type: "articles", signature: "articles:zero-article-uncountable", explanationVi: "vì sao", correctExample: "Information is power.", severity: "medium", ...extra });
const traitsOf = (code) => PTE_TRAITS[code].map((key) => ({ key, feedbackVi: `Nhận xét ${key}.` }));
const good = (code = "WE", over = {}) => ({
  schemaVersion: 1, task: claudeTaskOf(code), taskCode: code, traits: traitsOf(code), errors: [err()], minimalCorrectedText: "Technology has changed.", improvedText: "Technology has transformed daily life.",
  vocabularySuggestions: [{ word: "mitigate", lemma: "mitigate", pos: "verb", ipa: "/x/", meaningVi: "giảm nhẹ", collocations: ["mitigate risk"], example: "e" }],
  templateTips: ["While X, it is undeniable that Y."], ...over,
});
const parse = (code, json) => parsePteResult(claudeTaskOf(code), typeof json === "string" ? json : JSON.stringify(json), code);
const fails = (code, json, re) => assert.throws(() => parse(code, json), (e) => e instanceof AiFormatError && re.test(e.message) && /Không có gì được lưu/.test(e.message));

test("pte_writing: a full answer is read; there is no score anywhere in the result", () => {
  const r = parse("WE", good("WE"));
  assert.equal(r.task, "pte_writing");
  assert.equal(r.taskCode, "WE");
  assert.equal(r.traits.length, 7);
  assert.deepEqual(r.traits[0], { key: "content", feedbackVi: "Nhận xét content." });
  assert.equal(r.errors.length, 1);
  assert.equal(r.minimalCorrectedText, "Technology has changed.");
  assert.equal(r.improvedText, "Technology has transformed daily life.");
  assert.equal(r.vocabularySuggestions.length, 1);
  assert.deepEqual(r.templateTips, ["While X, it is undeniable that Y."]);
  assert.deepEqual(r.warnings, []);
  assert.ok(!("scores" in r) && !("estimate" in r) && !("bands" in r));
  // a score that Claude sends anyway is ignored, not an error
  const withScores = parse("WE", good("WE", { scores: { estimate: 62, traits: [{ key: "content", score: 2, max: 3 }] } }));
  assert.ok(!("scores" in withScores));
  assert.equal(withScores.traits.length, 7);
});

test("pte_writing: the answer may be inside a code fence, with chatter around it", () => {
  const r = parse("SWT", `Here you are:\n\`\`\`json\n${JSON.stringify(good("SWT"))}\n\`\`\`\nGood luck!`);
  assert.equal(r.taskCode, "SWT");
  assert.equal(r.traits.length, 4);
});

test("traits: a missing criterion is only a warning (the answer is still read), an unknown or repeated key is ignored, only key and feedbackVi are needed", () => {
  const r = parse("WE", good("WE", { traits: [{ key: "content", feedbackVi: "Tốt." }, { key: "Form", feedbackVi: "Ổn." }, { key: "pronunciation", feedbackVi: "x" }, { key: "content", feedbackVi: "lặp" }, { key: "grammar", feedbackVi: "" }, { key: "vocabulary", feedbackVi: "Hay.", score: 3, max: 3 }] }));
  assert.deepEqual(r.traits.map((t) => t.key), ["content", "form", "vocabulary"]);
  assert.deepEqual(r.traits[0], { key: "content", feedbackVi: "Tốt." }); // the first one wins
  assert.ok(!("score" in r.traits[2]));
  assert.equal(r.warnings.length, 1);
  assert.match(r.warnings[0], /Claude chưa nhận xét tiêu chí: development, grammar, linguistic-range, spelling/);
  assert.match(r.warnings[0], /vẫn lưu được/);
  const none = parse("SWT", good("SWT", { traits: undefined }));
  assert.deepEqual(none.traits, []);
  assert.equal(none.warnings.length, 1);
  assert.equal(parse("SWT", good("SWT", { traits: [] })).warnings.length, 1);
  fails("SWT", good("SWT", { traits: "content" }), /"traits" phải là một danh sách/);
});

test("errors: the 13 groups are accepted, including the PTE ones; a mistake in an error names it and saves nothing", () => {
  for (const type of ["articles", "listening-mishear", "pronunciation-fluency", "blank-collocation", "punctuation-spelling"]) {
    const r = parse("SST", good("SST", { errors: [err({ type, signature: `${type}:some-rule` })] }));
    assert.equal(r.errors[0].type, type);
  }
  assert.deepEqual(parse("WE", good("WE", { errors: [] })).errors, []); // no mistakes is fine
  fails("WE", good("WE", { errors: [err({ type: "grammar", signature: "grammar:x" })] }), /Lỗi 1: .*không thuộc các nhóm lỗi/);
  fails("WE", good("WE", { errors: [err({ type: "listening-mishear", signature: "articles:x" })] }), /phải bắt đầu bằng "listening-mishear:"/);
  fails("WE", good("WE", { errors: [err({ original: "" })] }), /Lỗi 1: .*thiếu original/);
  fails("WE", good("WE", { errors: [err({ severity: "huge" })] }), /severity/);
  fails("WE", good("WE", { errors: "none" }), /"errors" phải là một danh sách/);
  fails("WE", good("WE", { errors: undefined }), /"errors" phải là một danh sách/);
  fails("WE", good("WE", { errors: [5] }), /Lỗi 1 không phải một đối tượng/);
});

test("required fields: minimalCorrectedText and improvedText; the vocabulary and the templates are optional", () => {
  fails("WE", good("WE", { minimalCorrectedText: "" }), /thiếu minimalCorrectedText/);
  fails("WE", good("WE", { improvedText: undefined }), /thiếu improvedText/);
  fails("WE", good("WE", { band7Text: "x", improvedText: undefined }), /thiếu improvedText/); // the IELTS name is not accepted here
  const r = parse("WE", good("WE", { vocabularySuggestions: undefined, templateTips: undefined }));
  assert.deepEqual([r.vocabularySuggestions, r.templateTips], [[], []]);
  fails("WE", good("WE", { vocabularySuggestions: [{ word: "x" }] }), /Từ gợi ý 1/);
  fails("WE", good("WE", { vocabularySuggestions: "x" }), /"vocabularySuggestions" phải là một danh sách/);
});

test("templateTips: at most 3 are kept (the first 3), repeats and non-text entries are dropped", () => {
  assert.equal(MAX_TEMPLATE_TIPS, 3);
  const r = parse("WE", good("WE", { templateTips: ["A X.", "B Y.", "a x.", 5, "", "C Z.", "D W."] }));
  assert.deepEqual(r.templateTips, ["A X.", "B Y.", "C Z."]);
  fails("WE", good("WE", { templateTips: "A X." }), /"templateTips" phải là một danh sách/);
});

test("wrong answer for the question: another task, another question type, not JSON, a bad version; all say nothing was saved", () => {
  fails("WE", good("WE", { task: "writing_task2" }), /tác vụ "writing_task2", không phải "pte_writing"/);
  fails("WE", good("DI"), /tác vụ "pte_speaking", không phải "pte_writing"/);
  fails("WE", good("WE", { taskCode: "SWT" }), /taskCode "SWT" khác dạng câu đã chọn "WE"/);
  assert.equal(parse("WE", good("WE", { taskCode: undefined })).taskCode, "WE"); // taskCode is optional
  assert.throws(() => parse("WE", "Xin lỗi, tôi không làm được."), (e) => e instanceof AiFormatError && /Không thấy JSON/.test(e.message));
  assert.throws(() => parse("WE", good("WE", { schemaVersion: 7 })), /schemaVersion 7 không đúng/);
  assert.throws(() => parsePteResult("pte_writing", JSON.stringify(good("DI")), "DI"), /không dùng cho dạng câu "DI"/);
  assert.throws(() => parsePteResult("pte_speaking", "{}", "RA"), /không dùng cho dạng câu "RA"/);
  // several problems: the first three are shown, the rest counted
  const bad = good("WE", { errors: "x", minimalCorrectedText: "", improvedText: "", templateTips: 1 });
  fails("WE", bad, /và 1 lỗi nữa/);
});

test("pte_speaking: the transcript types are read with their three criteria", () => {
  for (const code of PTE_SPEAKING_TASKS) {
    const r = parse(code, good(code));
    assert.deepEqual(r.traits.map((t) => t.key), ["content", "grammar", "vocabulary"]);
    assert.equal(r.task, "pte_speaking");
  }
  const r = parse("DI", good("DI", { traits: [{ key: "pronunciation", feedbackVi: "x" }, { key: "fluency", feedbackVi: "y" }] }));
  assert.deepEqual(r.traits, []); // pronunciation and fluency are not graded here: ignored
  assert.equal(r.warnings.length, 1);
});

// ---- The prompt ----

const lineOf = (prompt, start) => prompt.split("\n").find((l) => l.startsWith(start));

test("pte_writing prompt: the type, the length rule, the criteria; no score asked; the practice-site score only when entered; no reference", () => {
  const input = { taskCode: "SWT", questionText: "Read the passage about bees.", text: "Bees help crops grow because they carry pollen.", wordCount: 8, signatures: ["articles:x", "articles:x", "tenses:y"] };
  const p = buildPtePrompt({ ...input, apeuniPct: 72 });
  assert.match(p, /TASK pte_writing/);
  assert.match(p, /"Summarize Written Text" \(SWT\)/);
  assert.match(p, /Do NOT give any score, band or estimate/);
  assert.match(p, /gave this answer 72%/);
  assert.match(p, /Length rule of SWT: 5 to 75 words, written as ONE sentence/);
  assert.match(p, /for each of content, form, grammar, vocabulary/);
  assert.match(p, /improvedText/);
  assert.match(p, /templateTips/);
  assert.match(p, /Existing signatures \(2\)/); // repeated signatures counted once
  assert.match(p, /Read the passage about bees\./);
  assert.match(p, /<<<BEGIN>>>\nBees help crops grow because they carry pollen\.\n<<<END>>>/);
  assert.ok(!/APEUni|apeuni|Cambridge/.test(p.replace(/practice website/g, "")));
  assert.doesNotMatch(buildPtePrompt(input), /gave this answer/); // no score entered: nothing about it
  assert.doesNotMatch(p, /"estimate"|"bands"|"scores"/);
  const types = lineOf(p, '- "type": one of').replace(/\.$/, "").split(": one of ")[1].split(", ");
  assert.equal(types.length, 13);
  assert.ok(["listening-mishear", "pronunciation-fluency", "blank-collocation"].every((g) => types.includes(g)));
  for (const [code, rule] of [["WE", "200 to 300 words"], ["SST", "50 to 70 words"]]) assert.match(buildPtePrompt({ ...input, taskCode: code }), new RegExp(`Length rule of ${code}: ${rule}`));
  assert.equal(limitRuleText("DI"), "");
  assert.doesNotMatch(buildPtePrompt({ ...input, taskCode: "DI" }), /Length rule/);
});

test("pte_speaking prompt: a transcript, no judging of pronunciation or fluency", () => {
  const p = buildPtePrompt({ taskCode: "DI", questionText: "A bar chart of sales.", text: "The chart shows that sales rose.", wordCount: 6, signatures: [] });
  assert.match(p, /TASK pte_speaking/);
  assert.match(p, /transcript/);
  assert.match(p, /Do NOT judge pronunciation, accent or fluency/);
  assert.match(p, /for each of content, grammar, vocabulary/);
  assert.match(p, /cannot see the image/);
  assert.doesNotMatch(buildPtePrompt({ taskCode: "WE", questionText: "q", text: "t", wordCount: 1 }), /pronunciation, accent/);
  assert.throws(() => buildPtePrompt({ taskCode: "RA", text: "x" }), /chưa hỗ trợ/);
  assert.throws(() => buildPtePrompt({ taskCode: "WE", text: "  " }), /Chưa có nội dung/);
});

test("startTask('pte_writing' / 'pte_speaking'): a prompt and an accept() that checks the JSON for that question type", () => {
  const session = startTask("pte_writing", { taskCode: "WE", questionText: "q", text: "t t t", wordCount: 3, signatures: [] });
  assert.equal(session.mode, "manual");
  assert.match(session.prompt, /TASK pte_writing/);
  assert.equal(session.accept(JSON.stringify(good("WE"))).taskCode, "WE");
  assert.throws(() => session.accept(JSON.stringify(good("WE", { taskCode: "SWT" }))), AiFormatError);
  const speak = startTask("pte_speaking", { taskCode: "RL", questionText: "", text: "t", wordCount: 1, signatures: [] });
  assert.equal(speak.accept(JSON.stringify(good("RL"))).task, "pte_speaking");
});

// ---- Length rules ----

test("sentenceCount: ends of sentences (a capital after the full stop), 'e.g.' and decimals do not split; no ending counts as one", () => {
  assert.equal(sentenceCount(""), 0);
  assert.equal(sentenceCount("   "), 0);
  assert.equal(sentenceCount("One sentence without a stop"), 1);
  assert.equal(sentenceCount("One sentence."), 1);
  assert.equal(sentenceCount("First one. Second one."), 2);
  assert.equal(sentenceCount("First one. Second one! Third one?"), 3);
  assert.equal(sentenceCount("It rose by 3.5 percent, e.g. in March, and then fell."), 1);
  assert.equal(sentenceCount('He said "stop." Then he left.'), 2);
  assert.equal(sentenceCount("It works.\nIt really works."), 2);
  assert.equal(sentenceCount("lower case. after the stop"), 1); // no capital: not counted
});

test("wordLimitWarning: SWT 5-75 words and ONE sentence; WE 200-300; SST 50-70; speaking types and empty text have no rule", () => {
  const words = (k) => Array.from({ length: k }, (_, i) => `w${i}`).join(" ");
  assert.deepEqual(wordLimitWarning("SWT", words(20) + "."), { words: 20, sentences: 1, level: "ok", messages: [] });
  assert.equal(wordLimitWarning("SWT", words(5)).level, "ok");
  assert.equal(wordLimitWarning("SWT", words(75)).level, "ok");
  const few = wordLimitWarning("SWT", "Too short.");
  assert.equal(few.level, "warn");
  assert.match(few.messages[0], /SWT cần 5–75 từ: bài đang có 2 từ, ít hơn 5/);
  assert.match(wordLimitWarning("SWT", words(76)).messages[0], /nhiều hơn 75/);
  const two = wordLimitWarning("SWT", `${words(10)}. ${"Another"} ${words(10)}.`);
  assert.equal(two.level, "warn");
  assert.equal(two.sentences, 2);
  assert.match(two.messages[0], /SWT phải là MỘT câu: bài có khoảng 2 câu/);
  const both = wordLimitWarning("SWT", "No. Yes.");
  assert.equal(both.messages.length, 2); // too short and two sentences
  assert.equal(wordLimitWarning("WE", words(250)).level, "ok");
  assert.equal(wordLimitWarning("WE", `${words(100)}. ${words(150)}.`).level, "ok"); // several sentences are fine in an essay
  assert.match(wordLimitWarning("WE", words(199)).messages[0], /WE cần 200–300 từ: bài đang có 199 từ, ít hơn 200/);
  assert.match(wordLimitWarning("WE", words(301)).messages[0], /nhiều hơn 300/);
  assert.equal(wordLimitWarning("SST", words(50)).level, "ok");
  assert.equal(wordLimitWarning("SST", words(70)).level, "ok");
  assert.equal(wordLimitWarning("SST", words(49)).level, "warn");
  assert.equal(wordLimitWarning("SST", words(71)).level, "warn");
  for (const code of PTE_SPEAKING_TASKS) assert.equal(wordLimitWarning(code, words(500)).level, "none");
  assert.equal(wordLimitWarning("WE", "").level, "none");
  assert.equal(wordLimitWarning("", words(10)).level, "none");
  assert.equal(limitRuleText("WE"), "200 to 300 words");
});

// ---- The two parts do not share their answers ----

test("submissionsOfPart: an answer without `exam` is IELTS; the PTE picker of IELTS never lists PTE answers; deleted ones are gone", () => {
  const ielts = { id: "i1", kind: "writing", source: { book: 15, test: 1, task: 2 }, text: "An essay.", status: "analyzed", ...stamp };
  const ielts2 = { ...ielts, id: "i2", exam: "ielts" };
  const pte = sub("WE");
  const gone = sub("WE", { deleted: true });
  const all = [ielts, ielts2, pte, gone];
  assert.deepEqual(submissionsOfPart(all, "ielts").map((s) => s.id), ["i1", "i2"]);
  assert.deepEqual(submissionsOfPart(all, "pte").map((s) => s.id), [pte.id]);
  assert.equal(isPteSubmission(pte), true);
  assert.equal(isPteSubmission(ielts), false);
  assert.deepEqual(pickerSubmissions(all, "writing").map((s) => s.id).sort(), ["i1", "i2"]); // the IELTS list has no PTE answer
});

// ---- The store: the same question, grouped ----

test("questionKey / groupAnswers: the same question (letters and spaces aside) of the same type is one group; different type or no question stands apart", () => {
  assert.equal(questionKey("WE", "  Some   QUESTION "), questionKey("WE", "some question"));
  assert.notEqual(questionKey("WE", "q"), questionKey("SWT", "q"));
  assert.equal(questionKey("WE", "   "), "");
  const a1 = sub("WE", { prompt: "Technology: good or bad?", createdAt: "2026-12-01T08:00:00Z", updatedAt: "2026-12-01T08:00:00Z", wordCount: 210, apeuni: { scorePct: 55 } });
  const a2 = sub("WE", { prompt: "  technology:  GOOD or bad? ", createdAt: "2026-12-05T08:00:00Z", updatedAt: "2026-12-05T08:00:00Z", wordCount: 250, apeuni: { scoreRaw: 18, scoreMax: 20 }, result: { errors: [{}, {}] }, status: "analyzed" });
  const other = sub("WE", { prompt: "Another question", createdAt: "2026-12-03T08:00:00Z", updatedAt: "2026-12-03T08:00:00Z" });
  const sameTextOtherType = sub("SWT", { prompt: "Technology: good or bad?", createdAt: "2026-12-02T08:00:00Z", updatedAt: "2026-12-02T08:00:00Z" });
  const noQ1 = sub("SST", { prompt: "", createdAt: "2026-12-04T08:00:00Z", updatedAt: "2026-12-04T08:00:00Z" });
  const noQ2 = sub("SST", { prompt: "", createdAt: "2026-12-04T09:00:00Z", updatedAt: "2026-12-04T09:00:00Z" });
  const empty = sub("WE", { text: "   " });
  const groups = groupAnswers([a1, a2, other, sameTextOtherType, noQ1, noQ2, empty, sub("WE", { deleted: true }), { id: "ielts", kind: "writing", text: "x", ...stamp }]);
  assert.equal(groups.length, 5); // the question twice = 1 group; other; other type; two answers without a question
  const tech = groups.find((g) => g.attempts.length === 2);
  assert.equal(tech.task, "WE");
  assert.deepEqual(tech.attempts.map((a) => a.id), [a2.id, a1.id]); // newest first
  assert.deepEqual(tech.attempts.map((a) => [a.date, a.words, a.scorePct, a.errors, a.status]), [["2026-12-05", 250, 90, 2, "analyzed"], ["2026-12-01", 210, 55, null, "draft"]]);
  assert.equal(groups[0].attempts[0].id, a2.id); // the group with the newest answer first
  assert.equal(groups.filter((g) => g.attempts.length === 1 && g.task === "SST").length, 2);
  const byTask = groupsByTask(groups);
  assert.deepEqual(byTask.map((x) => [x.task, x.groups.length]), [["WE", 2], ["SWT", 1], ["SST", 2]]);
  assert.equal(pteAnswers([empty]).length, 0);
});

// ---- One practice log per answer ----

test("logFieldsOf / hasApeuniScore: the log holds the type, the reference and the score of the practice site", () => {
  const s = sub("WE", { apeuni: { scoreRaw: 18, scoreMax: 20, scorePct: 90 }, source: { exam: "pte", task: "WE", ref: "APEUni #77" } });
  assert.deepEqual(logFieldsOf(s), { task: "WE", ref: "APEUni #77", submissionId: s.id, scoreRaw: 18, scoreMax: 20, scorePct: 90 });
  assert.deepEqual(logFieldsOf(sub("DI", { apeuni: undefined })), { task: "DI", ref: "APEUni #1", submissionId: `s${n}`, scoreRaw: null, scoreMax: null, scorePct: null });
  assert.equal(hasApeuniScore({ scorePct: 0 }), true);
  assert.equal(hasApeuniScore({ scoreRaw: 3, scoreMax: 4 }), true);
  assert.equal(hasApeuniScore({ scoreRaw: null, scoreMax: null, scorePct: null }), false);
  assert.equal(hasApeuniScore(undefined), false);
});

test("planPteLog: created the first time there is a score or an analysis (items 1, today); then updated IN PLACE, never a second log", () => {
  const today = "2026-12-09";
  // no score, not analysed: nothing yet
  assert.deepEqual(planPteLog(null, sub("WE"), today), { action: "none" });
  // the first score: a log
  const scored = sub("WE", { apeuni: { scoreRaw: 15, scoreMax: 20, scorePct: 75 } });
  const created = planPteLog(null, scored, today);
  assert.equal(created.action, "create");
  assert.deepEqual(created.fields, { task: "WE", ref: "APEUni #1", submissionId: scored.id, scoreRaw: 15, scoreMax: 20, scorePct: 75, items: 1, date: today, durationMin: null, note: "" });
  // the first analysis without any score: a log without a score
  const analysed = sub("SWT", { status: "analyzed" });
  const c2 = planPteLog(null, analysed, today);
  assert.equal(c2.action, "create");
  assert.equal(c2.fields.scorePct, null);
  assert.equal(c2.fields.items, 1);
  // the log exists: the same score changes nothing; a changed score or reference updates THAT log; the date and the items are not touched
  const log = { id: "log1", ...created.fields };
  assert.deepEqual(planPteLog(log, scored, "2026-12-20"), { action: "none" });
  const rescored = { ...scored, apeuni: { scoreRaw: null, scoreMax: null, scorePct: 82 } };
  const upd = planPteLog(log, rescored, "2026-12-20");
  assert.equal(upd.action, "update");
  assert.deepEqual([upd.fields.scoreRaw, upd.fields.scoreMax, upd.fields.scorePct], [null, null, 82]);
  assert.ok(!("date" in upd.fields) && !("items" in upd.fields));
  assert.equal(planPteLog(log, { ...scored, source: { ...scored.source, ref: "APEUni #99" } }, today).action, "update");
  assert.equal(planPteLog(log, { ...scored, apeuni: { scoreRaw: null, scoreMax: null, scorePct: null } }, today).action, "update"); // the score cleared: the log stays, without it
  // a log of an answer that had no score at first and then got one
  const bare = { id: "log2", ...c2.fields };
  assert.equal(planPteLog(bare, analysed, today).action, "none");
  assert.equal(planPteLog(bare, { ...analysed, apeuni: { scorePct: 60 } }, today).action, "update");
});

test("the score typed for an answer goes through the same check as a practice log (raw / max or %)", () => {
  assert.deepEqual(validateScore({ scoreRaw: "3", scoreMax: "4" }).score, { scoreRaw: 3, scoreMax: 4, scorePct: 75 });
  assert.deepEqual(validateScore({ scorePct: "64" }).score, { scoreRaw: null, scoreMax: null, scorePct: 64 });
  assert.deepEqual(validateScore({ scoreRaw: "", scoreMax: "", scorePct: "" }), { errors: [], score: { scoreRaw: null, scoreMax: null, scorePct: null } });
  assert.deepEqual(validateScore({ scoreRaw: 2, scoreMax: 3, scorePct: 10 }).score.scorePct, 67);
  assert.equal(validateScore({ scoreRaw: 5 }).errors[0].field, "scoreRaw");
  assert.match(validateScore({ scoreRaw: 6, scoreMax: 5 }).errors[0].message, /không được lớn hơn/);
  assert.match(validateScore({ scorePct: 101 }).errors[0].message, /0 đến 100/);
  assert.deepEqual(validateScore(undefined).score, { scoreRaw: null, scoreMax: null, scorePct: null });
});

// ---- The template tray ----

test("buildTemplateRows: new, already in 'Template & câu hay' (letters and spaces aside), already saved from this answer", () => {
  const notes = [{ id: "n1", kind: "sentence", text: "While   X, it is undeniable that Y.", usage: "pte-we", links: [], ...stamp }, { id: "n2", kind: "sentence", text: "Gone.", deleted: true, links: [], createdAt: "x", updatedAt: "x" }];
  const rows = buildTemplateRows(["while x, it is undeniable that y.", "On the one hand, X; on the other hand, Y.", "Gone.", "Saved one."], notes, ["saved one."]);
  assert.deepEqual(rows.map((r) => [r.label, r.checked, r.saved]), [["Đã có", false, false], ["Mới", true, false], ["Mới", true, false], ["Đã lưu", false, true]]);
  assert.equal(rows[0].existing.id, "n1");
  assert.equal(rows[2].existing, null); // a deleted sentence does not count
  assert.deepEqual(buildTemplateRows([], notes), []);
  assert.deepEqual(buildTemplateRows(undefined, notes), []);
});
