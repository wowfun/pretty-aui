import {
  type KeyboardEvent,
  type ReactNode,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import type { ComposerAction } from "../core/types.js";

export function ComposerMenu({
  label,
  variant,
  actions,
  disabled,
  onChoose,
  onOpen,
}: {
  label: string;
  variant: "add" | "shortcut";
  actions: readonly ComposerAction[] | (() => readonly ComposerAction[]);
  disabled: boolean;
  onOpen: () => void;
  onChoose: (action: ComposerAction) => void;
}) {
  const [open, setOpen] = useState(false);
  const menuId = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  useLayoutEffect(
    () => (open ? fitComposerPanel(menu.current) : undefined),
    [open],
  );
  const close = () => {
    setOpen(false);
    trigger.current?.focus();
  };
  useEffect(() => {
    if (!open) return;
    menu.current
      ?.querySelector<HTMLButtonElement>("button:not(:disabled)")
      ?.focus();
    const outside = (event: Event) => {
      if (
        !event.composedPath().includes(menu.current!) &&
        !event.composedPath().includes(trigger.current!)
      )
        setOpen(false);
    };
    document.addEventListener("pointerdown", outside);
    document.addEventListener("focusin", outside);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("focusin", outside);
    };
  }, [open]);
  function rows(items: readonly ComposerAction[], parentId: string): ReactNode {
    return items.map((action, index) => {
      const id = `${parentId}-${index}`;
      if (action.children) {
        return action.children.length ? (
          <div key={action.id} role="group" aria-label={action.label}>
            <small>{action.label}</small>
            {rows(action.children, id)}
          </div>
        ) : null;
      }
      return (
        <button
          key={action.id}
          type="button"
          role="menuitem"
          data-action={action.id}
          disabled={action.disabled}
          aria-label={action.label}
          aria-describedby={action.description ? id : undefined}
          title={action.description}
          onClick={() => {
            close();
            onChoose(action);
          }}
        >
          <span>{action.label}</span>
          {action.description && <small id={id}>{action.description}</small>}
        </button>
      );
    });
  }
  return (
    <div className="paui-composer-menu">
      <button
        ref={trigger}
        type="button"
        className={variant === "add" ? "paui-context-add" : "paui-shortcut"}
        aria-label={label}
        aria-haspopup="menu"
        aria-expanded={open}
        disabled={disabled}
        onClick={() => {
          if (!open) onOpen();
          setOpen(!open);
        }}
      >
        {variant === "add" ? "+" : label}
      </button>
      {open && (
        <div
          ref={menu}
          role="menu"
          aria-label={label}
          className="paui-composer-menu__panel"
          onKeyDown={(event) => {
            if (event.key === "Escape" || event.key === "ArrowLeft") {
              event.preventDefault();
              event.stopPropagation();
              close();
            } else if (event.key === "Tab") setOpen(false);
            else moveMenuFocus(event);
          }}
        >
          {rows(typeof actions === "function" ? actions() : actions, menuId)}
        </div>
      )}
    </div>
  );
}

export function moveMenuFocus(event: KeyboardEvent<HTMLElement>) {
  if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
  const items = Array.from(
    event.currentTarget.querySelectorAll<HTMLButtonElement>(
      'button[role="menuitem"]:not(:disabled)',
    ),
  );
  if (!items.length) return;
  event.preventDefault();
  const index = items.indexOf(event.target as HTMLButtonElement);
  const next =
    event.key === "Home"
      ? 0
      : event.key === "End"
        ? items.length - 1
        : (index + (event.key === "ArrowDown" ? 1 : -1) + items.length) %
          items.length;
  items[next]?.focus();
}

export function fitComposerPanel(panel: HTMLElement | null) {
  const unit = panel
    ?.closest(".paui-composer-wrap")
    ?.querySelector(".paui-composer-unit");
  const root = panel?.closest(".pretty-aui");
  if (!panel || !unit || !root) return;
  const fit = () => {
    const available =
      unit.getBoundingClientRect().top - root.getBoundingClientRect().top - 8;
    panel.style.maxHeight =
      Math.max(48, Math.min(320, Math.floor(available))) + "px";
  };
  fit();
  const observer = globalThis.ResizeObserver
    ? new ResizeObserver(fit)
    : undefined;
  observer?.observe(root);
  observer?.observe(unit);
  return () => observer?.disconnect();
}
