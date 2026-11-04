import { type KeyboardEvent } from "react";
import type { ComposerAction } from "../core/types.js";
export declare function ComposerMenu({ label, variant, actions, disabled, onChoose, onOpen, }: {
    label: string;
    variant: "add" | "shortcut";
    actions: readonly ComposerAction[] | (() => readonly ComposerAction[]);
    disabled: boolean;
    onOpen: () => void;
    onChoose: (action: ComposerAction) => void;
}): import("react").JSX.Element;
export declare function moveMenuFocus(event: KeyboardEvent<HTMLElement>): void;
export declare function fitComposerPanel(panel: HTMLElement | null): (() => void | undefined) | undefined;
//# sourceMappingURL=ComposerMenu.d.ts.map