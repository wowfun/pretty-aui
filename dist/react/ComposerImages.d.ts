import type { ComposerImage } from "../core/types.js";
import type { ChatLabels } from "../presentation.js";
export declare function ComposerImages({ images, sessionInstanceId, disabled, remove, labels, }: {
    images: readonly ComposerImage[];
    sessionInstanceId: string | undefined;
    disabled: boolean;
    remove: (id: string) => void;
    labels: ChatLabels;
}): import("react").JSX.Element;
//# sourceMappingURL=ComposerImages.d.ts.map