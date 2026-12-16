import { sliceSurrogatePrefix } from "./buffer.js";

export const REDACTED_SECRET_PLACEHOLDER = "[REDACTED]";

export interface PermissionOptionItem {
  readonly id: string;
  readonly name: string;
  readonly kind: string;
  readonly description?: string;
  readonly durationLabel?: string;
}

export type PermissionResolution =
  | { readonly outcome: "selected"; readonly optionId: string }
  | { readonly outcome: "approved"; readonly rememberForSession?: boolean }
  | { readonly outcome: "denied"; readonly reason?: string }
  | { readonly outcome: "cancelled" };

export type ElicitationFieldValue =
  string | number | boolean | readonly string[];

export type ElicitationResolution =
  | {
      readonly action: "accept";
      readonly content?: Readonly<Record<string, ElicitationFieldValue>>;
    }
  | { readonly action: "decline" }
  | { readonly action: "cancel" };

export type PlanReviewResolution =
  | { readonly action: "approve"; readonly feedback?: string }
  | { readonly action: "revise"; readonly feedback: string }
  | { readonly action: "cancel" };

export interface UserInputQuestionOption {
  readonly label: string;
  readonly description?: string;
}

export interface UserInputQuestionItem {
  readonly id: string;
  readonly header?: string;
  readonly question: string;
  readonly multiSelect?: boolean;
  readonly isSecret?: boolean;
  readonly isOther?: boolean;
  readonly placeholder?: string;
  readonly options?: readonly UserInputQuestionOption[];
}

export type InteractionResolution =
  | { readonly type: "permission"; readonly decision: PermissionResolution }
  | { readonly type: "elicitation"; readonly decision: ElicitationResolution }
  | {
      readonly type: "user_input";
      readonly answers: Readonly<Record<string, ElicitationFieldValue>>;
    }
  | { readonly type: "plan_review"; readonly decision: PlanReviewResolution };

export const DEFAULT_INTERACTION_SUBMIT_TIMEOUT_MS = 30_000;

export interface InteractionTimerFields {
  readonly deadlineAtMs?: number;
  readonly pausedRemainingMs?: number;
  readonly holdIndefinitely?: boolean;
  readonly timeoutPolicy?: "cancel" | "recommended";
}

export interface InteractionSubmissionFields {
  readonly registrationId?: string;
  readonly submitting?: boolean;
  readonly submitError?: string;
}

export type PendingInteraction =
  | ({
      readonly id: string;
      readonly sessionId: string;
      readonly turnId?: string;
      readonly type: "permission";
      readonly title: string;
      readonly description?: string;
      readonly commandPreview?: string;
      readonly locations?: readonly string[];
      readonly requiresExplicitSelection?: boolean;
      readonly options: readonly PermissionOptionItem[];
    } & InteractionTimerFields &
      InteractionSubmissionFields)
  | ({
      readonly id: string;
      readonly sessionId: string;
      readonly turnId?: string;
      readonly type: "elicitation";
      readonly elicitationId?: string;
      readonly mode: "form" | "url" | "unknown";
      readonly message: string;
      readonly url?: string;
      readonly requestedSchema?: Readonly<Record<string, unknown>>;
    } & InteractionTimerFields &
      InteractionSubmissionFields)
  | ({
      readonly id: string;
      readonly sessionId: string;
      readonly turnId?: string;
      readonly type: "user_input";
      readonly title: string;
      readonly questions: readonly UserInputQuestionItem[];
    } & InteractionTimerFields &
      InteractionSubmissionFields)
  | ({
      readonly id: string;
      readonly sessionId: string;
      readonly turnId?: string;
      readonly type: "plan_review";
      readonly title: string;
      readonly summary?: string;
      readonly planMarkdown: string;
      readonly entries?: readonly {
        readonly content: string;
        readonly status: string;
      }[];
    } & InteractionTimerFields &
      InteractionSubmissionFields);

export interface ParsedRecommendedLabel {
  readonly displayLabel: string;
  readonly submitValue: string;
  readonly isRecommended: boolean;
}

