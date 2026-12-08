import {
  createElicitationFormModel,
  type ElicitationFieldValue,
  type ElicitationResolution,
  type InteractionResolution,
  type PendingInteraction,
  type PermissionResolution,
} from "@pretty-aui/session/interaction";

export interface InteractionCardLabels {
  readonly allow?: string;
  readonly deny?: string;
  readonly cancel?: string;
  readonly submit?: string;
  readonly decline?: string;
  readonly openUrl?: string;
}

type ButtonVariant = "default" | "primary" | "danger";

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

export function createInteractionCard(options: {
  readonly doc?: Document;
  readonly interaction: PendingInteraction;
  readonly labels?: InteractionCardLabels;
  readonly onResolve: (resolution: InteractionResolution) => void;
}): HTMLElement {
  const doc = options.doc ?? document;
  const { interaction, labels, onResolve } = options;

  const createActionButton = (
    variant: ButtonVariant,
    text: string,
    onClick: () => void,
  ): HTMLButtonElement => {
    const className =
      variant === "primary"
        ? "aui-btn aui-btn--primary"
        : variant === "danger"
          ? "aui-btn aui-btn--danger"
          : "aui-btn";
    const button = createElement(doc, "button", className, text);
    button.type = "button";
    button.addEventListener("click", onClick);
    return button;
  };

  const card = createElement(doc, "section", "aui-interaction");
  card.dataset["interactionId"] = interaction.id;
  card.setAttribute("role", "region");
  card.append(
    createElement(
      doc,
      "h3",
      "aui-interaction__title",
      interaction.type === "elicitation"
        ? interaction.message
        : interaction.title,
    ),
  );
  const actions = createElement(doc, "div", "aui-interaction__actions");
  const finalizeCard = (): HTMLElement => {
    card.append(actions);
    return card;
  };

  const resolvePermission = (decision: PermissionResolution) => () =>
    onResolve({ type: "permission", decision });
  const resolveElicitation = (decision: ElicitationResolution) => () =>
    onResolve({ type: "elicitation", decision });

  if (interaction.type === "permission") {
    if (interaction.description) {
      card.append(createElement(doc, "p", undefined, interaction.description));
    }
    if (interaction.options.length > 0) {
      for (const option of interaction.options) {
        actions.append(
          createActionButton(
            option.kind.startsWith("allow") ? "primary" : "default",
            option.name,
            resolvePermission({ outcome: "selected", optionId: option.id }),
          ),
        );
      }
    } else if (!interaction.requiresExplicitSelection) {
      actions.append(
        createActionButton(
          "primary",
          labels?.allow ?? "Allow",
          resolvePermission({ outcome: "approved" }),
        ),
        createActionButton(
          "danger",
          labels?.deny ?? "Deny",
          resolvePermission({ outcome: "denied" }),
        ),
      );
    }
    actions.append(
      createActionButton(
        "default",
        labels?.cancel ?? "Cancel",
        resolvePermission({ outcome: "cancelled" }),
      ),
    );
    return finalizeCard();
  }

  if (interaction.type === "user_input") {
    const answers: Record<string, ElicitationFieldValue> = {};
    for (const question of interaction.questions) {
      const wrapper = createElement(doc, "label");
      wrapper.append(createElement(doc, "div", undefined, question.question));
      if (question.options?.length) {
        const select = createElement(doc, "select", "aui-select");
        for (const option of question.options) {
          const optEl = createElement(doc, "option", undefined, option.label);
          optEl.value = option.label;
          select.append(optEl);
        }
        answers[question.id] = question.options[0]!.label;
        select.addEventListener("change", () => {
          answers[question.id] = select.value;
        });
        wrapper.append(select);
      } else {
        const input = createElement(doc, "input", "aui-input");
        input.type = question.isSecret ? "password" : "text";
        input.addEventListener("input", () => {
          answers[question.id] = input.value;
        });
        wrapper.append(input);
      }
      card.append(wrapper);
    }
    actions.append(
      createActionButton("primary", labels?.submit ?? "Submit", () =>
        onResolve({ type: "user_input", answers }),
      ),
    );
    return finalizeCard();
  }

  if (interaction.mode === "url" && interaction.url) {
    const link = createElement(
      doc,
      "a",
      "aui-btn aui-btn--primary",
      labels?.openUrl ?? "Continue in browser",
    );
    link.href = interaction.url;
    link.target = "_blank";
    link.rel = "noopener noreferrer";
    actions.append(link);
  } else {
    const model = createElicitationFormModel(interaction.requestedSchema);
    const fieldControls = new Map<
      string,
      { readonly focusTarget: HTMLElement; readonly errorElement: HTMLElement }
    >();
    const clearFieldError = (fieldId: string) => {
      const entry = fieldControls.get(fieldId);
      if (!entry) return;
      entry.focusTarget.removeAttribute("aria-invalid");
      entry.errorElement.hidden = true;
      entry.errorElement.textContent = "";
    };

    for (const field of model.fields) {
      const isEnumArray =
        field.type === "string_array" && Boolean(field.enumValues?.length);
      const wrapper = createElement(doc, isEnumArray ? "div" : "label");
      wrapper.append(
        createElement(
          doc,
          "div",
          undefined,
          field.required ? `${field.title} *` : field.title,
        ),
      );
      const errorElement = createElement(doc, "div", "aui-interaction__error");
      errorElement.hidden = true;
      let focusTarget: HTMLElement;
      let controlHost: HTMLElement;

      if (field.type === "boolean") {
        const checkbox = createElement(doc, "input");
        checkbox.type = "checkbox";
        checkbox.checked = Boolean(field.defaultValue);
        checkbox.addEventListener("change", () => {
          model.setValue(field.id, checkbox.checked);
          clearFieldError(field.id);
        });
        focusTarget = controlHost = checkbox;
      } else if (field.enumValues && field.type === "string") {
        const select = createElement(doc, "select", "aui-select");
        const initialValue =
          typeof field.defaultValue === "string" &&
          field.enumValues.includes(field.defaultValue)
            ? field.defaultValue
            : (field.enumValues[0] ?? "");
        for (const enumValue of field.enumValues) {
          const optEl = createElement(doc, "option", undefined, enumValue);
          optEl.value = enumValue;
          optEl.selected = enumValue === initialValue;
          select.append(optEl);
        }
        if (initialValue) model.setValue(field.id, initialValue);
        select.addEventListener("change", () => {
          model.setValue(field.id, select.value);
          clearFieldError(field.id);
        });
        focusTarget = controlHost = select;
      } else if (isEnumArray && field.enumValues) {
        const group = createElement(doc, "div");
        group.setAttribute("role", "group");
        group.setAttribute("aria-label", field.title);
        const initialSet = new Set(
          Array.isArray(field.defaultValue) ? field.defaultValue : [],
        );
        const checkboxes: HTMLInputElement[] = [];
        const syncGroup = () => {
          model.setValue(
            field.id,
            checkboxes.filter((cb) => cb.checked).map((cb) => cb.value),
          );
          clearFieldError(field.id);
        };
        for (const enumValue of field.enumValues) {
          const itemLabel = createElement(doc, "label");
          const checkbox = createElement(doc, "input");
          checkbox.type = "checkbox";
          checkbox.value = enumValue;
          checkbox.checked = initialSet.has(enumValue);
          checkbox.addEventListener("change", syncGroup);
          checkboxes.push(checkbox);
          itemLabel.append(
            checkbox,
            createElement(doc, "span", undefined, enumValue),
          );
          group.append(itemLabel);
        }
        if (initialSet.size > 0) syncGroup();
        controlHost = group;
        focusTarget = checkboxes[0] ?? group;
      } else {
        const input = createElement(doc, "input", "aui-input");
        const isStringArray = field.type === "string_array";
        input.type =
          field.type === "number" || field.type === "integer"
            ? "number"
            : "text";
        if (isStringArray) {
          input.dataset["fieldType"] = "string_array";
          if (Array.isArray(field.defaultValue)) {
            input.value = field.defaultValue.join(", ");
          }
        } else if (field.defaultValue !== undefined) {
          input.value = String(field.defaultValue);
        }
        input.addEventListener("input", () => {
          model.setValue(
            field.id,
            isStringArray
              ? input.value
                  .split(/[\n,]+/)
                  .map((part) => part.trim())
                  .filter(Boolean)
              : input.value,
          );
          clearFieldError(field.id);
        });
        focusTarget = controlHost = input;
      }
      wrapper.append(controlHost, errorElement);
      fieldControls.set(field.id, { focusTarget, errorElement });
      card.append(wrapper);
    }

    actions.append(
      createActionButton("primary", labels?.submit ?? "Submit", () => {
        const validation = model.validate();
        if (validation.valid) {
          resolveElicitation({
            action: "accept",
            content: validation.content,
          })();
          return;
        }
        let firstInvalid: HTMLElement | null = null;
        for (const [fieldId, entry] of fieldControls) {
          const isMissing = validation.missingFields.includes(fieldId);
          const isInvalid = validation.invalidFields.includes(fieldId);
          if (isMissing || isInvalid) {
            entry.focusTarget.setAttribute("aria-invalid", "true");
            entry.errorElement.hidden = false;
            entry.errorElement.textContent = isMissing
              ? "Required"
              : "Invalid value";
            firstInvalid ??= entry.focusTarget;
          } else {
            clearFieldError(fieldId);
          }
        }
        firstInvalid?.focus();
      }),
    );
  }

  actions.append(
    createActionButton(
      "default",
      labels?.decline ?? "Decline",
      resolveElicitation({ action: "decline" }),
    ),
    createActionButton(
      "default",
      labels?.cancel ?? "Cancel",
      resolveElicitation({ action: "cancel" }),
    ),
  );
  return finalizeCard();
}
