import {
  Fragment,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
} from "react";
import type { ChatConfigOption } from "../core/types.js";
import type { ChatLabels } from "../presentation.js";

type Choice = NonNullable<ChatConfigOption["options"]>[number];
type Pane = "root" | "model" | "effort";
const displayValue = (field: ChatConfigOption) =>
  field.options?.find((item) => item.value === field.currentValue)?.name ??
  String(field.currentValue);

function modelChoice(choice: Choice): Choice {
  const separator = choice.value.indexOf("/");
  const provider =
    separator > 0 && separator < choice.value.length - 1
      ? choice.value.slice(0, separator)
      : undefined;
  const group = choice.group ?? provider;
  if (!group) return choice;
  const split = choice.name.indexOf("/");
  const prefix =
    split > 0 ? choice.name.slice(0, split).toLowerCase() : undefined;
  const name =
    prefix &&
    split < choice.name.length - 1 &&
    (prefix === provider?.toLowerCase() || prefix === group.toLowerCase())
      ? choice.name.slice(split + 1)
      : choice.name;
  return group === choice.group && name === choice.name
    ? choice
    : { ...choice, group, name };
}

// Prefer a prefix, then a closer ordered match. Preserve Agent order for ties.
function matchScore(name: string, query: string): number {
  const text = name.toLowerCase();
  if (text.startsWith(query)) return 0;
  let first = -1,
    last = -1;
  for (const char of query) {
    last = text.indexOf(char, last + 1);
    if (last < 0) return Infinity;
    if (first < 0) first = last;
  }
  return 1 + (last - first) + first / (1 + text.length);
}

