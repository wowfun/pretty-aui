import { jsx as _jsx, jsxs as _jsxs } from "react/jsx-runtime";
import { useEffect, useId, useLayoutEffect, useRef, useState, } from "react";
export function ComposerMenu({ label, variant, actions, disabled, onChoose, onOpen, }) {
    const [open, setOpen] = useState(false);
    const menuId = useId();
    const trigger = useRef(null);
    const menu = useRef(null);
    useLayoutEffect(() => (open ? fitComposerPanel(menu.current) : undefined), [open]);
    const close = () => {
        setOpen(false);
        trigger.current?.focus();
    };
    useEffect(() => {
        if (!open)
            return;
        menu.current
            ?.querySelector("button:not(:disabled)")
            ?.focus();
        const outside = (event) => {
            if (!event.composedPath().includes(menu.current) &&
                !event.composedPath().includes(trigger.current))
                setOpen(false);
        };
        document.addEventListener("pointerdown", outside);
        document.addEventListener("focusin", outside);
        return () => {
            document.removeEventListener("pointerdown", outside);
            document.removeEventListener("focusin", outside);
        };
    }, [open]);
    function rows(items, parentId) {
        return items.map((action, index) => {
            const id = `${parentId}-${index}`;
            if (action.children) {
                return action.children.length ? (_jsxs("div", { role: "group", "aria-label": action.label, children: [_jsx("small", { children: action.label }), rows(action.children, id)] }, action.id)) : null;
            }
            return (_jsxs("button", { type: "button", role: "menuitem", "data-action": action.id, disabled: action.disabled, "aria-label": action.label, "aria-describedby": action.description ? id : undefined, title: action.description, onClick: () => {
                    close();
                    onChoose(action);
                }, children: [_jsx("span", { children: action.label }), action.description && _jsx("small", { id: id, children: action.description })] }, action.id));
        });
    }
    return (_jsxs("div", { className: "paui-composer-menu", children: [_jsx("button", { ref: trigger, type: "button", className: variant === "add" ? "paui-context-add" : "paui-shortcut", "aria-label": label, "aria-haspopup": "menu", "aria-expanded": open, disabled: disabled, onClick: () => {
                    if (!open)
                        onOpen();
                    setOpen(!open);
                }, children: variant === "add" ? "+" : label }), open && (_jsx("div", { ref: menu, role: "menu", "aria-label": label, className: "paui-composer-menu__panel", onKeyDown: (event) => {
                    if (event.key === "Escape" || event.key === "ArrowLeft") {
                        event.preventDefault();
                        event.stopPropagation();
                        close();
                    }
                    else if (event.key === "Tab")
                        setOpen(false);
                    else
                        moveMenuFocus(event);
                }, children: rows(typeof actions === "function" ? actions() : actions, menuId) }))] }));
}
export function moveMenuFocus(event) {
    if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key))
        return;
    const items = Array.from(event.currentTarget.querySelectorAll('button[role="menuitem"]:not(:disabled)'));
    if (!items.length)
        return;
    event.preventDefault();
    const index = items.indexOf(event.target);
    const next = event.key === "Home"
        ? 0
        : event.key === "End"
            ? items.length - 1
            : (index + (event.key === "ArrowDown" ? 1 : -1) + items.length) %
                items.length;
    items[next]?.focus();
}
export function fitComposerPanel(panel) {
    const unit = panel
        ?.closest(".paui-composer-wrap")
        ?.querySelector(".paui-composer-unit");
    const root = panel?.closest(".pretty-aui");
    if (!panel || !unit || !root)
        return;
    const fit = () => {
        const available = unit.getBoundingClientRect().top - root.getBoundingClientRect().top - 8;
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
//# sourceMappingURL=ComposerMenu.js.map