const RECOMMENDED_PREFIX = /^(?:\(recommended\)|（推荐）)\s*/i;
const RECOMMENDED_SUFFIX = /\s*(?:\(recommended\)|（推荐）)$/i;

export function parseRecommendedLabel(
  rawLabel: string,
): ParsedRecommendedLabel {
  const trimmed = rawLabel.trim();
  const withoutMarker = trimmed
    .replace(RECOMMENDED_PREFIX, "")
    .replace(RECOMMENDED_SUFFIX, "")
    .trim();
  const clean = withoutMarker || trimmed;
  return {
    displayLabel: clean,
    submitValue: clean,
    isRecommended: withoutMarker !== trimmed,
  };
}

export function buildRecommendedUserInputDraft(
  questions: readonly UserInputQuestionItem[],
): Record<string, ElicitationFieldValue> {
  const draft: Record<string, ElicitationFieldValue> = {};
  for (const q of questions) {
    if (q.isSecret || !q.options?.length) continue;
    const recommended = q.options
      .map((o) => parseRecommendedLabel(o.label))
      .filter((p) => p.isRecommended)
      .map((p) => p.submitValue);
    if (recommended.length)
      draft[q.id] = q.multiSelect ? recommended : recommended[0]!;
  }
  return draft;
}

export function prepareUserInputSubmission(
  questions: readonly UserInputQuestionItem[],
  rawAnswers: Readonly<Record<string, ElicitationFieldValue>>,
): Readonly<Record<string, ElicitationFieldValue>> {
  const questionsById = new Map(questions.map((q) => [q.id, q]));
  const out: Record<string, ElicitationFieldValue> = {};
  for (const [id, val] of Object.entries(rawAnswers)) {
    const q = questionsById.get(id);
    if (!q || q.isSecret || !q.options?.length) {
      out[id] = Array.isArray(val) ? [...val] : val;
      continue;
    }
    const map = new Map<string, string>();
    for (const option of q.options) {
      const p = parseRecommendedLabel(option.label);
      map.set(option.label, p.submitValue);
      map.set(p.displayLabel, p.submitValue);
    }
    out[id] =
      typeof val === "string"
        ? (map.get(val) ?? val)
        : Array.isArray(val)
          ? val.map((x) =>
              typeof x === "string" ? (map.get(x) ?? x) : String(x),
            )
          : val;
  }
  return out;
}

export interface SettledQuestionAnswerRecord {
  readonly questionId: string;
  readonly header?: string;
  readonly question: string;
  readonly redacted: boolean;
  readonly displayValue?: string;
}

export type InteractionOutcome =
  | "selected"
  | "allowed"
  | "allowed_for_session"
  | "denied"
  | "cancelled"
  | "expired"
  | "answered"
  | "skipped"
  | "approved_plan"
  | "requested_changes"
  | "submitted"
  | "declined";

export interface SettledInteractionItem {
  readonly id: string;
  readonly interactionId: string;
  readonly registrationId?: string;
  readonly turnId?: string;
  readonly interactionType: PendingInteraction["type"];
  readonly title: string;
  readonly outcome: InteractionOutcome;
  readonly selectedOption?: { readonly id: string; readonly name: string };
  readonly cancelled: boolean;
  readonly questionAnswers?: readonly SettledQuestionAnswerRecord[];
  readonly feedback?: string;
  readonly settledAt?: number;
}

