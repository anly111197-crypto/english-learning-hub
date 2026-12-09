// Prompts for Claude (spec 7.3). Pure text builders: same prompt for copy/paste now and the API in step 9.
// Only what the learner typed goes in (words, their own context sentences, wrong sentences, existing signatures):
// no book/test names, no learning progress.
import { errorTypesFor, SENTENCE_FUNCTIONS, SENTENCE_USAGE } from "../services/taxonomy.js";
import { pteTask } from "../services/pte-taxonomy.js";
import { PTE_TRAITS, claudeTaskOf, limitRuleText, kindOfTask } from "../services/pte-writing.js";
import { AI_SCHEMA_VERSION, POS_VALUES, MAX_ENRICH_BATCH, CRITERIA, CRITERIA_LABELS, ANALYSIS_TASKS, ITEMS_PER_ERROR, MAX_EXERCISE_ERRORS, MAX_SENTENCE_PHRASES } from "./schema.js";

const MAX_SIGNATURES = 200;
const json = (value) => JSON.stringify(value, null, 2);

const COMMON = [
  "You are helping a Vietnamese learner who is preparing for IELTS Academic (target band 6.5-7.0).",
  "Reply with ONE JSON object and nothing else: no greeting, no explanation outside the JSON. A ```json code block is fine.",
  "Every item in your answer must keep the exact \"id\" it was given. Return one item per input item.",
  "Write explanations and meanings in Vietnamese; keep English terms in English.",
];

export function buildVocabEnrichPrompt(items) {
  const input = items.map((i) => ({ id: i.id, word: i.word, ...(i.context ? { context: i.context } : {}) }));
  return [
    ...COMMON,
    "",
    "TASK vocab_enrich: complete these vocabulary cards. The learner typed only the word, often while listening or reading a test, and sometimes with the sentence it appeared in.",
    "",
    "For each item return:",
    '- "id": copy from the input.',
    '- "lemma": dictionary form, lowercase (for a collocation or phrase, the phrase in its base form).',
    `- "pos": one of ${POS_VALUES.join(", ")}.`,
    '- "ipa": IPA with slashes, e.g. "/ˈmɪtɪɡeɪt/".',
    '- "meaningVi": a short Vietnamese meaning. If "context" is given, choose the meaning that fits THAT sentence. With no context, give the meaning most common in IELTS Academic texts.',
    '- "collocations": 2 to 4 useful collocations (array of strings, may be empty).',
    '- "example": ONE short, natural English example sentence you write yourself.',
    '- "wordFamily": related forms such as noun/verb/adjective (array of strings, may be empty).',
    '- "noteVi" (optional): if the typed word looks MISSPELLED (common when typed from listening), put the correct word in "lemma" and explain in Vietnamese in "noteVi" what the learner probably meant. Leave "noteVi" out when the word is fine.',
    "Do not invent sources, do not quote textbooks, and do not mention Cambridge.",
    "",
    "Answer format:",
    json({
      schemaVersion: AI_SCHEMA_VERSION,
      task: "vocab_enrich",
      items: [{ id: "<id>", lemma: "mitigate", pos: "verb", ipa: "/ˈmɪtɪɡeɪt/", meaningVi: "giảm nhẹ", collocations: ["mitigate the impact"], example: "Governments must mitigate the effects of climate change.", wordFamily: ["mitigation (n)"], noteVi: "" }],
    }),
    "",
    `Input (${input.length} item${input.length === 1 ? "" : "s"}):`,
    json(input),
  ].join("\n");
}

