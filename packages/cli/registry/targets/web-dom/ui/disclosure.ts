import { getOwnerDocument } from "@pretty-aui/core/dom";
import {
  bindDisclosureBehavior,
  type DisclosureBehaviorHandle,
  type DisclosureBehaviorOptions,
} from "@pretty-aui/core/overlays";

export function mountDisclosure(
  options: DisclosureBehaviorOptions,
): DisclosureBehaviorHandle {
  return bindDisclosureBehavior(options);
}

export interface CreateDisclosureOptions {
  readonly container: HTMLElement;
  readonly label: string;
  readonly content: Node | string;
  readonly defaultOpen?: boolean;
  readonly onOpenChange?: (open: boolean) => void;
}

export function createDisclosure(
  options: CreateDisclosureOptions,
): DisclosureBehaviorHandle {
  const { container } = options;
  const doc = getOwnerDocument(container);
  container.classList.add("aui-root");

  const details = doc.createElement("details");
  details.className = "aui-disclosure";
  const summary = doc.createElement("summary");
  summary.className = "aui-disclosure__trigger";
  summary.textContent = options.label;

  const panel = doc.createElement("div");
  panel.className = "aui-disclosure__panel";
  if (typeof options.content === "string") panel.textContent = options.content;
  else panel.appendChild(options.content);

  details.append(summary, panel);
  container.replaceChildren(details);
  return bindDisclosureBehavior({
    trigger: details,
    ...(options.defaultOpen !== undefined
      ? { defaultOpen: options.defaultOpen }
      : {}),
    ...(options.onOpenChange !== undefined
      ? { onOpenChange: options.onOpenChange }
      : {}),
  });
}
