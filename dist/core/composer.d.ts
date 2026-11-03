import type { ComposerDraft, ComposerImage, ComposerSubmission, ChatCommand } from "./types.js";
export declare const MAX_DRAFT_IMAGE_BYTES: number;
export declare const MAX_PENDING_IMAGE_BYTES: number;
export declare const MAX_HISTORY_IMAGE_BYTES: number;
export declare const EMPTY_DRAFT: ComposerDraft;
export declare function appendText(current: string, addition: string): string;
export declare function commandText(text: string, name: string, commands: readonly ChatCommand[]): string;
export declare function imageBytes(images: readonly ComposerImage[]): number;
export declare function validateDraft(text: string, images: readonly ComposerImage[]): void;
/** One controller owns this in-memory store; keys are record incarnations. */
export declare class ComposerStore {
    #private;
    get(key: string): ComposerDraft;
    set(key: string, text: string, images?: readonly ComposerImage[]): void;
    lock(key: string): ComposerSubmission;
    unlock(key: string): void;
    dispatched(key: string): void;
    failed(key: string, submission: ComposerSubmission): void;
    recover(key: string, id: string): void;
    settled(key: string): void;
    delete(key: string): void;
    clear(): void;
}
//# sourceMappingURL=composer.d.ts.map