// exam: "pte" also offers the three PTE groups (spec 11.10); the default is the 10 groups of IELTS.
export function buildErrorEnrichPrompt(items, signatures = [], exam = "ielts") {
  const input = items.map((i) => ({ id: i.id, original: i.original, ...(i.corrected ? { learnerCorrection: i.corrected } : {}) }));
  const known = [...new Set(signatures.map((s) => String(s).trim()).filter(Boolean))].slice(0, MAX_SIGNATURES);
  return [
    ...COMMON,
    "",
    "TASK error_enrich: classify these mistakes the learner wrote down and fix them.",
    "",
    "For each item return:",
    '- "id": copy from the input.',
    `- "type": one of ${errorTypesFor(exam).map((t) => t.slug).join(", ")}.`,
    '- "signature": "<type>:<rule>" in lowercase kebab-case, e.g. "articles:zero-article-uncountable". The part before the colon must equal "type".',
    '    Choose a signature from the EXISTING list below whenever one describes the same rule. Create a new one only when none matches.',
    '- "corrected": the MINIMAL correction of the sentence: fix only the mistake, keep the learner\'s meaning and words. If "learnerCorrection" is given and is right, use it. Do not upgrade the style.',
    '- "explanationVi": a short explanation in Vietnamese of why it is wrong.',
    '- "correctExample": ONE different, short English sentence showing the same rule used correctly.',
    "Do not invent sources and do not mention Cambridge.",
    "",
    `Existing signatures (${known.length}):`,
    json(known),
    "",
    "Answer format:",
    json({
      schemaVersion: AI_SCHEMA_VERSION,
      task: "error_enrich",
      items: [{ id: "<id>", type: "articles", signature: "articles:zero-article-uncountable", corrected: "Technology has changed.", explanationVi: "...", correctExample: "Information is power." }],
    }),
    "",
    `Input (${input.length} item${input.length === 1 ? "" : "s"}):`,
    json(input),
  ].join("\n");
}

// input: { items, signatures? }
export function buildSentenceEnrichPrompt(items) {
  const input = items.map((i) => ({
    id: i.id, sentence: i.sentence, usage: i.usage,
    ...(i.function ? { function: i.function } : {}), ...(i.topic ? { topic: i.topic } : {}),
  }));
  return [
    ...COMMON,
    "",
    "TASK sentence_enrich: the learner saved useful sentences for IELTS Writing and Speaking. Explain each one so it can be reused.",
    `"usage" is one of ${SENTENCE_USAGE.map((u) => u.value).join(", ")} (task1 = Writing Task 1, task2 = Writing Task 2, general = any).`,
    "",
    "For each item return:",
    '- "id": copy from the input.',
    '- "meaningVi": a short Vietnamese explanation of what the sentence says and when it is used.',
    '- "frame": a reusable template of the sentence. Keep the linking words and the grammar skeleton, and replace the content with capital-letter slots such as X, Y, Z, e.g. "While X, it is undeniable that Y."',
    `- "phrases": 1 to ${MAX_SENTENCE_PHRASES} worthwhile expressions from the sentence, as [{ "phrase": "...", "meaningVi": "..." }] (the phrase in its base form, as written in the sentence).`,
    '- "example": ONE new English sentence that you write yourself, built on the same frame but about a DIFFERENT topic from the original.',
    '- "exampleTopic": the topic of that new sentence, one or two words in English.',
    `- "function" (only when the input item has no "function"): your suggestion for the job of the sentence, one of ${SENTENCE_FUNCTIONS.map((f) => f.value).join(", ")}. Leave it out when the input already has one.`,
    "Do not invent sources, do not quote textbooks, and do not mention Cambridge.",
    "",
    "Answer format:",
    json({
      schemaVersion: AI_SCHEMA_VERSION,
      task: "sentence_enrich",
      items: [{
        id: "<id>", meaningVi: "...", frame: "While X, it is undeniable that Y.",
        phrases: [{ phrase: "it is undeniable that", meaningVi: "không thể phủ nhận rằng" }],
        example: "While online shopping saves time, it is undeniable that it can hurt local shops.", exampleTopic: "shopping", function: "concession",
      }],
    }),
    "",
    `Input (${input.length} item${input.length === 1 ? "" : "s"}):`,
    json(input),
  ].join("\n");
}

export function buildPrompt(task, input) {
  if (!Array.isArray(input?.items) || input.items.length === 0) throw new Error("Không có mục nào để gửi Claude.");
  if (input.items.length > MAX_ENRICH_BATCH) throw new Error(`Mỗi lần chỉ gửi tối đa ${MAX_ENRICH_BATCH} mục.`);
  if (task === "vocab_enrich") return buildVocabEnrichPrompt(input.items);
  if (task === "error_enrich") return buildErrorEnrichPrompt(input.items, input.signatures, input.exam);
  if (task === "sentence_enrich") return buildSentenceEnrichPrompt(input.items);
  throw new Error(`Tác vụ "${task}" chưa hỗ trợ.`);
}

