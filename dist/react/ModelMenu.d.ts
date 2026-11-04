import type { ChatConfigOption } from "../core/types.js";
import type { ChatLabels } from "../presentation.js";
export declare function ModelMenu({ model, effort, labels, onSelect, runAction, }: {
    model: ChatConfigOption;
    effort?: ChatConfigOption | undefined;
    labels: ChatLabels;
    onSelect: (id: string, value: string) => Promise<unknown>;
    runAction: (operation: () => Promise<unknown>) => void;
}): import("react").JSX.Element;
//# sourceMappingURL=ModelMenu.d.ts.map