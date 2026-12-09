// The only door to Claude for the views (spec 7.3, 8). A view calls startTask() and gets a session back; it never
// builds prompts or checks JSON itself. Today there is one mode, "manual" (copy / paste). Step 9 adds "api" here:
// that session will resolve its own result, and the views will not need to change.
import { buildPrompt, buildAnalysisPrompt, buildExercisePrompt, buildPtePrompt } from "./prompts.js";
import { parseEnrichResult, parseAnalysisResult, parseExerciseResult, parsePteResult, ANALYSIS_TASKS } from "./schema.js";

// Step 9 will read the saved "aiMode" setting (manual | api) here. Until then everything is copy/paste.
export const getAiMode = () => "manual";

// task: "vocab_enrich" | "error_enrich". input: { items, signatures? } (see js/services/enrich.js).
// Returns { mode, prompt, accept(pastedText) }. accept() returns { items, missingIds } or throws AiFormatError;
// nothing is saved by this layer.
// Writing & Speaking (step 8b): task is "writing_task1" | "writing_task2" | "speaking"; input = { questionText, text,
// wordCount, taskType, part, signatures }. accept() returns the cleaned analysis result or throws AiFormatError.
// Exercises (step 8c): task "exercise_generate"; input = { errors: [{ errorId, label, original, corrected, type, signature, ruleVi, correctExample }] }.
// accept() returns { items, notes } or throws AiFormatError; nothing is saved by this layer.
// PTE written answers and transcripts (step P3): task "pte_writing" | "pte_speaking"; input = { taskCode, questionText, text, wordCount,
// apeuniPct?, signatures }. accept() returns the cleaned result (no score) or throws AiFormatError.
export function startTask(task, input) {
  if (task === "pte_writing" || task === "pte_speaking") {
    return { mode: getAiMode(), prompt: buildPtePrompt(input), accept: (pasted) => parsePteResult(task, pasted, input.taskCode) };
  }
  if (task === "exercise_generate") {
    const errors = input.errors ?? [];
    return {
      mode: getAiMode(), prompt: buildExercisePrompt(errors),
      accept: (pasted) => parseExerciseResult(pasted, errors.map((e) => ({ errorId: e.errorId, label: e.label ?? e.original }))),
    };
  }
  if (ANALYSIS_TASKS.includes(task)) {
    return { mode: getAiMode(), prompt: buildAnalysisPrompt(task, input), accept: (pasted) => parseAnalysisResult(task, pasted) };
  }
  const prompt = buildPrompt(task, input);
  const sentIds = input.items.map((i) => i.id);
  return {
    mode: getAiMode(),
    prompt,
    accept: (pasted) => parseEnrichResult(task, pasted, sentIds),
  };
}
