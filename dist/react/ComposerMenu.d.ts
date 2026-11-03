import type { ChatController, ChatSnapshot } from "../core/types.js";
import type { ChatLabels } from "../presentation.js";
export declare function ComposerMenu({ controller, snapshot, labels, disabled, onImages, runAction, focusComposer, }: {
    controller: ChatController;
    snapshot: ChatSnapshot;
    labels: ChatLabels;
    disabled: boolean;
    onImages: () => void;
    runAction: (operation: () => Promise<unknown>) => void;
    focusComposer: () => void;
}): import("react").JSX.Element;
//# sourceMappingURL=ComposerMenu.d.ts.map