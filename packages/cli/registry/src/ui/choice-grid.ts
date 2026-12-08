import {
  createChoiceModel,
  type ChoiceMode,
  type ChoiceModel,
  type ChoiceSnapshot,
} from "@pretty-aui/core/controls";
import {
  DisposeBag,
  getOwnerDocument,
  type Destroyable,
} from "@pretty-aui/core/dom";
import { createRovingFocus } from "@pretty-aui/core/focus";

export interface ChoiceOptionItem {
  readonly id: string;
  readonly label: string;
}

export interface MountChoiceGridOptions {
  readonly container: HTMLElement;
  readonly ariaLabel: string;
  readonly mode: ChoiceMode;
  readonly options: readonly ChoiceOptionItem[];
  readonly initialSelected?: readonly string[];
  readonly maxSelections?: number;
  readonly onChange?: (snapshot: ChoiceSnapshot) => void;
}

export interface MountedChoiceGrid extends Destroyable {
  readonly model: ChoiceModel;
}

export function mountChoiceGrid(
  options: MountChoiceGridOptions,
): MountedChoiceGrid {
  const { container } = options;
  const doc = getOwnerDocument(container);
  const bag = new DisposeBag();

  container.classList.add("aui-root", "aui-choice-grid");
  container.setAttribute(
    "role",
    options.mode === "single" ? "radiogroup" : "group",
  );
  container.setAttribute("aria-label", options.ariaLabel);

  const model = createChoiceModel({
    mode: options.mode,
    optionIds: options.options.map((o) => o.id),
    ...(options.initialSelected !== undefined
      ? { initialSelected: options.initialSelected }
      : {}),
    ...(options.maxSelections !== undefined
      ? { maxSelections: options.maxSelections }
      : {}),
  });
  bag.add(model);

  const itemEls = new Map<
    string,
    { btn: HTMLButtonElement; badge: HTMLSpanElement }
  >();
  container.replaceChildren();

  for (const opt of options.options) {
    const btn = doc.createElement("button");
    btn.type = "button";
    btn.className = "aui-choice-grid__item";
    btn.dataset["choiceId"] = opt.id;
    btn.setAttribute("role", options.mode === "single" ? "radio" : "checkbox");

    const lbl = doc.createElement("span");
    lbl.textContent = opt.label;
    const badge = doc.createElement("span");
    badge.className = "aui-badge";
    badge.hidden = true;

    btn.append(lbl, badge);
    bag.listen(btn, "click", () => model.toggle(opt.id));
    container.appendChild(btn);
    itemEls.set(opt.id, { btn, badge });
  }

  const roving = createRovingFocus({
    container,
    getItems: () => Array.from(itemEls.values(), (e) => e.btn),
    orientation: "both",
    onActiveItemChange: (el) => {
      if (options.mode === "single") {
        const id = el.dataset["choiceId"];
        if (id && !model.isSelected(id)) {
          model.select(id);
        }
      }
    },
  });
  bag.add(roving);

  const syncDom = (snap: ChoiceSnapshot) => {
    for (const [id, entry] of itemEls) {
      const sel = model.isSelected(id);
      const rank = model.getRank(id);
      entry.btn.setAttribute("aria-checked", String(sel));
      entry.btn.dataset["selected"] = String(sel);
      if (rank !== null) {
        entry.badge.hidden = false;
        entry.badge.textContent = `#${rank}`;
      } else {
        entry.badge.hidden = true;
      }
    }
    if (options.mode === "single") {
      const firstSel = snap.selected[0];
      const activeBtn = firstSel ? itemEls.get(firstSel)?.btn : undefined;
      roving.syncTabStops(activeBtn);
    }
  };

  syncDom(model.getSnapshot());
  bag.add(
    model.subscribe((snap) => {
      syncDom(snap);
      options.onChange?.(snap);
    }),
  );

  return {
    model,
    destroy: () => bag.destroy(),
  };
}