export function summarizeSettledUserInput(
  questions: readonly UserInputQuestionItem[],
  answers: Readonly<Record<string, ElicitationFieldValue>>,
): readonly SettledQuestionAnswerRecord[] {
  const out: SettledQuestionAnswerRecord[] = [];
  for (const q of questions) {
    if (q.isSecret) {
      out.push({
        questionId: q.id,
        ...(q.header !== undefined
          ? { header: sliceSurrogatePrefix(q.header, 512) }
          : {}),
        question: sliceSurrogatePrefix(q.question, 4_096),
        redacted: true,
      });
      continue;
    }
    const raw = Object.hasOwn(answers, q.id) ? answers[q.id] : undefined;
    if (raw === undefined || raw === "") continue;
    const rawDisplay = Array.isArray(raw)
      ? raw.map((x) => parseRecommendedLabel(String(x)).submitValue).join(", ")
      : typeof raw === "string"
        ? parseRecommendedLabel(raw).submitValue
        : String(raw);
    const displayValue = sliceSurrogatePrefix(rawDisplay, 16_384);
    if (displayValue) {
      out.push({
        questionId: q.id,
        ...(q.header !== undefined
          ? { header: sliceSurrogatePrefix(q.header, 512) }
          : {}),
        question: sliceSurrogatePrefix(q.question, 4_096),
        redacted: false,
        displayValue,
      });
    }
  }
  return out;
}

export function getInteractionRemainingMs(
  interaction: PendingInteraction,
  nowMs = Date.now(),
): number | null {
  return interaction.holdIndefinitely
    ? null
    : interaction.pausedRemainingMs !== undefined
      ? Math.max(0, interaction.pausedRemainingMs)
      : interaction.deadlineAtMs !== undefined
        ? Math.max(0, interaction.deadlineAtMs - nowMs)
        : null;
}

export type ElicitationFieldType =
  "string" | "number" | "integer" | "boolean" | "string_array";

export interface NormalizedFormField {
  readonly id: string;
  readonly type: ElicitationFieldType;
  readonly title: string;
  readonly description?: string;
  readonly required: boolean;
  readonly isSecret?: boolean;
  readonly enumValues?: readonly string[];
  readonly defaultValue?: ElicitationFieldValue;
}

