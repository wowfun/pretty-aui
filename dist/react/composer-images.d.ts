import type { ComposerImage } from "../core/types.js";
import type { ChatLabels } from "../presentation.js";
export declare class ImageInputError extends Error {
    readonly issue: Parameters<ChatLabels["imageError"]>[0];
    constructor(issue: Parameters<ChatLabels["imageError"]>[0]);
}
export declare function createImagePreview(image: ComposerImage): Promise<string>;
/** File IO and browser decoding are serialized across composer instances. */
export declare function readComposerImages(files: readonly File[], existing: readonly ComposerImage[]): Promise<ComposerImage[]>;
export declare function imageMime(bytes: Uint8Array): string | undefined;
export declare function checkDimensions(width: number, height: number): void;
//# sourceMappingURL=composer-images.d.ts.map