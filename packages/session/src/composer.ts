export type SessionKey = string;

export type SessionErrorCode =
  | "INVALID_CONFIGURATION"
  | "PROTOCOL_VIOLATION"
  | "PROTOCOL_VERSION_MISMATCH"
  | "INITIALIZE_REJECTED"
  | "CAPABILITY_REQUIRED"
  | "AUTH_REQUIRED"
  | "SESSION_REJECTED"
  | "SESSION_LIMIT_REACHED"
  | "SESSION_NOT_FOUND"
  | "SESSION_BUSY"
  | "SESSION_CANCELLING"
  | "SESSION_WEDGED"
  | "TURN_INTERRUPTED"
  | "CONNECTION_CLOSED"
  | "RECONNECT_BLOCKED"
  | "STALE_INTERACTION"
  | "COMPOSER_LOCKED"
  | "IMAGE_BUDGET_EXCEEDED"
  | "INVALID_ATTACHMENT"
  | "CONTROLLER_DESTROYED";

export interface SessionErrorOptions {
  readonly cause?: unknown;
  readonly phase?: string;
  readonly protocol?: 1 | 2;
  readonly retryable?: boolean;
  readonly accepted?: boolean;
  readonly completionUnknown?: boolean;
}

export class SessionError extends Error {
  readonly code: SessionErrorCode;
  readonly phase?: string;
  readonly protocol?: 1 | 2;
  readonly retryable: boolean;
  readonly accepted: boolean;
  readonly completionUnknown: boolean;

  constructor(
    code: SessionErrorCode,
    message: string,
    options: SessionErrorOptions = {},
  ) {
    super(
      message,
      options.cause !== undefined ? { cause: options.cause } : undefined,
    );
    this.name = "SessionError";
    this.code = code;
    if (options.phase !== undefined) this.phase = options.phase;
    if (options.protocol !== undefined) this.protocol = options.protocol;
    this.retryable = options.retryable ?? false;
    this.accepted = options.accepted ?? false;
    this.completionUnknown = options.completionUnknown ?? false;
  }
}

export const DEFAULT_MAX_SINGLE_IMAGE_BYTES = 8_388_608;
export const DEFAULT_MAX_ATTACHMENTS_PER_DRAFT = 8;
export const DEFAULT_MAX_SENT_IMAGE_PREVIEWS = 32;

const ALLOWED_IMAGE_MIME_TYPES = new Set([
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/gif",
]);

export interface ComposerAttachmentInput {
  readonly id?: string;
  readonly name: string;
  readonly mimeType: string;
  readonly byteLength: number;
  readonly dataBase64?: string;
  readonly previewUrl?: string;
  readonly revokePreview?: () => void;
}

export interface ComposerAttachment {
  readonly id: string;
  readonly name: string;
  readonly mimeType: string;
  readonly byteLength: number;
  readonly dataBase64?: string;
  readonly previewUrl?: string;
}

export interface RecoverableSubmission {
  readonly text: string;
  readonly attachments: readonly ComposerAttachment[];
  readonly errorCode: SessionErrorCode;
  readonly errorMessage: string;
}

export interface ComposerDraftSnapshot {
  readonly sessionKey: SessionKey;
  readonly text: string;
  readonly attachments: readonly ComposerAttachment[];
  readonly draftEpoch: number;
  readonly editRevision: number;
  readonly locked: boolean;
  readonly pendingActionCount: number;
  readonly recoverableSubmission: RecoverableSubmission | null;
}

export type ComposerActionFn = (context: {
  readonly sessionKey: SessionKey;
  readonly signal: AbortSignal;
}) => Promise<string | null | undefined>;

interface InternalAttachment extends ComposerAttachment {
  readonly revokePreview: (() => void) | undefined;
}

interface TrackedSentImage {
  readonly id: string;
  readonly sessionKey: SessionKey;
  readonly itemId: string;
  readonly revokePreview: (() => void) | undefined;
}

interface InternalDraft {
  text: string;
  attachments: InternalAttachment[];
  draftEpoch: number;
  editRevision: number;
  locked: boolean;
  recoverable: {
    text: string;
    attachments: InternalAttachment[];
    errorCode: SessionErrorCode;
    errorMessage: string;
  } | null;
  inFlightActions: Map<number, Set<AbortController>>;
}