export interface ElicitationFormModel {
  readonly fields: readonly NormalizedFormField[];
  getValues(): Readonly<Record<string, ElicitationFieldValue>>;
  setValue(fieldId: string, rawValue: ElicitationFieldValue): void;
  validate(): {
    readonly valid: boolean;
    readonly missingFields: readonly string[];
    readonly invalidFields: readonly string[];
    readonly content: Readonly<Record<string, ElicitationFieldValue>>;
  };
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const asStringArray = (v: unknown): string[] | undefined =>
  Array.isArray(v)
    ? v.filter((x): x is string => typeof x === "string")
    : undefined;

export function extractSchemaFields(
  schema: Readonly<Record<string, unknown>> | undefined,
): NormalizedFormField[] {
  if (!schema || !isRecord(schema["properties"])) return [];
  const requiredFields = new Set(asStringArray(schema["required"]) ?? []);
  const fields: NormalizedFormField[] = [];
  for (const [id, d] of Object.entries(schema["properties"])) {
    if (fields.length >= 64) break;
    if (!isRecord(d)) continue;
    const rawType = d["type"];
    const type: ElicitationFieldType =
      rawType === "boolean" || rawType === "integer" || rawType === "number"
        ? rawType
        : rawType === "array"
          ? "string_array"
          : "string";
    const rawDefault = d["default"];
    const enumValues =
      type === "string_array"
        ? isRecord(d["items"])
          ? asStringArray(d["items"]["enum"])
          : undefined
        : type === "string"
          ? asStringArray(d["enum"])
          : undefined;
    const defaultValue: ElicitationFieldValue | undefined =
      typeof rawDefault === "string" ||
      typeof rawDefault === "number" ||
      typeof rawDefault === "boolean"
        ? rawDefault
        : Array.isArray(rawDefault) &&
            rawDefault.every((x) => typeof x === "string")
          ? [...rawDefault]
          : undefined;
    fields.push({
      id,
      type,
      title: typeof d["title"] === "string" && d["title"] ? d["title"] : id,
      required: requiredFields.has(id),
      ...(d["writeOnly"] === true ||
      d["format"] === "password" ||
      d["isSecret"] === true
        ? { isSecret: true }
        : {}),
      ...(typeof d["description"] === "string"
        ? { description: d["description"] }
        : {}),
      ...(enumValues ? { enumValues } : {}),
      ...(defaultValue !== undefined ? { defaultValue } : {}),
    });
  }
  return fields;
}

export function createElicitationFormModel(
  schema: Readonly<Record<string, unknown>> | undefined,
): ElicitationFormModel {
  const fields = extractSchemaFields(schema);
  const values = new Map<string, ElicitationFieldValue>();
  for (const f of fields) {
    if (f.defaultValue !== undefined) values.set(f.id, f.defaultValue);
    else if (f.type === "boolean") values.set(f.id, false);
    else if (f.type === "string_array") values.set(f.id, []);
  }

  return {
    fields,
    getValues: () => Object.fromEntries(values),
    setValue(id, v) {
      values.set(id, Array.isArray(v) ? [...v] : v);
    },
    validate() {
      const missingFields: string[] = [];
      const invalidFields: string[] = [];
      const content: Record<string, ElicitationFieldValue> = {};
      for (const f of fields) {
        const v = values.get(f.id);
        if (v === undefined || v === "") {
          if (f.required) missingFields.push(f.id);
          continue;
        }
        if (f.type === "boolean") {
          if (typeof v !== "boolean") invalidFields.push(f.id);
          else content[f.id] = v;
        } else if (f.type === "number" || f.type === "integer") {
          const n = typeof v === "number" ? v : Number(v);
          if (
            !Number.isFinite(n) ||
            (f.type === "integer" && !Number.isInteger(n))
          )
            invalidFields.push(f.id);
          else content[f.id] = n;
        } else if (f.type === "string_array") {
          if (!Array.isArray(v)) invalidFields.push(f.id);
          else if (f.required && !v.length) missingFields.push(f.id);
          else if (
            f.enumValues &&
            v.some((x) => !f.enumValues!.includes(String(x)))
          )
            invalidFields.push(f.id);
          else content[f.id] = [...v];
        } else {
          const s = String(v);
          if (f.required && !s.trim()) missingFields.push(f.id);
          else if (f.enumValues && !f.enumValues.includes(s))
            invalidFields.push(f.id);
          else content[f.id] = s;
        }
      }
      return {
        valid: !missingFields.length && !invalidFields.length,
        missingFields,
        invalidFields,
        content,
      };
    },
  };
}

export function createNeutralInteractionResolution(
  interaction: PendingInteraction,
): InteractionResolution {
  return interaction.type === "permission"
    ? { type: "permission", decision: { outcome: "cancelled" } }
    : interaction.type === "elicitation"
      ? { type: "elicitation", decision: { action: "cancel" } }
      : interaction.type === "plan_review"
        ? { type: "plan_review", decision: { action: "cancel" } }
        : { type: "user_input", answers: {} };
}

export function createRecommendedTimeoutResolution(
  interaction: PendingInteraction,
): InteractionResolution | null {
  if (
    interaction.type !== "user_input" ||
    interaction.timeoutPolicy !== "recommended"
  ) {
    return null;
  }
  const answers = buildRecommendedUserInputDraft(interaction.questions);
  return Object.keys(answers).length > 0
    ? { type: "user_input", answers }
    : null;
}

export function createTimeoutInteractionResolution(
  interaction: PendingInteraction,
): InteractionResolution {
  return (
    createRecommendedTimeoutResolution(interaction) ??
    createNeutralInteractionResolution(interaction)
  );
}

export function findMatchingApprovalOption(
  options: readonly PermissionOptionItem[],
  rememberForSession: boolean | undefined,
): PermissionOptionItem | undefined {
  return rememberForSession
    ? options.find((o) => o.kind === "allow_always")
    : options.find((o) => o.kind === "allow_once" || o.kind === "allow");
}

export function validatePermissionResolution(
  interaction: Extract<PendingInteraction, { type: "permission" }>,
  decision: PermissionResolution,
): boolean {
  if (decision.outcome === "approved") {
    return (
      !interaction.requiresExplicitSelection &&
      (!interaction.options.length ||
        Boolean(
          findMatchingApprovalOption(
            interaction.options,
            decision.rememberForSession,
          ),
        ))
    );
  }
  return (
    decision.outcome !== "selected" ||
    interaction.options.some((o) => o.id === decision.optionId)
  );
}
