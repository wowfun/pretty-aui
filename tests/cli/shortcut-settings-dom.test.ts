import { afterEach, describe, expect, it, vi } from "vitest";
import type { ShortcutCommandSpec } from "../../packages/core/src/shortcuts.js";
import {
  createShortcutSettingRow,
  mountShortcutSettings,
} from "../../packages/cli/registry/targets/web-dom/ui/shortcut-settings.js";

function sampleCommands(): ShortcutCommandSpec[] {
  return [
    {
      id: "toggle_window",
      label: "Toggle floating window",
      group: "global",
      description: "Show or hide CogNexus Float anywhere",
      binding: "Alt+Space",
      defaultBinding: "Alt+Space",
      requireModifier: true,
    },
    {
      id: "create_note",
      label: "Create note",
      group: "switcher",
      binding: "Shift+Enter",
      defaultBinding: "Shift+Enter",
      requireModifier: true,
    },
    {
      id: "quick_capture",
      label: "Quick capture to daily note",
      group: "switcher",
      binding: "Ctrl+Enter",
      defaultBinding: "Ctrl+Enter",
      requireModifier: true,
    },
    {
      id: "open_settings",
      label: "Open settings",
      group: "switcher",
      binding: "Ctrl+,",
      defaultBinding: "Ctrl+,",
      requireModifier: true,
    },
  ];
}

