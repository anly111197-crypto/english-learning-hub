// Database side of PTE Practice (step P2). Views call this, not repo.js directly.
// Stores: pte_logs, pte_mocks (data stores, in backup and Drive) and the `settings` record "schedule-pte" (target, exam date, days, minutes).
import { list, get, put, softDelete } from "./repo.js";
import { validateLog, validateMock } from "./pte-stats.js";
import { PTE_SCHEDULE_KEY, validatePteSettings } from "./pte-schedule.js";
import { isoDate } from "./leitner.js";

export async function loadPteData() {
  const [logs, mocks] = await Promise.all([list("pte_logs"), list("pte_mocks")]);
  return { logs, mocks };
}

// The stored PTE schedule settings, or null when the learner has not set them up.
export async function loadPteScheduleRecord() {
  return (await get("settings", PTE_SCHEDULE_KEY)) ?? null;
}

// Validates, then saves. Returns { ok, errors, settings }; nothing is written when it is not ok.
export async function savePteSchedule(input, today = isoDate()) {
  const result = validatePteSettings(input, today);
  if (!result.ok) return result;
  const existing = await get("settings", PTE_SCHEDULE_KEY, { includeDeleted: true });
  await put("settings", { ...(existing ?? {}), key: PTE_SCHEDULE_KEY, ...result.settings, deleted: false });
  return result;
}

// id: when given, that log is edited (what the form did not send is kept, e.g. a submission it points to).
export async function saveLog(input, { id = null, today = isoDate() } = {}) {
  const result = validateLog(input, today);
  if (!result.ok) return result;
  const existing = id ? await get("pte_logs", id) : null;
  if (id && !existing) throw new Error("Buổi luyện này không còn trong kho.");
  const saved = await put("pte_logs", { ...(existing ?? {}), ...result.log });
  return { ...result, saved };
}

export async function saveMock(input, { id = null, today = isoDate() } = {}) {
  const result = validateMock(input, today);
  if (!result.ok) return result;
  const existing = id ? await get("pte_mocks", id) : null;
  if (id && !existing) throw new Error("Lần thi thử này không còn trong kho.");
  const saved = await put("pte_mocks", { ...(existing ?? {}), ...result.mock });
  return { ...result, saved };
}

export const deleteLog = (id) => softDelete("pte_logs", id);
export const deleteMock = (id) => softDelete("pte_mocks", id);