export function ModelMenu({
  model,
  effort,
  labels,
  onSelect,
  runAction,
}: {
  model: ChatConfigOption;
  effort?: ChatConfigOption | undefined;
  labels: ChatLabels;
  onSelect: (id: string, value: string) => Promise<unknown>;
  runAction: (operation: () => Promise<unknown>) => void;
}) {
  const [pane, setPane] = useState<Pane | null>(null);
  const [query, setQuery] = useState("");
  const [highlight, setHighlight] = useState<string>();
  const [pending, setPending] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const returning = useRef<Pane | null>(null);
  const id = useId();
  const field = pane === "effort" && effort ? effort : model;
  const searchable = pane === "model" && (model.options?.length ?? 0) > 4;
  const hasSummary = Boolean(model.currentValue || effort?.options?.length);
  const modelName = useMemo(() => {
    const value = String(model.currentValue);
    const current = model.options?.find((choice) => choice.value === value);
    return modelChoice(current ?? { value, name: value }).name;
  }, [model.currentValue, model.options]);
  const groups = useMemo(() => {
    if (pane !== "model") return [];
    const grouped = new Map<string | undefined, Choice[]>();
    for (const choice of field.options ?? []) {
      const item = modelChoice(choice);
      const group = grouped.get(item.group);
      if (group) group.push(item);
      else grouped.set(item.group, [item]);
    }
    return [...grouped.values()];
  }, [pane, field.options]);
  const rows = useMemo(() => {
    if (pane === "effort") return field.options ?? [];
    const term = query.trim().toLowerCase();
    if (!term) return groups.flat();
    return groups.flatMap((group) =>
      group
        .map((item) => ({
          item,
          score: Math.min(
            matchScore(item.name, term),
            item.group
              ? matchScore(`${item.group}/${item.name}`, term)
              : Infinity,
          ),
        }))
        .filter(({ score }) => Number.isFinite(score))
        .sort((a, b) => a.score - b.score)
        .map(({ item }) => item),
    );
  }, [pane, field.options, groups, query]);
  const active = Math.max(
    0,
    rows.findIndex((row) => row.value === (highlight ?? field.currentValue)),
  );
  const buttons = () =>
    Array.from(
      root.current?.querySelectorAll<HTMLButtonElement>(
        ':is([role^="menuitem"],[role="option"]):not(:disabled)',
      ) ?? [],
    );
  const go = (next: Pane) => {
    returning.current = pane;
    setQuery("");
    setHighlight(undefined);
    setPane(next);
  };
  const close = (focus = true) => {
    setPane(null);
    if (focus) trigger.current?.focus();
  };
  const back = () => {
    if (pane === "root" || !hasSummary) close();
    else go("root");
  };
  useLayoutEffect(() => {
    if (!pane) return;
    if (pane === "root") {
      (
        root.current?.querySelector<HTMLButtonElement>(
          `[data-pane="${returning.current ?? "model"}"]:enabled`,
        ) ?? buttons()[0]
      )?.focus();
    } else if (
      search.current &&
      !window.matchMedia?.("(pointer: coarse)").matches
    )
      search.current.focus();
    else
      (
        root.current?.querySelector<HTMLButtonElement>(
          '[aria-checked="true"]',
        ) ?? buttons()[0]
      )?.focus();
  }, [pane]);
  useEffect(() => {
    if (!pane) return;
    const outside = (event: Event) => {
      if (!event.composedPath().includes(root.current!)) close(false);
    };
    document.addEventListener("pointerdown", outside);
    document.addEventListener("focusin", outside);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("focusin", outside);
    };
  }, [pane]);
  useEffect(() => {
    if (searchable)
      root.current
        ?.querySelector('[data-active="true"]')
        ?.scrollIntoView?.({ block: "nearest" });
  }, [searchable, active, query]);
  const choose = (choice: Choice) => {
    close();
    if (choice.value === field.currentValue) return;
    setPending(true);
    runAction(async () => {
      try {
        await onSelect(field.id, choice.value);
      } finally {
        setPending(false);
      }
    });
  };
  const open = () => go(hasSummary ? "root" : "model");
  function keys(event: KeyboardEvent<HTMLDivElement>) {
    if (event.nativeEvent.isComposing) return;
    const key = event.key;
    if (!pane) {
      if (pending) return;
      if (key === "ArrowDown" || key === "ArrowUp") {
        event.preventDefault();
        open();
      }
      return;
    }
    const input = event.target === search.current;
    if (
      key === "Escape" ||
      (key === "ArrowLeft" && !input) ||
      (key === "Tab" && event.shiftKey)
    ) {
      event.preventDefault();
      event.stopPropagation();
      back();
      return;
    }
    const items = buttons();
    const at = items.indexOf(event.target as HTMLButtonElement);
    if (
      ["ArrowDown", "ArrowUp", "Home", "End"].includes(key) &&
      !(input && (key === "Home" || key === "End"))
    ) {
      event.preventDefault();
      if (!items.length) return;
      const index = input ? active : at;
      const next =
        key === "Home"
          ? 0
          : key === "End" || (index < 0 && key === "ArrowUp")
            ? items.length - 1
            : (index + (key === "ArrowUp" ? -1 : 1) + items.length) %
              items.length;
      if (searchable) {
        // Keep typing in the search field while aria-activedescendant tracks the choice.
        setHighlight(rows[next]!.value);
        search.current?.focus();
      } else items[next]?.focus();
    } else if (
      key === "Tab" ||
      (input && key === "Enter") ||
      (pane === "root" && key === "ArrowRight")
    ) {
      event.preventDefault();
      if (input && rows[active]) choose(rows[active]);
      else if (at >= 0) items[at]?.click();
      else if (items.length) items[0]?.focus();
      else back();
    }
  }
  let groupHeadingId: string | undefined;
  return (
    <div ref={root} className="paui-config__field paui-model" onKeyDown={keys}>
      <button
        ref={trigger}
        disabled={!model.options?.length && !effort?.options?.length}
        type="button"
        className="paui-config__trigger"
        aria-label={model.name}
        aria-controls={pane ? id : undefined}
        aria-haspopup="menu"
        aria-expanded={!!pane}
        aria-busy={pending}
        aria-disabled={pending || undefined}
        title={[modelName, effort && displayValue(effort)]
          .filter(Boolean)
          .join(" · ")}
        onClick={() => {
          if (!pending) {
            if (pane) close();
            else open();
          }
        }}
      >
        <span>{modelName || model.name}</span>
        {effort && (
          <span className="paui-model__effort">{displayValue(effort)}</span>
        )}
        {pending ? (
          <span className="paui-session__spinner" />
        ) : (
          <i className="paui-model__chevron" aria-hidden="true" />
        )}
      </button>
      {pane && (
        <div
          id={id}
          className="paui-config__listbox paui-model__panel"
          aria-label={field.name}
          role="menu"
        >
          {pane === "root" ? (
            [model, ...(effort ? [effort] : [])].map((item) => (
              <button
                type="button"
                key={item.id}
                data-pane={item === model ? "model" : "effort"}
                role="menuitem"
                className="paui-config__option paui-model__cell"
                disabled={!item.options?.length}
                onClick={() => go(item === model ? "model" : "effort")}
              >
                <b>{item.name}</b>{" "}
                <span>{item === model ? modelName : displayValue(item)}</span>
                <i className="paui-model__chevron" aria-hidden="true" />
              </button>
            ))
          ) : (
            <>
              {hasSummary && (
                <button
                  type="button"
                  className="paui-model__back"
                  aria-label={labels.back}
                  onClick={back}
                >
                  ‹ {field.name}
                </button>
              )}
              {searchable && (
                <input
                  ref={search}
                  type="search"
                  placeholder={labels.modelSearch}
                  aria-label={labels.modelSearch}
                  role="combobox"
                  aria-expanded="true"
                  aria-controls={id + "-choices"}
                  aria-haspopup="listbox"
                  aria-activedescendant={
                    rows.length ? id + "-" + active : undefined
                  }
                  value={query}
                  onChange={(e) => {
                    setQuery(e.target.value);
                    setHighlight(undefined);
                  }}
                />
              )}
              <div
                id={id + "-choices"}
                className="paui-model__choices"
                role={searchable ? "listbox" : "group"}
                aria-label={field.name}
              >
                {rows.map((row, index) => {
                  const startsGroup =
                    row.group && rows[index - 1]?.group !== row.group;
                  if (startsGroup) groupHeadingId = `${id}-group-${index}`;
                  return (
                    <Fragment key={row.value}>
                      {startsGroup && (
                        <div className="paui-model__group" id={groupHeadingId}>
                          {row.group}
                        </div>
                      )}
                      <button
                        type="button"
                        role={searchable ? "option" : "menuitemradio"}
                        id={id + "-" + index}
                        className="paui-config__option"
                        aria-checked={
                          searchable
                            ? undefined
                            : row.value === field.currentValue
                        }
                        aria-selected={
                          searchable
                            ? row.value === field.currentValue
                            : undefined
                        }
                        data-active={
                          (searchable && active === index) || undefined
                        }
                        tabIndex={-1}
                        aria-describedby={
                          row.group ? groupHeadingId : undefined
                        }
                        title={row.description ?? row.name}
                        onMouseEnter={(event) => {
                          if (searchable) setHighlight(row.value);
                          else
                            event.currentTarget.focus({ preventScroll: true });
                        }}
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={() => choose(row)}
                      >
                        <span>{row.name}</span>
                        <span className="paui-config__check" aria-hidden="true">
                          {row.value === field.currentValue ? "✓" : ""}
                        </span>
                      </button>
                    </Fragment>
                  );
                })}
                {!rows.length && (
                  <small role="status">{labels.noMatchingModels}</small>
                )}
              </div>
            </>
          )}
        </div>
      )}
    </div>
  );
}
