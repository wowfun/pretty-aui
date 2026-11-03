import { useEffect, useRef, useState } from "react";
import type {
  ChatController,
  ChatSnapshot,
  ComposerAction,
} from "../core/types.js";
import type { ChatLabels } from "../presentation.js";

export function ComposerMenu({
  controller,
  snapshot,
  labels,
  disabled,
  onImages,
  runAction,
  focusComposer,
}: {
  controller: ChatController;
  snapshot: ChatSnapshot;
  labels: ChatLabels;
  disabled: boolean;
  onImages: () => void;
  runAction: (operation: () => Promise<unknown>) => void;
  focusComposer: () => void;
}) {
  const [levels, setLevels] = useState<readonly (readonly ComposerAction[])[]>(
    [],
  );
  const trigger = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const parentFocus = useRef<string[]>([]);
  const restoreFocus = useRef<string | undefined>(undefined);
  const close = () => {
    setLevels([]);
    trigger.current?.focus();
  };
  useEffect(() => {
    setLevels([]);
  }, [snapshot.sessionInstanceId]);
  useEffect(() => {
    if (!levels.length) return;
    const buttons = Array.from(
      menu.current?.querySelectorAll<HTMLButtonElement>(
        "button:not(:disabled)",
      ) ?? [],
    );
    (
      buttons.find(
        (button) => button.dataset.action === restoreFocus.current,
      ) ?? buttons[0]
    )?.focus();
    restoreFocus.current = undefined;
    const outside = (event: PointerEvent) => {
      if (
        !event.composedPath().includes(menu.current!) &&
        !event.composedPath().includes(trigger.current!)
      )
        setLevels([]);
    };
    document.addEventListener("pointerdown", outside);
    return () => document.removeEventListener("pointerdown", outside);
  }, [levels]);
  const back = () => {
    if (levels.length <= 1) {
      close();
      return;
    }
    restoreFocus.current = parentFocus.current.pop();
    setLevels(levels.slice(0, -1));
  };
  const open = () => {
    if (levels.length) {
      close();
      return;
    }
    parentFocus.current = [];
    const actions: ComposerAction[] = [
      {
        id: "images",
        label: labels.addImages,
        disabled: !snapshot.promptCapabilities.image,
        ...(!snapshot.promptCapabilities.image
          ? { description: labels.imagesUnsupported }
          : {}),
        run: () => {
          onImages();
          return undefined;
        },
      },
      ...(snapshot.commands.length
        ? [
            {
              id: "commands",
              label: labels.commands,
              children: snapshot.commands.map((command) => ({
                id: `command:${command.name}`,
                label: `/${command.name}`,
                run: () => {
                  controller.selectCommand(command.name);
                  focusComposer();
                  return undefined;
                },
              })),
            },
          ]
        : []),
      ...controller.getComposerActions(),
      ...(snapshot.contextSelection.canAdd
        ? [
            {
              id: "context",
              label: labels.addContext,
              disabled: snapshot.contextSelection.busy,
              run: async () => {
                await controller.addContext();
                return undefined;
              },
            },
          ]
        : []),
    ];
    setLevels([actions]);
  };
  return (
    <div className="paui-composer-menu">
      <button
        ref={trigger}
        type="button"
        className="paui-context-add"
        aria-label={labels.composerAdd}
        aria-haspopup="menu"
        aria-expanded={Boolean(levels.length)}
        disabled={disabled}
        onClick={open}
      >
        +
      </button>
      {levels.length > 0 && (
        <div
          ref={menu}
          role="menu"
          aria-label={labels.composerAdd}
          className="paui-composer-menu__panel"
          onKeyDown={(event) => {
            if (event.key === "Escape" || event.key === "ArrowLeft") {
              event.preventDefault();
              event.stopPropagation();
              back();
            } else if (
              ["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)
            ) {
              event.preventDefault();
              const buttons = Array.from(
                menu.current?.querySelectorAll<HTMLButtonElement>(
                  "button:not(:disabled)",
                ) ?? [],
              );
              const index = buttons.indexOf(event.target as HTMLButtonElement);
              const next =
                event.key === "Home"
                  ? 0
                  : event.key === "End"
                    ? buttons.length - 1
                    : (index +
                        (event.key === "ArrowDown" ? 1 : -1) +
                        buttons.length) %
                      buttons.length;
              buttons[next]?.focus();
            } else if (event.key === "ArrowRight") {
              const target = event.target as HTMLButtonElement;
              if (target.getAttribute("aria-haspopup") === "menu") {
                event.preventDefault();
                target.click();
              }
            } else if (event.key === "Tab") setLevels([]);
          }}
        >
          {levels.length > 1 && (
            <button type="button" role="menuitem" onClick={back}>
              ← {labels.back}
            </button>
          )}
          {levels.at(-1)!.map((action) => (
            <button
              key={action.id}
              type="button"
              role="menuitem"
              data-action={action.id}
              disabled={action.disabled}
              title={action.description}
              aria-description={action.description}
              aria-haspopup={action.children ? "menu" : undefined}
              onClick={() => {
                if (action.children) {
                  parentFocus.current.push(action.id);
                  setLevels([...levels, action.children]);
                } else {
                  close();
                  runAction(async () => {
                    const inserted = await controller.runComposerAction(action);
                    if (inserted) focusComposer();
                  });
                }
              }}
            >
              {action.label}
              {action.children ? " ›" : ""}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
