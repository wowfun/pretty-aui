import { writeClipboard } from "@pretty-aui/core/controls";
import { getOwnerDocument } from "@pretty-aui/core/dom";
import {
  StreamingMarkdownBuffer,
  type MarkdownBlock,
  type MarkdownInlineToken,
  type MarkdownPatch,
} from "@pretty-aui/session/markdown";

export interface CodeBlockLabels {
  readonly copy?: string;
  readonly copied?: string;
}

export interface MountedCodeBlock {
  readonly element: HTMLElement;
  readonly codeTextNode: Text;
  appendCode(delta: string): void;
  setCode(code: string): void;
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

export function createCodeBlock(options: {
  readonly doc?: Document;
  readonly language?: string;
  readonly initialCode?: string;
  readonly labels?: CodeBlockLabels;
}): MountedCodeBlock {
  const doc = options.doc ?? document;
  const wrapper = createElement(doc, "div", "aui-code-block");
  const toolbar = createElement(doc, "div", "aui-code-block__toolbar");
  const languageBadge = createElement(
    doc,
    "span",
    "aui-badge",
    options.language || "text",
  );
  languageBadge.hidden = !options.language;

  const copyLabel = options.labels?.copy ?? "Copy";
  const copiedLabel = options.labels?.copied ?? "Copied";
  const copyButton = createElement(doc, "button", "aui-btn", copyLabel);
  copyButton.type = "button";

  const pre = createElement(doc, "pre");
  const codeElement = createElement(
    doc,
    "code",
    options.language ? `language-${options.language}` : "",
  );
  const codeTextNode = doc.createTextNode(options.initialCode ?? "");
  codeElement.append(codeTextNode);
  pre.append(codeElement);

  copyButton.addEventListener("click", () => {
    void writeClipboard(codeTextNode.data, doc).then((copied) => {
      if (!copied) return;
      copyButton.textContent = copiedLabel;
      setTimeout(() => {
        copyButton.textContent = copyLabel;
      }, 1500);
    });
  });

  toolbar.append(languageBadge, copyButton);
  wrapper.append(toolbar, pre);

  return {
    element: wrapper,
    codeTextNode,
    appendCode: (delta) => codeTextNode.appendData(delta),
    setCode: (code) => {
      codeTextNode.data = code;
    },
  };
}

export interface MarkdownDomViewOptions {
  readonly container: HTMLElement;
  readonly enableWikilinks?: boolean;
  readonly resolveWikilinkHref?: (target: string) => {
    readonly href: string;
    readonly noteId?: string;
  };
  readonly labels?: CodeBlockLabels;
}

export interface MarkdownDomView {
  updateText(
    fullText: string,
    finalized: boolean,
    contentRevision?: number,
  ): void;
  reset(): void;
}

interface BlockDomRecord {
  element: HTMLElement;
  committed: boolean;
  codeBlock?: MountedCodeBlock;
  tableBody?: HTMLTableSectionElement;
  alignments?: readonly ("left" | "center" | "right" | null)[];
  pendingRow?: HTMLTableRowElement | null;
}

export function createMarkdownDomView(
  options: MarkdownDomViewOptions,
): MarkdownDomView {
  const { container } = options;
  const doc = getOwnerDocument(container);
  container.classList.add("aui-md");

  const createBuffer = () =>
    new StreamingMarkdownBuffer({
      enableWikilinks: options.enableWikilinks ?? false,
    });
  let buffer = createBuffer();
  let consumed = 0;
  let finalizedDone = false;
  let previousText = "";
  let previousRevision: number | undefined;
  const blocks = new Map<string, BlockDomRecord>();

  const renderInlines = (
    parent: Element,
    tokens: readonly MarkdownInlineToken[],
  ) => {
    for (const token of tokens) {
      if (token.type === "text") {
        parent.append(token.text);
      } else if (token.type === "code") {
        parent.append(createElement(doc, "code", undefined, token.text));
      } else if (token.type === "br") {
        parent.append(createElement(doc, "br"));
      } else if (
        token.type === "strong" ||
        token.type === "em" ||
        token.type === "del"
      ) {
        const element = createElement(doc, token.type);
        renderInlines(element, token.children);
        parent.append(element);
      } else if (token.type === "link") {
        const anchor = createElement(doc, "a", undefined, token.label);
        anchor.href = token.href;
        anchor.target = "_blank";
        anchor.rel = "noopener noreferrer";
        parent.append(anchor);
      } else if (token.type === "wikilink") {
        const resolved = options.resolveWikilinkHref?.(token.target);
        const anchor = createElement(
          doc,
          "a",
          "website-link",
          token.display ?? token.target,
        );
        anchor.href = resolved?.href ?? `#${encodeURIComponent(token.target)}`;
        anchor.dataset["wikilink"] = token.target;
        if (resolved?.noteId) anchor.dataset["noteId"] = resolved.noteId;
        parent.append(anchor);
      }
    }
  };

  const buildTableRow = (
    cells: readonly (readonly MarkdownInlineToken[])[],
    alignments: readonly ("left" | "center" | "right" | null)[],
    isHeader: boolean,
  ): HTMLTableRowElement => {
    const row = createElement(doc, "tr");
    for (let col = 0; col < cells.length; col += 1) {
      const cell = createElement(doc, isHeader ? "th" : "td");
      if (isHeader) cell.setAttribute("scope", "col");
      if (alignments[col]) cell.dataset["align"] = alignments[col]!;
      renderInlines(cell, cells[col] ?? []);
      row.append(cell);
    }
    return row;
  };

  const renderBlock = (
    block: MarkdownBlock,
  ): Omit<BlockDomRecord, "committed"> => {
    if (
      block.type === "heading" ||
      block.type === "paragraph" ||
      block.type === "blockquote"
    ) {
      const element = doc.createElement(
        block.type === "heading"
          ? `h${block.level}`
          : block.type === "paragraph"
            ? "p"
            : "blockquote",
      );
      renderInlines(element, block.inlines);
      return { element };
    }
    if (block.type === "hr") return { element: createElement(doc, "hr") };
    if (block.type === "list") {
      const listElement = createElement(doc, block.ordered ? "ol" : "ul");
      if (block.ordered && block.start !== 1) {
        (listElement as HTMLOListElement).start = block.start;
      }
      for (const item of block.items) {
        const listItem = createElement(doc, "li");
        renderInlines(listItem, item.inlines);
        listElement.append(listItem);
      }
      return { element: listElement };
    }
    if (block.type === "code") {
      const codeBlock = createCodeBlock({
        doc,
        language: block.language,
        initialCode: block.code,
        ...(options.labels ? { labels: options.labels } : {}),
      });
      return { element: codeBlock.element, codeBlock };
    }
    const table = createElement(doc, "table");
    const thead = createElement(doc, "thead");
    thead.append(buildTableRow(block.headers, block.alignments, true));
    const tableBody = createElement(doc, "tbody");
    for (const rowCells of block.rows) {
      tableBody.append(buildTableRow(rowCells, block.alignments, false));
    }
    const pendingRow = block.pendingRow
      ? buildTableRow(block.pendingRow, block.alignments, false)
      : null;
    if (pendingRow) tableBody.append(pendingRow);
    table.append(thead, tableBody);
    return {
      element: table,
      tableBody,
      alignments: block.alignments,
      pendingRow,
    };
  };

  const updatePendingTableRow = (
    record: BlockDomRecord,
    cells: readonly (readonly MarkdownInlineToken[])[] | null | undefined,
  ) => {
    if (!record.tableBody) return;
    record.pendingRow?.remove();
    record.pendingRow = cells
      ? buildTableRow(cells, record.alignments ?? [], false)
      : null;
    if (record.pendingRow) record.tableBody.append(record.pendingRow);
  };

  const applyPatches = (patches: readonly MarkdownPatch[]) => {
    for (const patch of patches) {
      if (patch.op === "append-code") {
        blocks.get(patch.blockId)?.codeBlock?.appendCode(patch.textDelta);
      } else if (patch.op === "append-table-row") {
        const record = blocks.get(patch.blockId);
        if (record?.tableBody) {
          updatePendingTableRow(record, null);
          record.tableBody.append(
            buildTableRow(patch.cells, record.alignments ?? [], false),
          );
        }
      } else if (patch.op === "set-table-pending-row") {
        const record = blocks.get(patch.blockId);
        if (record) updatePendingTableRow(record, patch.cells);
      } else {
        const blockId =
          patch.op === "commit-block" ? patch.blockId : patch.block.id;
        const isCommit = patch.op === "commit-block";
        const existing = blocks.get(blockId);
        if (existing?.committed) continue;
        if (
          existing &&
          ((patch.block.type === "code" && existing.codeBlock) ||
            (patch.block.type === "table" && existing.tableBody))
        ) {
          if (patch.block.type === "table") {
            updatePendingTableRow(
              existing,
              !isCommit ? patch.block.pendingRow : null,
            );
          }
          if (isCommit) existing.committed = true;
          continue;
        }
        const built = renderBlock(patch.block);
        if (existing) existing.element.replaceWith(built.element);
        else container.append(built.element);
        blocks.set(blockId, { ...built, committed: isCommit });
      }
    }
  };

  const reset = () => {
    buffer = createBuffer();
    consumed = 0;
    finalizedDone = false;
    previousText = "";
    previousRevision = undefined;
    blocks.clear();
    container.replaceChildren();
  };

  return {
    reset,
    updateText(text, finalized, contentRevision) {
      if (
        (contentRevision !== previousRevision &&
          (previousRevision !== undefined ||
            (contentRevision !== undefined && consumed > 0))) ||
        (contentRevision === undefined &&
          consumed > 0 &&
          !text.startsWith(previousText)) ||
        text.length < consumed ||
        (finalizedDone && (!finalized || text.length !== consumed))
      ) {
        reset();
      }
      previousRevision = contentRevision;
      if (contentRevision === undefined) previousText = text;
      if (text.length > consumed) {
        applyPatches(buffer.append(text.slice(consumed)));
        consumed = text.length;
      }
      if (finalized && !finalizedDone) {
        finalizedDone = true;
        applyPatches(buffer.finish());
      }
    },
  };
}