export interface ComposerManagerOptions {
  maxSingleImageBytes?: number;
  maxAttachmentsPerDraft?: number;
  maxSentImagePreviews?: number;
  isSessionAlive?: (sessionKey: SessionKey) => boolean;
  onDraftChanged?: (sessionKey: SessionKey) => void;
  onSentImageEvicted?: (
    sessionKey: SessionKey,
    itemId: string,
    attachmentId: string,
  ) => void;
  onDiagnostic?: (diag: {
    readonly code: "COMPOSER_ACTION_STALE";
    readonly sessionKey: SessionKey;
  }) => void;
}

export interface ComposerManager {
  readonly maxSingleImageBytes: number;
  readonly maxAttachmentsPerDraft: number;
  readonly maxSentImagePreviews: number;
  ensureSession(sessionKey: SessionKey): void;
  getSnapshot(sessionKey: SessionKey): ComposerDraftSnapshot;
  setText(sessionKey: SessionKey, nextText: string): void;
  canAcceptAttachment(
    sessionKey: SessionKey,
    meta: { readonly mimeType: string; readonly byteLength: number },
  ):
    | { readonly ok: true }
    | {
        readonly ok: false;
        readonly code: SessionErrorCode;
        readonly message: string;
      };
  addAttachment(
    sessionKey: SessionKey,
    input: ComposerAttachmentInput,
  ): ComposerAttachment;
  removeAttachment(sessionKey: SessionKey, attachmentId: string): boolean;
  restoreRecoverable(sessionKey: SessionKey): boolean;
  discardRecoverable(sessionKey: SessionKey): void;
  runAction(sessionKey: SessionKey, action: ComposerActionFn): Promise<boolean>;
  beginSend(sessionKey: SessionKey): {
    text: string;
    attachments: ComposerAttachment[];
    draftEpoch: number;
  };
  abortSend(
    sessionKey: SessionKey,
    failure?: {
      definitelyNotDelivered: boolean;
      moveToRecoverable?: boolean;
      errorCode: SessionErrorCode;
      errorMessage: string;
    },
  ): void;
  commitSend(
    sessionKey: SessionKey,
    sentMessageItemId: string,
  ): ComposerAttachment[];
  resetDraft(sessionKey: SessionKey): void;
  deleteSession(sessionKey: SessionKey): void;
  releaseSentImagesForItem(sessionKey: SessionKey, itemId: string): void;
  destroy(): void;
}

function toPublicAttachment(
  attachment: InternalAttachment,
): ComposerAttachment {
  return {
    id: attachment.id,
    name: attachment.name,
    mimeType: attachment.mimeType,
    byteLength: attachment.byteLength,
    ...(attachment.dataBase64 !== undefined
      ? { dataBase64: attachment.dataBase64 }
      : {}),
    ...(attachment.previewUrl !== undefined
      ? { previewUrl: attachment.previewUrl }
      : {}),
  };
}