// ---- Writing & Speaking analysis (spec 5.6, 7.3) ----

const TASK_HEADLINE = {
  writing_task1: "assess this IELTS Academic Writing Task 1 report written by the learner",
  writing_task2: "assess this IELTS Academic Writing Task 2 essay written by the learner",
  speaking: "assess this IELTS Speaking answer. The learner typed the transcript themselves from memory or a recording",
};

// input: { questionText, text, wordCount, taskType, part, signatures }. Only what the learner typed goes in.
export function buildAnalysisPrompt(task, input) {
  if (!ANALYSIS_TASKS.includes(task)) throw new Error(`Tác vụ "${task}" chưa hỗ trợ.`);
  if (!String(input?.text ?? "").trim()) throw new Error("Chưa có nội dung để gửi Claude.");
  const criteria = CRITERIA[task];
  const known = [...new Set((input.signatures ?? []).map((s) => String(s).trim()).filter(Boolean))].slice(0, MAX_SIGNATURES);
  const isSpeaking = task === "speaking";
  const isTask1 = task === "writing_task1";
  const unit = isSpeaking ? "transcript" : "text";

  const lines = [
    "You are an experienced IELTS examiner helping a Vietnamese learner whose target is band 6.5-7.0.",
    "Reply with ONE JSON object and nothing else: no greeting, no explanation outside the JSON. A ```json code block is fine.",
    "Write all explanations and feedback in Vietnamese; keep English terms in English.",
    "",
    `TASK ${task}: ${TASK_HEADLINE[task]}.`,
    "",
    `Bands: give "bands" with ${criteria.map((c) => `"${c}" (${CRITERIA_LABELS[c]})`).join(", ")} and "overall". Every band is a number from 0 to 9 in steps of 0.5. Be honest, not generous.`,
    '"overall" must be the average of the four criteria, rounded to the nearest 0.5 (6.25 becomes 6.5, 6.75 becomes 7.0).',
    `Give "criteriaFeedbackVi": one short Vietnamese comment for each of ${criteria.join(", ")}.`,
    "",
    `Give "errors": the real mistakes in the learner's ${unit}, one object each:`,
    '- "original": the wrong words copied EXACTLY (character for character) from the learner\'s text. Keep it short: only the wrong phrase or sentence part.',
    '- "corrected": the MINIMAL correction of that phrase: fix only the mistake, keep the learner\'s meaning and words. Do not upgrade the style here.',
    `- "type": one of ${errorTypesFor("ielts").map((t) => t.slug).join(", ")}.`,
    '- "signature": "<type>:<rule>" in lowercase kebab-case, e.g. "articles:zero-article-uncountable". The part before the colon must equal "type".',
    "    Choose a signature from the EXISTING list below whenever one describes the same rule. Create a new one only when none matches.",
    '- "explanationVi": a short Vietnamese explanation. "correctExample": one different short English sentence using the rule correctly.',
    '- "severity": "high" (blocks understanding or a repeated basic error), "medium", or "low" (small slip).',
    '- "start" and "end" (optional): 0-based character offsets of "original" in the learner\'s text, end exclusive. Leave them out if you are not sure.',
    'If the same signature occurs many times, list it at most 2 times in "errors" (the clearest examples). Do not list the same mistake again and again.',
    "",
    `"minimalCorrectedText": the learner's whole ${unit} with ONLY the mistakes fixed: same words, same ideas, same order.`,
    `"band7Text": a separate rewrite of the whole ${unit} at band 7.0+ level that keeps the learner's ideas. This is where better wording belongs.`,
    '"vocabularySuggestions": 4 to 8 words or collocations worth learning for this topic (they need not appear in the learner\'s text); each with "word", "lemma", "pos" (' +
      `${POS_VALUES.join(", ")}), "ipa", "meaningVi", "collocations" (array), "example" (one short sentence you write).`,
    "Do not invent sources, do not quote textbooks, and do not present any text as a 'Band 8 model answer'.",
  ];

  if (isTask1) {
    lines.push(
      "",
      "IMAGE: the learner will ATTACH the chart / table / diagram as an image in this conversation. If an image is attached, use it to check every number and the overview, and say so in the TA feedback.",
      'If NO image is attached, do not guess any figures: write exactly "không kiểm tra được độ chính xác số liệu" in the TA feedback, judge only the language and structure, and set "dataAccuracyChecked" to false.',
      'Add "dataAccuracyChecked": true when you checked the figures against an attached image, otherwise false.');
  }
  if (isSpeaking) {
    lines.push(
      "",
      "PRONUNCIATION: you cannot hear the learner, only read a typed transcript. Do not claim to assess real pronunciation.",
      'Give "P" only as an ESTIMATE from the text (for example word choice and stress-related spelling problems) and say clearly in the P feedback that it is an estimate, not a real pronunciation score.',
      "Judge fluency from what the text shows (fillers, repetition, self-corrections, coherence). Spoken English is less formal: do not mark normal contractions or discourse markers as errors.");
  }

  const example = {
    schemaVersion: AI_SCHEMA_VERSION,
    task,
    bands: { overall: 6.0, ...Object.fromEntries(criteria.map((c) => [c, 6.0])) },
    criteriaFeedbackVi: Object.fromEntries(criteria.map((c) => [c, "..."])),
    errors: [{ original: "the technology has changed", corrected: "technology has changed", type: "articles", signature: "articles:zero-article-uncountable", explanationVi: "...", correctExample: "...", severity: "medium", start: 112, end: 138 }],
    minimalCorrectedText: "...",
    band7Text: "...",
    vocabularySuggestions: [{ word: "mitigate", lemma: "mitigate", pos: "verb", ipa: "/ˈmɪtɪɡeɪt/", meaningVi: "...", collocations: ["mitigate the impact"], example: "..." }],
    ...(isTask1 ? { dataAccuracyChecked: false } : {}),
  };
  lines.push("", `Existing signatures (${known.length}):`, json(known), "", "Answer format:", json(example), "");

  const meta = [isSpeaking ? (input.part ? `IELTS Speaking Part ${input.part}` : "IELTS Speaking") : isTask1 ? "IELTS Academic Writing Task 1" : "IELTS Academic Writing Task 2"];
  if (input.taskType) meta.push(String(input.taskType));
  lines.push(`Task: ${meta.join(" · ")}`);
  lines.push(`Question given to the learner:\n${String(input.questionText ?? "").trim() || "(not provided)"}`);
  lines.push(`Learner's ${unit} (${Number(input.wordCount) || 0} words), between the markers:`, "<<<BEGIN>>>", String(input.text).trim(), "<<<END>>>");
  return lines.join("\n");
}
// ---- PTE written answers and transcripts (step P3, spec 11.10) ----