describe("web-dom shortcut-settings recipe", () => {
  afterEach(() => {
    document.body.replaceChildren();
  });

  it("mounts shortcut-settings with search, inline recording, Shift+Tab safety, conflict check, Clear, Reset, focus restoration, and Reset all", async () => {
    const host = document.createElement("div");
    document.body.append(host);

    let state = sampleCommands();
    const onClose = vi.fn();
    const onChange = vi.fn(async (change) => {
      if (change.type === "set") {
        state = state.map((c) =>
          c.id === change.id ? { ...c, binding: change.binding } : c,
        );
      } else if (change.type === "reset") {
        state = state.map((c) =>
          c.id === change.id ? { ...c, binding: c.defaultBinding } : c,
        );
      } else {
        state = state.map((c) => ({ ...c, binding: c.defaultBinding }));
      }
      return { ok: true, commands: state };
    });

    const panel = mountShortcutSettings({
      container: host,
      commands: state,
      platform: "windows",
      groupLabels: {
        global: "Global",
        switcher: "Quick switcher",
      },
      slots: {
        beforeShortcuts(slotHost) {
          const btn = document.createElement("button");
          btn.type = "button";
          btn.textContent = "Choose";
          slotHost.append(
            createShortcutSettingRow({
              title: "Vault path",
              description: "Active vault",
              control: btn,
            }),
          );
        },
      },
      onChange,
      onClose,
    });

    expect(
      host.querySelector('[data-shortcut-settings-slot="before"]')?.textContent,
    ).toContain("Vault path");

    // Row trigger omits misused aria-keyshortcuts and announces current binding in aria-label
    const toggleTrigger = host.querySelector<HTMLButtonElement>(
      '[data-shortcut-row-trigger="toggle_window"]',
    )!;
    expect(toggleTrigger.hasAttribute("aria-keyshortcuts")).toBe(false);
    expect(toggleTrigger.getAttribute("aria-label")).toContain("Alt Space");

    // Group order stays stable across search queries
    const search = host.querySelector<HTMLInputElement>(
      "[data-shortcut-settings-search]",
    )!;
    search.value = "c";
    search.dispatchEvent(new Event("input", { bubbles: true }));
    const groupTitles = Array.from(
      host.querySelectorAll<HTMLElement>(".aui-shortcut-settings__group-title"),
    ).map((el) => el.textContent);
    expect(groupTitles).toEqual(["Global", "Quick switcher"]);

    // Search filters rows live
    search.value = "floating";
    search.dispatchEvent(new Event("input", { bubbles: true }));
    expect(host.querySelectorAll("[data-shortcut-id]").length).toBe(1);

    // Clear search restores all 4 rows
    host
      .querySelector<HTMLButtonElement>(
        "[data-shortcut-settings-clear-search]",
      )!
      .click();
    expect(host.querySelectorAll("[data-shortcut-id]").length).toBe(4);

    // Open inline editor for toggle_window
    host
      .querySelector<HTMLButtonElement>(
        '[data-shortcut-row-trigger="toggle_window"]',
      )!
      .click();
    let recorder = host.querySelector<HTMLButtonElement>(
      '[data-shortcut-recorder="toggle_window"]',
    )!;
    expect(document.activeElement).toBe(recorder);

    // Shift+Tab must NOT be captured or committed
    const shiftTab = new KeyboardEvent("keydown", {
      key: "Tab",
      code: "Tab",
      shiftKey: true,
      bubbles: true,
      cancelable: true,
    });
    recorder.dispatchEvent(shiftTab);
    expect(shiftTab.defaultPrevented).toBe(false);
    expect(onChange).not.toHaveBeenCalled();

    // Conflict with quick_capture (Ctrl+Enter) is rejected inline and keeps focus on recorder
    recorder.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Enter",
        code: "Enter",
        ctrlKey: true,
        bubbles: true,
      }),
    );
    expect(onChange).not.toHaveBeenCalled();
    expect(
      host.querySelector("[data-shortcut-settings-feedback]")?.textContent,
    ).toContain("Quick capture");
    recorder = host.querySelector<HTMLButtonElement>(
      '[data-shortcut-recorder="toggle_window"]',
    )!;
    expect(document.activeElement).toBe(recorder);
    expect(recorder.getAttribute("aria-describedby")).toBe(
      host.querySelector("[data-shortcut-settings-feedback]")?.id,
    );

    // Valid new global combo Ctrl+Shift+Space commits and restores focus to row trigger
    recorder.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: " ",
        code: "Space",
        ctrlKey: true,
        shiftKey: true,
        bubbles: true,
      }),
    );
    await vi.waitFor(() => {
      expect(
        host.querySelector("[data-shortcut-settings-modified]")?.textContent,
      ).toBe("1 modified");
    });
    expect(document.activeElement).toBe(
      host.querySelector('[data-shortcut-row-trigger="toggle_window"]'),
    );

    // Clear unbinds shortcut; Reset restores default
    host
      .querySelector<HTMLButtonElement>(
        '[data-shortcut-row-trigger="toggle_window"]',
      )!
      .click();
    host
      .querySelector<HTMLButtonElement>('[data-shortcut-action="clear"]')!
      .click();
    await vi.waitFor(() => {
      expect(onChange).toHaveBeenLastCalledWith({
        type: "set",
        id: "toggle_window",
        binding: null,
      });
    });

    host
      .querySelector<HTMLButtonElement>(
        '[data-shortcut-row-trigger="toggle_window"]',
      )!
      .click();
    host
      .querySelector<HTMLButtonElement>('[data-shortcut-action="reset"]')!
      .click();
    await vi.waitFor(() => {
      expect(onChange).toHaveBeenLastCalledWith({
        type: "reset",
        id: "toggle_window",
      });
    });

    // Escape while editing closes inline editor AND restores focus to row trigger,
    // so a second Escape on the focused row closes the panel cleanly!
    host
      .querySelector<HTMLButtonElement>(
        '[data-shortcut-row-trigger="open_settings"]',
      )!
      .click();
    const settingsRecorder = host.querySelector<HTMLButtonElement>(
      '[data-shortcut-recorder="open_settings"]',
    )!;
    settingsRecorder.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
    );
    expect(onClose).not.toHaveBeenCalled();
    const restoredTrigger = host.querySelector<HTMLButtonElement>(
      '[data-shortcut-row-trigger="open_settings"]',
    )!;
    expect(document.activeElement).toBe(restoredTrigger);

    restoredTrigger.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
    );
    expect(onClose).toHaveBeenCalledTimes(1);

    panel.destroy();
    expect(host.children.length).toBe(0);
  });

  it("allows closing during slow async saves, retains editor on save error, and clears stale editingId on setCommands", async () => {
    const host = document.createElement("div");
    document.body.append(host);

    let resolveSave!: (res: { ok: boolean; message?: string }) => void;
    const onClose = vi.fn();
    const onChange = vi.fn(
      () =>
        new Promise<{ ok: boolean; message?: string }>((resolve) => {
          resolveSave = resolve;
        }),
    );

    const panel = mountShortcutSettings({
      container: host,
      commands: sampleCommands(),
      platform: "windows",
      onChange,
      onClose,
    });

    host
      .querySelector<HTMLButtonElement>(
        '[data-shortcut-row-trigger="open_settings"]',
      )!
      .click();
    const recorder = host.querySelector<HTMLButtonElement>(
      '[data-shortcut-recorder="open_settings"]',
    )!;
    recorder.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "k",
        code: "KeyK",
        ctrlKey: true,
        bubbles: true,
      }),
    );

    // Close button stays enabled and recorder stays mounted (no focus drop) while save is in flight
    const closeBtn = host.querySelector<HTMLButtonElement>(
      "[data-shortcut-settings-close]",
    )!;
    expect(closeBtn.disabled).toBe(false);
    expect(recorder.isConnected).toBe(true);
    expect(recorder.getAttribute("aria-disabled")).toBe("true");
    expect(document.activeElement).toBe(recorder);

    // Save rejects with ok: false -> keeps editor open and shows error in banner
    resolveSave({ ok: false, message: "OS hotkey already in use" });
    await vi.waitFor(() => {
      expect(
        host.querySelector("[data-shortcut-settings-feedback]")?.textContent,
      ).toBe("OS hotkey already in use");
    });
    expect(
      host.querySelector('[data-shortcut-recorder="open_settings"]'),
    ).not.toBeNull();

    // setCommands removing the edited command clears stale editingId cleanly
    panel.setCommands(sampleCommands().filter((c) => c.id !== "open_settings"));
    expect(
      host.querySelector('[data-shortcut-editor="open_settings"]'),
    ).toBeNull();
    closeBtn.click();
    expect(onClose).toHaveBeenCalledTimes(1);

    panel.destroy();
  });

  it("keeps a recorder open for nested shadow controls only inside its panel", () => {
    const host = document.createElement("div");
    document.body.append(host);
    const panel = mountShortcutSettings({
      container: host,
      commands: sampleCommands(),
      platform: "windows",
    });
    host
      .querySelector<HTMLButtonElement>(
        '[data-shortcut-row-trigger="open_settings"]',
      )!
      .click();
    const editor = host.querySelector(
      '[data-shortcut-editor="open_settings"]',
    )!;
    const wrapper = document.createElement("div");
    editor.parentElement!.append(wrapper);
    const button = document.createElement("button");
    const icon = document.createElement("span");
    button.append(icon);
    wrapper.attachShadow({ mode: "open" }).append(button);
    const press = () =>
      icon.dispatchEvent(
        new MouseEvent("pointerdown", { bubbles: true, composed: true }),
      );
    press();
    expect(editor.isConnected).toBe(true);
    document.body.append(wrapper);
    press();
    expect(editor.isConnected).toBe(false);
    panel.destroy();
    wrapper.remove();
    host.remove();
  });

  it("hides search bar when showSearch is false and omits Clear when allowClear is false", () => {
    const host = document.createElement("div");
    document.body.append(host);

    const commands = sampleCommands().map((cmd) =>
      cmd.id === "open_settings" ? { ...cmd, allowClear: false } : cmd,
    );
    const panel = mountShortcutSettings({
      container: host,
      commands,
      showSearch: false,
      platform: "windows",
    });

    expect(panel.searchInput).toBeNull();
    expect(host.querySelector("[data-shortcut-settings-search]")).toBeNull();

    host
      .querySelector<HTMLButtonElement>(
        '[data-shortcut-row-trigger="open_settings"]',
      )!
      .click();
    expect(host.querySelector('[data-shortcut-action="clear"]')).toBeNull();
    expect(host.querySelector('[data-shortcut-action="reset"]')).not.toBeNull();

    panel.destroy();
  });

  it("ignores Object.prototype keys in groupLabels and reuses keyed row DOM nodes across updates", () => {
    const host = document.createElement("div");
    document.body.append(host);

    const commands: ShortcutCommandSpec[] = [
      {
        id: "cmd_proto",
        label: "Prototype group command",
        group: "toString",
        binding: "Ctrl+K",
        defaultBinding: "Ctrl+K",
        requireModifier: true,
      },
      {
        id: "cmd_other",
        label: "Other command",
        group: "general",
        binding: "Ctrl+L",
        defaultBinding: "Ctrl+L",
        requireModifier: true,
      },
    ];

    const panel = mountShortcutSettings({
      container: host,
      commands,
      platform: "windows",
      groupLabels: { general: "General" },
    });

    const groupTitles = Array.from(
      host.querySelectorAll<HTMLElement>(".aui-shortcut-settings__group-title"),
    ).map((el) => el.textContent);
    expect(groupTitles).toEqual(["toString", "General"]);

    const protoRowBefore = host.querySelector<HTMLElement>(
      '[data-shortcut-id="cmd_proto"]',
    )!;
    panel.setCommands([
      { ...commands[0]!, binding: "Ctrl+Shift+K" },
      commands[1]!,
    ]);
    const protoRowAfter = host.querySelector<HTMLElement>(
      '[data-shortcut-id="cmd_proto"]',
    )!;
    expect(protoRowAfter).toBe(protoRowBefore);

    panel.destroy();
  });
});
