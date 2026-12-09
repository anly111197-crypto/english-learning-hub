// Database side of "Thêm vào phần này" (step P1b): puts the open part into the `exams` of a word, an error or a sentence.
import { get, put } from "./repo.js";
import { getExam, withExam } from "./exam.js";

const STORES = ["vocab", "errors", "notes"];

// Returns the record (changed, or as it was when it already belonged to the part).
export async function addToThisPart(store, id, exam = getExam()) {
  if (!STORES.includes(store)) throw new Error("Không thêm được mục này vào phần.");
  const record = await get(store, id);
  if (!record) throw new Error("Mục này không còn trong kho.");
  const labels = withExam(record, exam);
  return labels.added ? put(store, { ...record, exams: labels.exams }) : record;
}