// input: { taskCode ("WE", "SWT", "SST", "DI", "RL", "SGD", "RTS"), questionText, text, wordCount, apeuniPct?, signatures }.
// Only what the learner typed goes in (the type, the question they typed, their answer, the score of the practice site if they
// entered one, the signatures already used): no reference to the practice site, no progress. Claude gives NO score.
export function buildPtePrompt(input) {
  const code = input?.taskCode;
  const task = claudeTaskOf(code);
  if (!task) throw new Error(`Dạng câu "${code}" chưa hỗ trợ.`);
  if (!String(input.text ?? "").trim()) throw new Error("Chưa có nội dung để gửi Claude.");
  const info = pteTask(code);
  const traits = PTE_TRAITS[code];
  const isSpeaking = kindOfTask(code) === "speaking";
  const unit = isSpeaking ? "transcript" : "answer";
  const known = [...new Set((input.signatures ?? []).map((s) => String(s).trim()).filter(Boolean))].slice(0, MAX_SIGNATURES);
  const rule = limitRuleText(code);

  const lines = [
    "You are an experienced PTE Academic teacher helping a Vietnamese learner.",
    "Reply with ONE JSON object and nothing else: no greeting, no explanation outside the JSON. A ```json code block is fine.",
    "Write all explanations and feedback in Vietnamese; keep English terms in English.",
    "",
    `TASK ${task}: give feedback on this ${unit} for the PTE Academic question type "${info.name}" (${code}).`,
    "The learner practised on a practice website that has ALREADY graded it. Do NOT give any score, band or estimate, and do not predict one.",
    ...(Number.isFinite(input.apeuniPct) ? [`For your information only (do not comment on it): the practice website gave this ${unit} ${input.apeuniPct}%.`] : []),
    ...(rule ? [`Length rule of ${code}: ${rule}. Keep "improvedText" inside it.`] : []),
    "",
    `Give "traits": one object { "key", "feedbackVi" } for each of ${traits.join(", ")}: one or two short Vietnamese sentences on what is good and what to fix. No numbers.`,
    "",
    `Give "errors": the real mistakes in the learner's ${unit}, one object each:`,
    '- "original": the wrong words copied EXACTLY (character for character) from the learner\'s text. Keep it short: only the wrong phrase or sentence part.',
    '- "corrected": the MINIMAL correction of that phrase: fix only the mistake, keep the learner\'s meaning and words. Do not upgrade the style here.',
    `- "type": one of ${errorTypesFor("pte").map((t) => t.slug).join(", ")}.`,
    '- "signature": "<type>:<rule>" in lowercase kebab-case, e.g. "articles:zero-article-uncountable". The part before the colon must equal "type".',
    "    Choose a signature from the EXISTING list below whenever one describes the same rule. Create a new one only when none matches.",
    '- "explanationVi": a short Vietnamese explanation. "correctExample": one different short English sentence using the rule correctly.',
    '- "severity": "high" (blocks understanding or a repeated basic error), "medium", or "low" (small slip).',
    '- "start" and "end" (optional): 0-based character offsets of "original" in the learner\'s text, end exclusive. Leave them out if you are not sure.',
    'If the same signature occurs many times, list it at most 2 times in "errors" (the clearest examples).',
    "",
    `"minimalCorrectedText": the learner's whole ${unit} with ONLY the mistakes fixed: same words, same ideas, same order.`,
    `"improvedText": a separate, better version of the whole ${unit} that keeps the learner's ideas. This is where better wording belongs.`,
    '"vocabularySuggestions" (optional): 3 to 6 words or collocations worth learning for this topic, each with "word", "lemma", "pos" (' +
      `${POS_VALUES.join(", ")}), "ipa", "meaningVi", "collocations" (array), "example" (one short sentence you write).`,
    `"templateTips" (optional): at most 3 reusable template sentences or frames for ${code} with placeholders such as X and Y, written by you (do not copy them from any website or book).`,
    "Do not invent sources and do not present any text as an official model answer.",
  ];
  if (isSpeaking) {
    lines.push(
      "",
      "SPEECH: you cannot hear the learner, you only read a transcript made by speech recognition. Do NOT judge pronunciation, accent or fluency.",
      "Judge only the content, the structure and templates, the grammar and the vocabulary. Spoken English is less formal: do not mark normal contractions or discourse markers as errors.",
      ...(code === "DI" ? ["Describe Image: you cannot see the image unless the learner attaches it, so judge how the description is organised and worded, not whether it matches the image."] : []));
  }

  const example = {
    schemaVersion: AI_SCHEMA_VERSION,
    task,
    taskCode: code,
    traits: traits.map((k) => ({ key: k, feedbackVi: "..." })),
    errors: [{ original: "the technology has changed", corrected: "technology has changed", type: "articles", signature: "articles:zero-article-uncountable", explanationVi: "...", correctExample: "...", severity: "medium" }],
    minimalCorrectedText: "...",
    improvedText: "...",
    vocabularySuggestions: [{ word: "mitigate", lemma: "mitigate", pos: "verb", ipa: "/ˈmɪtɪɡeɪt/", meaningVi: "...", collocations: ["mitigate the impact"], example: "..." }],
    templateTips: ["While X, it is undeniable that Y."],
  };
  lines.push("", `Existing signatures (${known.length}):`, json(known), "", "Answer format:", json(example), "");
  lines.push(`Question type: ${info.name} (${code})`);
  lines.push(`Question or text given to the learner:\n${String(input.questionText ?? "").trim() || "(not provided)"}`);
  lines.push(`Learner's ${unit} (${Number(input.wordCount) || 0} words), between the markers:`, "<<<BEGIN>>>", String(input.text).trim(), "<<<END>>>");
  return lines.join("\n");
}

