import {
  DEFAULT_MAX_TOOL_LIFETIME_CHARS,
  DEFAULT_MAX_TOOL_OUTPUT_CHARS,
  createTailBuffer,
  sliceSurrogatePrefix,
  type TailBuffer,
} from "./buffer.js";

export type ToolStatus = "pending" | "in_progress" | "completed" | "failed";

export type ToolPresentation =
  | {
      readonly kind: "diff";
      readonly path: string;
      readonly oldText?: string;
      readonly newText: string;
    }
  | {
      readonly kind: "terminal";
      readonly command?: string;
      readonly exitCode?: number | null;
    }
  | {
      readonly kind: "read";
      readonly path: string;
      readonly startLine?: number;
      readonly endLine?: number;
    }
  | { readonly kind: "generic" };

export type SupplementaryBlock =
  | { readonly kind: "text"; readonly text: string }
  | { readonly kind: "link"; readonly title: string; readonly uri: string }
  | {
      readonly kind: "location";
      readonly path: string;
      readonly line?: number;
    };

export interface SessionToolUpdateInput {
  readonly toolCallId: string;
  readonly turnId?: string;
  readonly title?: string;
  readonly toolKind?: string;
  readonly status?: ToolStatus;
  readonly locations?: readonly string[];
  readonly inputText?: string;
  readonly outputMode?: "append" | "replace";
  readonly outputText?: string;
  readonly presentation?: ToolPresentation;
  readonly supplementary?: readonly SupplementaryBlock[];
}

export interface SessionToolItem {
  readonly kind: "tool";
  readonly id: string;
  readonly toolCallId: string;
  readonly turnId?: string;
  readonly title: string;
  readonly toolKind?: string;
  readonly status: ToolStatus;
  readonly locations: readonly string[];
  readonly inputText?: string;
  readonly outputMode: "append" | "replace";
  readonly outputText: string;
  readonly copyText: string;
  readonly outputTruncated: boolean;
  readonly outputLifetimeCapped: boolean;
  readonly presentation: ToolPresentation;
  readonly supplementary: readonly SupplementaryBlock[];
}

export interface MutableToolRecord {
  readonly id: string;
  readonly toolCallId: string;
  readonly turnId: string | undefined;
  readonly title: string;
  readonly toolKind: string | undefined;
  readonly status: ToolStatus;
  readonly locations: readonly string[];
  readonly outputBuffer: TailBuffer;
  applyUpdate(patch: SessionToolUpdateInput): void;
  snapshot(): SessionToolItem;
}

function clampToolPresentation(
  presentation: ToolPresentation,
): ToolPresentation {
  if (presentation.kind !== "diff") return presentation;
  return {
    kind: "diff",
    path: presentation.path,
    ...(presentation.oldText !== undefined
      ? { oldText: sliceSurrogatePrefix(presentation.oldText, 262_144) }
      : {}),
    newText: sliceSurrogatePrefix(presentation.newText, 262_144),
  };
}

export function createMutableToolRecord(
  id: string,
  input: SessionToolUpdateInput,
  windowChars = DEFAULT_MAX_TOOL_OUTPUT_CHARS,
  lifetimeChars = DEFAULT_MAX_TOOL_LIFETIME_CHARS,
): MutableToolRecord {
  let turnId = input.turnId;
  let title = input.title ?? input.toolCallId;
  let toolKind = input.toolKind;
  let status: ToolStatus = input.status ?? "in_progress";
  let locations = input.locations ? [...input.locations.slice(0, 32)] : [];
  let inputText =
    input.inputText !== undefined
      ? sliceSurrogatePrefix(input.inputText, 32_768)
      : undefined;
  let outputMode: "append" | "replace" = input.outputMode ?? "append";
  const outputBuffer = createTailBuffer({
    maxRetainedChars: windowChars,
    maxLifetimeChars: lifetimeChars,
  });
  let presentation = clampToolPresentation(
    input.presentation ?? { kind: "generic" },
  );
  const supplementary: SupplementaryBlock[] = input.supplementary
    ? [...input.supplementary.slice(0, 32)]
    : [];

  if (input.outputText) {
    if (outputMode === "replace") outputBuffer.replace(input.outputText);
    else outputBuffer.append(input.outputText);
  }

  return {
    id,
    toolCallId: input.toolCallId,
    get turnId() {
      return turnId;
    },
    get title() {
      return title;
    },
    get toolKind() {
      return toolKind;
    },
    get status() {
      return status;
    },
    get locations() {
      return locations;
    },
    outputBuffer,
    applyUpdate(patch) {
      if (patch.turnId !== undefined) turnId = patch.turnId;
      if (patch.title && patch.title !== title) {
        title = patch.title;
      }
      if (patch.toolKind !== undefined) toolKind = patch.toolKind;
      if (patch.status !== undefined) status = patch.status;
      if (patch.locations !== undefined) {
        locations = [...patch.locations.slice(0, 32)];
      }
      if (patch.inputText !== undefined) {
        inputText = sliceSurrogatePrefix(patch.inputText, 32_768);
      }
      if (patch.outputMode !== undefined) outputMode = patch.outputMode;
      if (patch.outputText) {
        if ((patch.outputMode ?? outputMode) === "replace") {
          outputBuffer.replace(patch.outputText);
        } else {
          outputBuffer.append(patch.outputText);
        }
      }
      if (patch.presentation !== undefined) {
        presentation = clampToolPresentation(patch.presentation);
      }
      if (patch.supplementary && patch.supplementary.length > 0) {
        for (const block of patch.supplementary) {
          if (supplementary.length >= 32) break;
          supplementary.push(block);
        }
      }
    },
    snapshot(): SessionToolItem {
      const outputText = outputBuffer.toString();
      return {
        kind: "tool",
        id,
        toolCallId: input.toolCallId,
        ...(turnId !== undefined ? { turnId } : {}),
        title,
        ...(toolKind !== undefined ? { toolKind } : {}),
        status,
        locations: [...locations],
        ...(inputText !== undefined ? { inputText } : {}),
        outputMode,
        outputText,
        copyText:
          outputText.length > 0
            ? outputText
            : presentation.kind === "diff"
              ? presentation.newText || presentation.oldText || ""
              : "",
        outputTruncated: outputBuffer.truncated,
        outputLifetimeCapped: outputBuffer.lifetimeCapped,
        presentation,
        supplementary: [...supplementary],
      };
    },
  };
}

export const MutableToolRecord = function (
  this: unknown,
  id: string,
  input: SessionToolUpdateInput,
  windowChars?: number,
  lifetimeChars?: number,
): MutableToolRecord {
  return createMutableToolRecord(id, input, windowChars, lifetimeChars);
} as unknown as {
  new (
    id: string,
    input: SessionToolUpdateInput,
    windowChars?: number,
    lifetimeChars?: number,
  ): MutableToolRecord;
};
