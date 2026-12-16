import { createChevronRightIcon } from "./icons.js";

export interface CreateDisclosureRowOptions {
  readonly doc?: Document;
  readonly label: string;
  readonly defaultOpen?: boolean;
  readonly leading?: Node;
  readonly trailing?: Node;
  readonly body?: Node;
  readonly onToggle?: (open: boolean) => void;
}

export interface MountedDisclosureRow {
  readonly element: HTMLDetailsElement;
  readonly summary: HTMLElement;
  readonly labelElement: HTMLSpanElement;
  readonly bodyHost: HTMLDivElement;
  setLabel(label: string): void;
  setOpen(open: boolean): void;
}

export function createDisclosureRow(
  options: CreateDisclosureRowOptions,
): MountedDisclosureRow {
  const doc = options.doc ?? document;
  const details = doc.createElement("details");
  details.className = "aui-disclosure-row";
  if (options.defaultOpen) details.open = true;

  const summary = doc.createElement("summary");
  summary.className = "aui-disclosure-row__summary";

  const chevron = doc.createElement("span");
  chevron.className = "aui-disclosure-row__chevron";
  chevron.appendChild(createChevronRightIcon(doc, 12));

  const labelElement = doc.createElement("span");
  labelElement.textContent = options.label;

  if (options.leading) summary.appendChild(options.leading);
  summary.append(chevron, labelElement);
  if (options.trailing) summary.appendChild(options.trailing);

  const bodyHost = doc.createElement("div");
  bodyHost.className = "aui-disclosure-row__body";
  if (options.body) bodyHost.appendChild(options.body);

  details.append(summary, bodyHost);
  if (options.onToggle) {
    details.addEventListener("toggle", () => {
      options.onToggle?.(details.open);
    });
  }

  return {
    element: details,
    summary,
    labelElement,
    bodyHost,
    setLabel(label: string) {
      if (labelElement.textContent !== label) labelElement.textContent = label;
    },
    setOpen(open: boolean) {
      if (details.open !== open) details.open = open;
    },
  };
}
