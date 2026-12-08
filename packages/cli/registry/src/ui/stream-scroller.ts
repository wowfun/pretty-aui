import { DisposeBag, getOwnerDocument } from "@pretty-aui/core/dom";
import {
  createStreamScroller,
  type StreamScrollerHandle,
  type StreamScrollerOptions,
} from "@pretty-aui/core/scroll";

export interface StreamScrollerLabels {
  readonly jumpToLatest?: string;
}

export interface MountStreamScrollerOptions extends StreamScrollerOptions {
  readonly labels?: StreamScrollerLabels;
}

export function mountStreamScroller(
  options: MountStreamScrollerOptions,
): StreamScrollerHandle {
  const doc = getOwnerDocument(options.viewport);
  const bag = new DisposeBag();
  const jumpBtn = doc.createElement("button");
  jumpBtn.type = "button";
  jumpBtn.className = "aui-btn";
  jumpBtn.textContent = options.labels?.jumpToLatest ?? "Jump to latest";
  jumpBtn.hidden = true;
  options.viewport.parentElement?.appendChild(jumpBtn);

  const scroller = createStreamScroller({
    ...options,
    onPinChange: (pinned) => {
      jumpBtn.hidden = pinned;
      options.onPinChange?.(pinned);
    },
  });
  bag.add(scroller);
  bag.listen(jumpBtn, "click", () => scroller.pinToBottom("smooth"));
  bag.add(() => jumpBtn.remove());

  return {
    isPinned: () => scroller.isPinned(),
    pinToBottom: (b) => scroller.pinToBottom(b),
    notifyContentGrew: () => scroller.notifyContentGrew(),
    destroy: () => bag.destroy(),
  };
}