export function createComposerManager(
  options: ComposerManagerOptions = {},
): ComposerManager {
  const maxSingleImageBytes =
    options.maxSingleImageBytes ?? DEFAULT_MAX_SINGLE_IMAGE_BYTES;
  const maxAttachmentsPerDraft =
    options.maxAttachmentsPerDraft ?? DEFAULT_MAX_ATTACHMENTS_PER_DRAFT;
  const maxSentImagePreviews = Math.max(
    1,
    options.maxSentImagePreviews ?? DEFAULT_MAX_SENT_IMAGE_PREVIEWS,
  );

  const drafts = new Map<SessionKey, InternalDraft>();
  const sentImagePreviews: TrackedSentImage[] = [];
  let nextAttachmentSeq = 1;
  let destroyed = false;

  const ensureSession = (sessionKey: SessionKey): InternalDraft => {
    let draft = drafts.get(sessionKey);
    if (!draft) {
      draft = {
        text: "",
        attachments: [],
        draftEpoch: 1,
        editRevision: 0,
        locked: false,
        recoverable: null,
        inFlightActions: new Map(),
      };
      drafts.set(sessionKey, draft);
    }
    return draft;
  };

  const abortInFlightActionsForEpoch = (
    draft: InternalDraft,
    epoch: number,
  ): void => {
    const controllers = draft.inFlightActions.get(epoch);
    if (!controllers) return;
    draft.inFlightActions.delete(epoch);
    for (const controller of controllers) {
      controller.abort();
    }
  };

  const requireUnlockedDraft = (sessionKey: SessionKey): InternalDraft => {
    if (destroyed) {
      throw new SessionError("CONTROLLER_DESTROYED", "Controller destroyed");
    }
    const draft = ensureSession(sessionKey);
    if (draft.locked) {
      throw new SessionError("COMPOSER_LOCKED", "Draft locked during send");
    }
    return draft;
  };

  const discardRecoverable = (sessionKey: SessionKey): void => {
    const draft = ensureSession(sessionKey);
    if (!draft.recoverable) return;
    for (const attachment of draft.recoverable.attachments) {
      attachment.revokePreview?.();
    }
    draft.recoverable = null;
    options.onDraftChanged?.(sessionKey);
  };

  const trackSentImagePreview = (entry: TrackedSentImage): void => {
    while (sentImagePreviews.length >= maxSentImagePreviews) {
      const evicted = sentImagePreviews.shift()!;
      evicted.revokePreview?.();
      options.onSentImageEvicted?.(
        evicted.sessionKey,
        evicted.itemId,
        evicted.id,
      );
    }
    sentImagePreviews.push(entry);
  };

  const resetDraft = (sessionKey: SessionKey): void => {
    const draft = drafts.get(sessionKey);
    if (!draft) return;
    for (const epoch of [...draft.inFlightActions.keys()]) {
      abortInFlightActionsForEpoch(draft, epoch);
    }
    for (const attachment of draft.attachments) {
      attachment.revokePreview?.();
    }
    draft.attachments = [];
    discardRecoverable(sessionKey);
    draft.text = "";
    draft.locked = false;
    draft.draftEpoch += 1;
    draft.editRevision = 0;
    options.onDraftChanged?.(sessionKey);
  };

  const releaseSentImagesWhere = (
    predicate: (image: TrackedSentImage) => boolean,
  ): void => {
    for (let i = sentImagePreviews.length - 1; i >= 0; i -= 1) {
      const image = sentImagePreviews[i]!;
      if (predicate(image)) {
        image.revokePreview?.();
        sentImagePreviews.splice(i, 1);
      }
    }
  };

  const deleteSession = (sessionKey: SessionKey): void => {
    resetDraft(sessionKey);
    drafts.delete(sessionKey);
    releaseSentImagesWhere((image) => image.sessionKey === sessionKey);
  };

  const checkAttachmentAdmission = (
    sessionKey: SessionKey,
    mimeType: string,
    effectiveBytes: number,
    lockedCode: "SESSION_BUSY" | "COMPOSER_LOCKED",
  ):
    | {
        readonly ok: true;
        readonly draft: InternalDraft;
        readonly normalizedMimeType: string;
      }
    | {
        readonly ok: false;
        readonly code: SessionErrorCode;
        readonly message: string;
      } => {
    if (destroyed) {
      return {
        ok: false,
        code: "CONTROLLER_DESTROYED",
        message: "Controller destroyed",
      };
    }
    const draft = ensureSession(sessionKey);
    if (draft.locked) {
      return {
        ok: false,
        code: lockedCode,
        message: "Draft locked during send",
      };
    }
    const normalizedMimeType = mimeType.toLowerCase();
    if (!ALLOWED_IMAGE_MIME_TYPES.has(normalizedMimeType)) {
      return {
        ok: false,
        code: "INVALID_ATTACHMENT",
        message: `Unsupported MIME: ${normalizedMimeType}`,
      };
    }
    if (
      !Number.isFinite(effectiveBytes) ||
      effectiveBytes <= 0 ||
      effectiveBytes > maxSingleImageBytes
    ) {
      return {
        ok: false,
        code: "IMAGE_BUDGET_EXCEEDED",
        message: "Single image limit exceeded",
      };
    }
    if (draft.attachments.length >= maxAttachmentsPerDraft) {
      return {
        ok: false,
        code: "INVALID_ATTACHMENT",
        message: "Attachment count limit exceeded",
      };
    }
    return { ok: true, draft, normalizedMimeType };
  };

  return {
    maxSingleImageBytes,
    maxAttachmentsPerDraft,
    maxSentImagePreviews,
    ensureSession(sessionKey) {
      ensureSession(sessionKey);
    },
    getSnapshot(sessionKey) {
      const draft = ensureSession(sessionKey);
      let pendingActionCount = 0;
      for (const controllers of draft.inFlightActions.values()) {
        pendingActionCount += controllers.size;
      }
      return {
        sessionKey,
        text: draft.text,
        attachments: draft.attachments.map(toPublicAttachment),
        draftEpoch: draft.draftEpoch,
        editRevision: draft.editRevision,
        locked: draft.locked,
        pendingActionCount,
        recoverableSubmission: draft.recoverable
          ? {
              text: draft.recoverable.text,
              attachments:
                draft.recoverable.attachments.map(toPublicAttachment),
              errorCode: draft.recoverable.errorCode,
              errorMessage: draft.recoverable.errorMessage,
            }
          : null,
      };
    },
    setText(sessionKey, nextText) {
      const draft = requireUnlockedDraft(sessionKey);
      if (draft.text === nextText) return;
      draft.text = nextText;
      draft.editRevision += 1;
      options.onDraftChanged?.(sessionKey);
    },
    canAcceptAttachment(sessionKey, meta) {
      const check = checkAttachmentAdmission(
        sessionKey,
        meta.mimeType,
        meta.byteLength,
        "SESSION_BUSY",
      );
      return check.ok ? { ok: true } : check;
    },
    addAttachment(sessionKey, input) {
      const decodedBase64Bytes = input.dataBase64
        ? Math.floor((input.dataBase64.length * 3) / 4)
        : 0;
      const effectiveBytes = Math.max(input.byteLength, decodedBase64Bytes);
      const check = checkAttachmentAdmission(
        sessionKey,
        input.mimeType,
        effectiveBytes,
        "COMPOSER_LOCKED",
      );
      if (!check.ok) {
        input.revokePreview?.();
        throw new SessionError(check.code, check.message);
      }
      const internal: InternalAttachment = {
        id: input.id ?? `att_${nextAttachmentSeq++}`,
        name: input.name,
        mimeType: check.normalizedMimeType,
        byteLength: effectiveBytes,
        ...(input.dataBase64 !== undefined
          ? { dataBase64: input.dataBase64 }
          : {}),
        ...(input.previewUrl !== undefined
          ? { previewUrl: input.previewUrl }
          : {}),
        revokePreview: input.revokePreview,
      };
      check.draft.attachments.push(internal);
      check.draft.editRevision += 1;
      options.onDraftChanged?.(sessionKey);
      return toPublicAttachment(internal);
    },
    removeAttachment(sessionKey, attachmentId) {
      const draft = requireUnlockedDraft(sessionKey);
      const index = draft.attachments.findIndex(
        (attachment) => attachment.id === attachmentId,
      );
      if (index === -1) return false;
      const [removed] = draft.attachments.splice(index, 1);
      removed?.revokePreview?.();
      draft.editRevision += 1;
      options.onDraftChanged?.(sessionKey);
      return true;
    },
    restoreRecoverable(sessionKey) {
      const draft = requireUnlockedDraft(sessionKey);
      if (!draft.recoverable) return false;
      if (!draft.text.trim()) {
        draft.text = draft.recoverable.text;
      } else if (draft.recoverable.text.trim()) {
        draft.text = `${draft.recoverable.text}\n\n${draft.text}`;
      }
      for (const attachment of draft.recoverable.attachments) {
        if (draft.attachments.length < maxAttachmentsPerDraft) {
          draft.attachments.push(attachment);
        } else {
          attachment.revokePreview?.();
        }
      }
      draft.recoverable = null;
      draft.editRevision += 1;
      options.onDraftChanged?.(sessionKey);
      return true;
    },
    discardRecoverable,
    async runAction(sessionKey, action) {
      const draft = requireUnlockedDraft(sessionKey);
      const capturedEpoch = draft.draftEpoch;
      const controller = new AbortController();
      let epochControllers = draft.inFlightActions.get(capturedEpoch);
      if (!epochControllers) {
        epochControllers = new Set();
        draft.inFlightActions.set(capturedEpoch, epochControllers);
      }
      epochControllers.add(controller);
      options.onDraftChanged?.(sessionKey);
      try {
        const result = await action({
          sessionKey,
          signal: controller.signal,
        });
        const currentDraft = drafts.get(sessionKey);
        const alive =
          !destroyed &&
          currentDraft !== undefined &&
          (options.isSessionAlive ? options.isSessionAlive(sessionKey) : true);
        if (!result) return false;
        if (
          !alive ||
          !currentDraft ||
          currentDraft.locked ||
          currentDraft.draftEpoch !== capturedEpoch
        ) {
          options.onDiagnostic?.({
            code: "COMPOSER_ACTION_STALE",
            sessionKey,
          });
          return false;
        }
        const trimmed = result.trim();
        if (!trimmed) return false;
        currentDraft.text = currentDraft.text.trim()
          ? `${currentDraft.text.replace(/\s+$/, "")}\n\n${trimmed}`
          : trimmed;
        currentDraft.editRevision += 1;
        return true;
      } finally {
        const currentDraft = drafts.get(sessionKey);
        const activeControllers =
          currentDraft?.inFlightActions.get(capturedEpoch);
        if (activeControllers) {
          activeControllers.delete(controller);
          if (activeControllers.size === 0) {
            currentDraft?.inFlightActions.delete(capturedEpoch);
          }
        }
        if (currentDraft && !destroyed) {
          options.onDraftChanged?.(sessionKey);
        }
      }
    },
    beginSend(sessionKey) {
      const draft = requireUnlockedDraft(sessionKey);
      draft.locked = true;
      abortInFlightActionsForEpoch(draft, draft.draftEpoch);
      options.onDraftChanged?.(sessionKey);
      return {
        text: draft.text,
        attachments: draft.attachments.map(toPublicAttachment),
        draftEpoch: draft.draftEpoch,
      };
    },
    abortSend(sessionKey, failure) {
      const draft = drafts.get(sessionKey);
      if (!draft) return;
      draft.locked = false;
      if (failure?.definitelyNotDelivered && failure.moveToRecoverable) {
        discardRecoverable(sessionKey);
        draft.recoverable = {
          text: draft.text,
          attachments: draft.attachments,
          errorCode: failure.errorCode,
          errorMessage: failure.errorMessage,
        };
        draft.text = "";
        draft.attachments = [];
        draft.draftEpoch += 1;
        draft.editRevision += 1;
      }
      options.onDraftChanged?.(sessionKey);
    },
    commitSend(sessionKey, sentMessageItemId) {
      const draft = drafts.get(sessionKey);
      if (!draft) return [];
      discardRecoverable(sessionKey);
      const committed = draft.attachments.map(toPublicAttachment);
      for (const attachment of draft.attachments) {
        if (attachment.previewUrl || attachment.revokePreview) {
          trackSentImagePreview({
            id: attachment.id,
            sessionKey,
            itemId: sentMessageItemId,
            revokePreview: attachment.revokePreview,
          });
        }
      }
      draft.text = "";
      draft.attachments = [];
      draft.locked = false;
      draft.draftEpoch += 1;
      draft.editRevision = 0;
      options.onDraftChanged?.(sessionKey);
      return committed;
    },
    resetDraft,
    deleteSession,
    releaseSentImagesForItem(sessionKey, itemId) {
      releaseSentImagesWhere(
        (image) => image.sessionKey === sessionKey && image.itemId === itemId,
      );
    },
    destroy() {
      if (destroyed) return;
      destroyed = true;
      for (const sessionKey of [...drafts.keys()]) {
        deleteSession(sessionKey);
      }
      for (const image of sentImagePreviews.splice(0)) {
        image.revokePreview?.();
      }
    },
  };
}

export const ComposerManager = function (
  this: unknown,
  options?: ComposerManagerOptions,
): ComposerManager {
  return createComposerManager(options);
} as unknown as {
  new (options?: ComposerManagerOptions): ComposerManager;
};
