import { writeClipboard } from "@pretty-aui/core/controls";
import type { SessionToolItem } from "@pretty-aui/session/tools";

export interface ToolCardLabels {
  readonly copy?: string;
  readonly copied?: string;
  readonly truncated?: string;
}

export interface MountedToolCard {
  readonly element: HTMLDetailsElement;
  update(item: SessionToolItem): void;
}

function createElement<K extends keyof HTMLElementTagNameMap>(
  doc: Document,
  tag: K,
  className?: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const element = doc.createElement(tag);
  if (className) element.className = className;
  if (text !== undefined) element.textContent = text;
  return element;
}

function isAllowedToolUri(uri: string, doc: Document): boolean {
  try {
    return /^(https?:|mailto:)$/.test(
      new URL(uri, doc.baseURI || "http://localhost/").protocol,
    );
  } catch {
    return false;
  }
}

function formatDiffPresentation(diff: {
  readonly path: string;
  readonly oldText?: string;
  readonly newText: string;
}): string {
  const prefixLines = (text: string, marker: string) =>
    text
      .split("\n")
      .map((line) => `${marker} ${line}`)
      .join("\n");
  const lines: string[] = [];
  if (diff.oldText) {
    lines.push(`--- ${diff.path}`, prefixLines(diff.oldText, "-"));
  }
  if (diff.newText || lines.length === 0) {
    lines.push(`${lines.length > 0 ? "+++" : "---"} ${diff.path}`);
    if (diff.newText) {
      lines.push(
        lines.length > 1 ? prefixLines(diff.newText, "+") : diff.newText,
      );
    }
  }
  return lines.join("\n");
}

export function createToolCard(options: {
  readonly doc?: Document;
  readonly item: SessionToolItem;
  readonly defaultOpen?: boolean;
  readonly labels?: ToolCardLabels;
}): MountedToolCard {
  const doc = options.doc ?? document;
  const details = createElement(doc, "details", "aui-tool");
  details.dataset["toolId"] = options.item.id;
  if (options.defaultOpen) details.open = true;

  const summary = createElement(doc, "summary", "aui-tool__summary");
  const titleSpan = createElement(doc, "span");
  const badge = createElement(doc, "span", "aui-badge");
  summary.append(titleSpan, badge);

  const body = createElement(doc, "div", "aui-tool__body");
  const copyLabel = options.labels?.copy ?? "Copy";
  const copiedLabel = options.labels?.copied ?? "Copied";
  const copyButton = createElement(doc, "button", "aui-btn", copyLabel);
  copyButton.type = "button";

  const outputHost = createElement(doc, "div");
  const supplementaryHost = createElement(doc, "div");
  let copyText = "";
  copyButton.addEventListener("click", (event) => {
    event.stopPropagation();
    void writeClipboard(copyText, doc).then((copied) => {
      if (!copied) return;
      copyButton.textContent = copiedLabel;
      setTimeout(() => {
        copyButton.textContent = copyLabel;
      }, 1400);
    });
  });
  body.append(copyButton, outputHost, supplementaryHost);
  details.append(summary, body);

  const update = (item: SessionToolItem) => {
    titleSpan.textContent =
      item.locations.length > 0
        ? `${item.title} (${item.locations[0]})`
        : item.title;
    badge.textContent = badge.dataset["status"] = item.status;
    copyText = item.copyText;
    copyButton.hidden = !copyText;
    outputHost.textContent =
      item.presentation.kind === "diff"
        ? formatDiffPresentation(item.presentation)
        : `${item.outputTruncated ? `${options.labels?.truncated ?? "[…truncated head…]"}\n` : ""}${item.outputText}`;
    supplementaryHost.replaceChildren();
    for (const block of item.supplementary) {
      if (block.kind === "link") {
        if (isAllowedToolUri(block.uri, doc)) {
          const anchor = createElement(doc, "a", undefined, block.title);
          anchor.href = block.uri;
          anchor.target = "_blank";
          anchor.rel = "noopener noreferrer";
          supplementaryHost.append(anchor);
        } else {
          supplementaryHost.append(
            createElement(
              doc,
              "span",
              undefined,
              block.title === block.uri
                ? block.uri
                : `${block.title} (${block.uri})`,
            ),
          );
        }
      } else {
        supplementaryHost.append(
          createElement(
            doc,
            block.kind === "location" ? "div" : "p",
            undefined,
            block.kind === "location"
              ? block.line !== undefined
                ? `${block.path}:${block.line}`
                : block.path
              : block.text,
          ),
        );
      }
    }
  };
  update(options.item);
  return { element: details, update };
}
