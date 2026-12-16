import {
  createComposerManager,
  type ComposerManager,
  type ComposerActionFn,
  type SessionKey,
} from "./composer.js";
import {
  createStoreInternal,
  type ConversationStoreOptions,
  type ConversationStore,
  type SessionStore,
} from "./transcript-state.js";
export type * from "./transcript-state.js";
export {
  DEFAULT_MAX_SESSIONS,
  DEFAULT_MAX_ITEMS_PER_SESSION,
  DEFAULT_MAX_CHARS_PER_SESSION,
  DEFAULT_MAX_COLLECTION_ITEMS,
  DEFAULT_MAX_PENDING_INTERACTIONS,
  DEFAULT_MAX_NOTICES_PER_SESSION,
  defaultFrameScheduler,
} from "./transcript-state.js";

export function createSessionStore(
  options: ConversationStoreOptions = {},
): SessionStore {
  return createStoreInternal<null>(options).store;
}

export function createConversationStore(
  options: ConversationStoreOptions = {},
): ConversationStore {
  const { store, composerHook, requireSession } =
    createStoreInternal<ComposerManager>(options, (hooks) =>
      createComposerManager({
        ...hooks,
        ...(options.maxDraftChars !== undefined
          ? { maxDraftChars: options.maxDraftChars }
          : {}),
        ...(options.maxSingleImageBytes !== undefined
          ? { maxSingleImageBytes: options.maxSingleImageBytes }
          : {}),
        ...(options.maxSingleFileBytes !== undefined
          ? { maxSingleFileBytes: options.maxSingleFileBytes }
          : {}),
        ...(options.allowFiles !== undefined
          ? { allowFiles: options.allowFiles }
          : {}),
        ...(options.maxAttachmentsPerDraft !== undefined
          ? { maxAttachmentsPerDraft: options.maxAttachmentsPerDraft }
          : {}),
        ...(options.maxSentImagePreviews !== undefined
          ? { maxSentImagePreviews: options.maxSentImagePreviews }
          : {}),
        ...(options.maxTransportFrameChars !== undefined
          ? { maxTransportFrameChars: options.maxTransportFrameChars }
          : {}),
      }),
    );

  return Object.assign(store, {
    composer: composerHook,
    runComposerAction(sessionKey: SessionKey, action: ComposerActionFn) {
      requireSession(sessionKey);
      return composerHook.runAction(sessionKey, action);
    },
  });
}
