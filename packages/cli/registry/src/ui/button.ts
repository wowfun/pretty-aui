export type ButtonVariant = "default" | "primary" | "danger";

export interface CreateButtonOptions {
  readonly doc?: Document;
  readonly label: string;
  readonly variant?: ButtonVariant;
  readonly disabled?: boolean;
  readonly onClick?: (event: MouseEvent) => void;
}

export function createButton(options: CreateButtonOptions): HTMLButtonElement {
  const doc = options.doc ?? document;
  const btn = doc.createElement("button");
  btn.type = "button";
  btn.className =
    options.variant === "primary"
      ? "aui-btn aui-btn--primary"
      : options.variant === "danger"
        ? "aui-btn aui-btn--danger"
        : "aui-btn";
  btn.textContent = options.label;
  if (options.disabled) btn.disabled = true;
  if (options.onClick) btn.addEventListener("click", options.onClick);
  return btn;
}