// ---- Exercises from mistakes (spec 5.8, 7.3) ----

// items: [{ errorId, original, corrected, type, signature, ruleVi, correctExample }]. Only what the learner wrote
// and the rule of the mistake: no book or test names, no progress.
export function buildExercisePrompt(items) {
  if (!Array.isArray(items) || items.length === 0) throw new Error("Chưa chọn lỗi nào để tạo bài tập.");
  if (items.length > MAX_EXERCISE_ERRORS) throw new Error(`Mỗi bài tập chỉ có tối đa ${MAX_EXERCISE_ERRORS} lỗi.`);
  const input = items.map((e) => ({
    errorId: e.errorId, learnerWrongSentence: e.original, correctedSentence: e.corrected, type: e.type, signature: e.signature,
    ...(e.ruleVi ? { ruleVi: e.ruleVi } : {}), ...(e.correctExample ? { correctExample: e.correctExample } : {}),
  }));
  const total = items.length * ITEMS_PER_ERROR;
  const lines = [
    "You are an English teacher for a Vietnamese learner preparing for IELTS Academic (target band 6.5-7.0).",
    "Reply with ONE JSON object and nothing else: no greeting, no explanation outside the JSON. A ```json code block is fine.",
    "Write explanations in Vietnamese; keep English terms in English.",
    "",
    `TASK exercise_generate: write practice questions for ${items.length} grammar mistake${items.length === 1 ? "" : "s"} the learner made. ` +
      `Write EXACTLY ${ITEMS_PER_ERROR} questions for each mistake (${total} in all), each practising the same rule as that mistake.`,
    "Mix the kinds: for each mistake use at least two different kinds. The kinds are:",
    '- "fill": a sentence with ONE blank written as ___ (three underscores); "answer" is the word or words that fill it.',
    '- "correct": "question" is ONE sentence that contains the same kind of mistake (just the sentence, no instruction); "answer" is the whole sentence with the minimal correction.',
    '- "choose": multiple choice; "options" has 3 or 4 different choices and "answer" is exactly one of them.',
    '- "rewrite": "question" is the instruction plus the sentence to rewrite (for example a hint to use the rule); "answer" is a model rewrite.',
    "",
    "Rules for every question:",
    "- Write NEW sentences on IELTS Academic topics (education, environment, technology, health, work, society). Do NOT reuse the learner's own wrong sentence and do not copy any book or exam. Do not mention Cambridge.",
    '- Each question needs exactly one clearly correct "answer". Put other equally correct ways to answer in "acceptedAnswers" (an array, empty if there are none): other correct words for a blank, other correct full sentences, contractions and so on.',
    '- "explanationVi": one or two short Vietnamese sentences explaining the rule that decides the answer.',
    '- "id": a short unique id for each question (for example "q1", "q2"). "errorId": copy the errorId of the mistake the question belongs to.',
    "",
    "Answer format:",
    json({
      schemaVersion: AI_SCHEMA_VERSION,
      task: "exercise_generate",
      items: [
        { id: "q1", errorId: "<errorId>", kind: "fill", question: "Technology ___ many aspects of modern life.", answer: "has changed", acceptedAnswers: ["has transformed"], explanationVi: "..." },
        { id: "q2", errorId: "<errorId>", kind: "choose", question: "Students need ___ to succeed.", options: ["advices", "advice", "an advice"], answer: "advice", acceptedAnswers: [], explanationVi: "..." },
        { id: "q3", errorId: "<errorId>", kind: "correct", question: "The information are useful for researchers.", answer: "The information is useful for researchers.", acceptedAnswers: [], explanationVi: "..." },
      ],
    }),
    "",
    `Mistakes (${items.length}):`,
    json(input),
  ];
  return lines.join("\n");
}