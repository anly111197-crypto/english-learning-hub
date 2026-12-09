// Database side of "Câu hay" (sentence bank). Sentences are `notes` records with kind: "sentence".
import { list, get, put, softDelete } from "./repo.js";
import { cleanSource, saveWord, CaptureError } from "./capture.js";
import { findDuplicate, cleanSentenceFields, liveSentences, topicSuggestions, reviewFields, isSentenceNote, sentenceFieldsToSave } from "./sentences.js";
import { isoDate } from "./leitner.js";
import { getExam, withExam } from "./exam.js";

export async function loadSentenceData() {
  const [notes, vocab] = await Promise.all([list("notes"), list("vocab")]);
  return { sentences: liveSentences(notes), topics: topicSuggestions(vocab, notes, { fallback: false }) };
}

export async function loadTopicSuggestions() {
  const [notes, vocab] = await Promise.all([list("notes"), list("vocab")]);
  return topicSuggestions(vocab, notes);
}

// Returns { status: "created" | "duplicate", note, examAdded? }. A duplicate is not saved again (the existing note is
// returned); when it was saved in the other part only, this part is added to its exams (one sentence, both parts).
export async function saveSentence({ text, usage = "general", func = "", topic = "", myNote = "", source = null, exam = getExam() } = {}) {
  let fields;
  try {
    fields = cleanSentenceFields({ text, usage, func, topic, myNote });
  } catch (e) {
    throw new CaptureError(e.message);
  }
  const dup = findDuplicate(await list("notes"), fields.text);
  if (dup) {
    const labels = withExam(dup, exam);
    if (!labels.added) return { status: "duplicate", note: dup, examAdded: false };
    return { status: "duplicate", note: await put("notes", { ...dup, exams: labels.exams }), examAdded: true };
  }
  const note = await put("notes", {
    kind: "sentence", ...fields, source: cleanSource(source), favorite: false, enriched: false,
    origin: "manual", links: [], exams: [exam],
  });
  return { status: "created", note };
}

async function getSentence(id) {
  const note = await get("notes", id);
  if (!isSentenceNote(note)) throw new Error("Câu này không còn trong kho.");
  return note;
}

// fields: { text, usage, func, topic, myNote }. Returns { status: "saved" | "duplicate", note, duplicate? }.
export async function updateSentence(id, fields) {
  const cur = await getSentence(id);
  const clean = cleanSentenceFields(fields);
  const dup = findDuplicate(await list("notes"), clean.text, id);
  if (dup) return { status: "duplicate", note: cur, duplicate: dup };
  return { status: "saved", note: await put("notes", { ...cur, ...clean }) };
}

export async function setFavorite(id, favorite) {
  const cur = await getSentence(id);
  return put("notes", { ...cur, favorite: Boolean(favorite) });
}

export const deleteSentence = (id) => softDelete("notes", id);

// Puts phrase #index of an enriched sentence into the Vocabulary Bank, with the sentence as its context.
// Returns { word, status }.
export async function addPhraseToVocab(id, index) {
  const cur = await getSentence(id);
  const p = cur.phrases?.[index];
  if (!p?.phrase) throw new Error("Không tìm thấy cụm từ này.");
  let res = await saveWord({ text: p.phrase, sentence: cur.text, source: cur.source });
  if (res.status === "needs-choice") res = await saveWord({ text: p.phrase, sentence: cur.text, source: cur.source, targetId: res.matches[0].id });
  const phrases = cur.phrases.map((x, i) => (i === index ? { ...x, added: true, vocabId: res.vocab.id } : x));
  await put("notes", { ...cur, phrases });
  return { word: res.vocab.word, status: res.status };
}

// "Hoàn thiện với Claude": one reviewed row = { id, values }. Returns { status: "enriched" | "gone" }.
export async function saveSentenceRow(row) {
  const cur = await get("notes", row.id);
  if (!isSentenceNote(cur)) return { status: "gone" };
  await put("notes", { ...cur, ...sentenceFieldsToSave(cur, row.values), enriched: true });
  return { status: "enriched" };
}

// Warm-up step 3: the learner graded themselves.
export async function reviewSentence(id, usable, today = isoDate()) {
  const cur = await getSentence(id);
  const fields = reviewFields(cur, usable, today);
  await put("notes", { ...cur, ...fields });
  return fields;
}
