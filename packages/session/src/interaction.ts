export interface PermissionOptionItem {
  readonly id: string;
  readonly name: string;
  readonly kind: string;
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

export interface UserInputQuestionItem {
  readonly id: string;
  readonly header?: string;
  readonly question: string;
  readonly isSecret?: boolean;
  readonly isOther?: boolean;
  readonly options?: readonly {
    readonly label: string;
    readonly description?: string;
  }[];
}

export type InteractionResolution =
  | { readonly type: "permission"; readonly decision: PermissionResolution }
  | { readonly type: "elicitation"; readonly decision: ElicitationResolution }
  | {
      readonly type: "user_input";
      readonly answers: Readonly<Record<string, ElicitationFieldValue>>;
    };

export type PendingInteraction =
  | {
      readonly id: string;
      readonly sessionId: string;
      readonly turnId?: string;
      readonly type: "permission";
      readonly title: string;
      readonly description?: string;
      readonly locations?: readonly string[];
      readonly requiresExplicitSelection?: boolean;
      readonly options: readonly PermissionOptionItem[];
    }
  | {
      readonly id: string;
      readonly sessionId: string;
      readonly turnId?: string;
      readonly type: "elicitation";
      readonly elicitationId?: string;
      readonly mode: "form" | "url" | "unknown";
      readonly message: string;
      readonly url?: string;
      readonly requestedSchema?: Readonly<Record<string, unknown>>;
    }
  | {
      readonly id: string;
      readonly sessionId: string;
      readonly turnId?: string;
      readonly type: "user_input";
      readonly title: string;
      readonly questions: readonly UserInputQuestionItem[];
    };

export type ElicitationFieldType =
  "string" | "number" | "integer" | "boolean" | "string_array";

export interface NormalizedFormField {
  readonly id: string;
  readonly type: ElicitationFieldType;
  readonly title: string;
  readonly description?: string;
  readonly required: boolean;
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

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function toStringArray(value: unknown): string[] | undefined {
  return Array.isArray(value)
    ? value.filter((entry): entry is string => typeof entry === "string")
    : undefined;
}

export function extractSchemaFields(
  schema: Readonly<Record<string, unknown>> | undefined,
): NormalizedFormField[] {
  if (!schema || !isPlainRecord(schema["properties"])) return [];
  const requiredSet = new Set(toStringArray(schema["required"]) ?? []);
  const fields: NormalizedFormField[] = [];

  for (const [id, definition] of Object.entries(schema["properties"])) {
    if (fields.length >= 64) break;
    if (!isPlainRecord(definition)) continue;
    const {
      type: rawType,
      title,
      description,
      default: rawDefault,
      enum: rawEnum,
      items,
    } = definition;
    const type: ElicitationFieldType =
      rawType === "boolean" || rawType === "integer" || rawType === "number"
        ? rawType
        : rawType === "array"
          ? "string_array"
          : "string";
    const enumValues =
      type === "string_array"
        ? isPlainRecord(items)
          ? toStringArray(items["enum"])
          : undefined
        : type === "string"
          ? toStringArray(rawEnum)
          : undefined;
    const defaultValue: ElicitationFieldValue | undefined =
      typeof rawDefault === "string" ||
      typeof rawDefault === "number" ||
      typeof rawDefault === "boolean"
        ? rawDefault
        : Array.isArray(rawDefault) &&
            rawDefault.every((entry) => typeof entry === "string")
          ? [...rawDefault]
          : undefined;

    fields.push({
      id,
      type,
      title: typeof title === "string" && title ? title : id,
      required: requiredSet.has(id),
      ...(typeof description === "string" ? { description } : {}),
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
  for (const field of fields) {
    if (field.defaultValue !== undefined) {
      values.set(field.id, field.defaultValue);
    } else if (field.type === "boolean") {
      values.set(field.id, false);
    } else if (field.type === "string_array") {
      values.set(field.id, []);
    }
  }

  return {
    fields,
    getValues: () => Object.fromEntries(values),
    setValue(fieldId, rawValue) {
      values.set(fieldId, Array.isArray(rawValue) ? [...rawValue] : rawValue);
    },
    validate() {
      const missingFields: string[] = [];
      const invalidFields: string[] = [];
      const content: Record<string, ElicitationFieldValue> = {};

      for (const field of fields) {
        const value = values.get(field.id);
        const markInvalid = () => invalidFields.push(field.id);
        const markMissing = () => {
          if (field.required) missingFields.push(field.id);
        };

        if (value === undefined || value === "") {
          markMissing();
          continue;
        }
        if (field.type === "boolean") {
          if (typeof value !== "boolean") markInvalid();
          else content[field.id] = value;
        } else if (field.type === "number" || field.type === "integer") {
          const parsed = typeof value === "number" ? value : Number(value);
          if (
            !Number.isFinite(parsed) ||
            (field.type === "integer" && !Number.isInteger(parsed))
          ) {
            markInvalid();
          } else {
            content[field.id] = parsed;
          }
        } else if (field.type === "string_array") {
          if (!Array.isArray(value)) {
            markInvalid();
          } else if (field.required && value.length === 0) {
            markMissing();
          } else if (
            field.enumValues &&
            value.some((entry) => !field.enumValues!.includes(String(entry)))
          ) {
            markInvalid();
          } else {
            content[field.id] = [...value];
          }
        } else {
          const text = String(value);
          if (field.required && !text.trim()) {
            markMissing();
          } else if (field.enumValues && !field.enumValues.includes(text)) {
            markInvalid();
          } else {
            content[field.id] = text;
          }
        }
      }
      return {
        valid: missingFields.length === 0 && invalidFields.length === 0,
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
  if (interaction.type === "permission") {
    return { type: "permission", decision: { outcome: "cancelled" } };
  }
  if (interaction.type === "elicitation") {
    return { type: "elicitation", decision: { action: "cancel" } };
  }
  return { type: "user_input", answers: {} };
}

export function findMatchingApprovalOption(
  options: readonly PermissionOptionItem[],
  rememberForSession: boolean | undefined,
): PermissionOptionItem | undefined {
  if (rememberForSession) {
    return options.find((option) => option.kind === "allow_always");
  }
  return options.find(
    (option) => option.kind === "allow_once" || option.kind === "allow",
  );
}

export function validatePermissionResolution(
  interaction: Extract<PendingInteraction, { type: "permission" }>,
  decision: PermissionResolution,
): boolean {
  if (decision.outcome === "approved") {
    if (interaction.requiresExplicitSelection) return false;
    if (
      interaction.options.length > 0 &&
      !findMatchingApprovalOption(
        interaction.options,
        decision.rememberForSession,
      )
    ) {
      return false;
    }
    return true;
  }
  return (
    decision.outcome !== "selected" ||
    interaction.options.some((option) => option.id === decision.optionId)
  );
}
