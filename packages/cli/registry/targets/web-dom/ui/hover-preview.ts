import {
  createHoverPreviewController,
  type HoverPreviewController,
  type HoverPreviewControllerOptions,
  type MountedPreviewCard,
  type PreviewCardMountContext,
  type PreviewCatalog,
} from "@pretty-aui/wikilink/preview";

export interface HoverPreviewLabels {
  readonly previewAriaSuffix?: string;
  readonly truncated?: string;
  readonly loadError?: string;
}

export interface MountHoverPreviewsOptions extends Omit<
  HoverPreviewControllerOptions,
  "mountCard"
> {
  readonly labels?: HoverPreviewLabels;
  readonly theme?: "light" | "dark" | "system" | "host";
}

export function mountHoverPreviews(
  options: MountHoverPreviewsOptions,
): HoverPreviewController {
  const rootNode = options.root ?? document;
  const doc =
    rootNode instanceof Document
      ? rootNode
      : (rootNode.ownerDocument ?? document);
  const suffix = options.labels?.previewAriaSuffix ?? "preview";
  const errorCopy = options.labels?.loadError ?? "";

  const mountCard = (ctx: PreviewCardMountContext): MountedPreviewCard => {
    const surface = doc.createElement("aside");
    surface.className = "aui-root aui-hover-preview";
    surface.dataset["notePreview"] = "";
    surface.dataset["depth"] = String(ctx.depth);
    if (options.theme) {
      surface.dataset["auiTheme"] = options.theme;
    }
    surface.setAttribute("role", "dialog");
    surface.setAttribute("aria-label", ctx.entry.title);

    const header = doc.createElement("header");
    header.className = "aui-hover-preview__header";

    const h2 = doc.createElement("h2");
    h2.className = "aui-hover-preview__title";
    const titleLink = doc.createElement("a");
    titleLink.className = "aui-hover-preview__title-link";
    titleLink.href = ctx.entry.url;
    titleLink.textContent = ctx.entry.title;
    h2.appendChild(titleLink);
    header.appendChild(h2);

    if (ctx.entry.description) {
      const desc = doc.createElement("p");
      desc.className = "aui-hover-preview__description";
      desc.textContent = ctx.entry.description;
      header.appendChild(desc);
    }

    const body = doc.createElement("div");
    body.className = "aui-hover-preview__body";
    body.tabIndex = -1;
    body.setAttribute("aria-label", `${ctx.entry.title} ${suffix}`);
    const summaryP = doc.createElement("p");
    summaryP.textContent = ctx.entry.preview;
    body.appendChild(summaryP);

    surface.append(header, body);
    surface.dataset["open"] = "true";
    (ctx.anchor.closest("dialog[open]") ?? doc.body).appendChild(surface);

    return {
      surface,
      scrollBody: body,
      setBodyFragment(fragment, truncated) {
        if (truncated) {
          const notice = doc.createElement("p");
          notice.textContent =
            options.labels?.truncated ?? "Open the note to continue reading.";
          fragment.append(notice);
        }
        body.replaceChildren(fragment);
        body.dataset["previewBodyReady"] = "true";
      },
      setBodyError() {
        body.dataset["previewBodyError"] = "true";
        if (errorCopy) {
          const errEl = doc.createElement("p");
          errEl.textContent = errorCopy;
          body.replaceChildren(errEl);
        }
      },
      focusFirstControl() {
        titleLink.focus({ preventScroll: true });
      },
      destroy() {
        surface.remove();
      },
    };
  };

  return createHoverPreviewController({
    ...options,
    mountCard,
  });
}

export type { PreviewCatalog };
