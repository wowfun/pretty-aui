import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { Chat } from "../../src/react/Chat.js";
import { ComposerImages } from "../../src/react/ComposerImages.js";
import { ComposerStore } from "../../src/core/composer.js";
import { createChat } from "../../src/core/index.js";
import { defaultLabels } from "../../src/presentation.js";
import { FakeChatController } from "../helpers/controller.js";
import { createV1Harness } from "../helpers/agents.js";

it("keeps a decoded preview stable through text edits and releases it on removal", async () => {
  const create = vi.fn(() => "blob:preview");
  const revoke = vi.fn();
  const decode = vi.fn(async () => {});
  vi.stubGlobal(
    "URL",
    class extends URL {
      static createObjectURL = create;
      static revokeObjectURL = revoke;
    },
  );
  vi.stubGlobal(
    "Image",
    class {
      src = "";
      decode = decode;
    },
  );
  const store = new ComposerStore();
  store.set("one", "", [
    {
      id: "one",
      name: "one.png",
      type: "image",
      mimeType: "image/png",
      data: "AAAA",
    },
  ]);
  const component = () => (
    <ComposerImages
      images={store.get("one").images}
      sessionInstanceId="one"
      disabled={false}
      remove={() => {}}
      labels={defaultLabels}
    />
  );
  const view = render(component());
  try {
    await screen.findByRole("img", { name: "one.png" });
    for (let i = 0; i < 10; i++) {
      store.set("one", `edit ${i}`);
      view.rerender(component());
    }
    expect(create).toHaveBeenCalledOnce();
    expect(decode).toHaveBeenCalledOnce();
    expect(revoke).not.toHaveBeenCalled();
    store.set("one", "text", []);
    view.rerender(component());
    expect(revoke).toHaveBeenCalledExactlyOnceWith("blob:preview");
  } finally {
    view.unmount();
    vi.unstubAllGlobals();
  }
});

it("keeps keyboard focus while asynchronous submission preparation locks edits", async () => {
  let release!: () => void;
  const harness = createV1Harness();
  const controller = createChat({
    connector: harness.connector,
    session: { cwd: "/workspace" },
    context: {
      getSelection: () => [],
      subscribe: () => () => {},
      resolve: () =>
        new Promise((resolve) => {
          release = () => resolve([]);
        }),
    },
  });
  await controller.ready;
  const view = render(<Chat controller={controller} />);
  try {
    const input = screen.getByRole("combobox", {
      name: defaultLabels.composerPlaceholder,
    });
    fireEvent.input(input, { target: { value: "submitted text" } });
    input.focus();
    fireEvent.keyDown(input, { key: "Enter" });
    await waitFor(() => expect(input).toHaveAttribute("readonly"));
    expect(input).toBeEnabled();
    expect(input).toHaveFocus();
    fireEvent.input(input, { target: { value: "racing edit" } });
    expect(controller.getSnapshot().draft.text).toBe("submitted text");
    await act(async () => release());
    await waitFor(() => expect(input).not.toHaveAttribute("readonly"));
    expect(input).toHaveFocus();
    await waitFor(() => expect(controller.getSnapshot().phase).toBe("idle"));
  } finally {
    view.unmount();
    await controller.destroy();
    await harness.close();
  }
});

it("explains unsupported images in the menu before selecting a file", () => {
  const controller = new FakeChatController({
    promptCapabilities: { image: false, audio: false, embeddedContext: false },
  });
  const view = render(<Chat controller={controller} />);
  fireEvent.click(
    screen.getByRole("button", { name: defaultLabels.composerAdd }),
  );
  const action = screen.getByRole("menuitem", {
    name: defaultLabels.addImages,
  });
  expect(action).toBeDisabled();
  expect(action).toHaveAccessibleDescription(defaultLabels.imagesUnsupported);
  expect(
    within(action).getByText(defaultLabels.imagesUnsupported),
  ).toBeVisible();
  view.unmount();
});

it("localizes intake errors and preserves the draft", async () => {
  const controller = new FakeChatController();
  controller.setDraft("retained");
  const view = render(
    <Chat
      controller={controller}
      labels={{ imageError: (issue) => `本地错误：${issue}` }}
    />,
  );
  try {
    const input = view.container.querySelector('input[type="file"]')!;
    fireEvent.change(input, {
      target: {
        files: Array.from(
          { length: 5 },
          () => new File(["data"], "test.png", { type: "image/png" }),
        ),
      },
    });
    await waitFor(() =>
      expect(screen.getByRole("alert")).toHaveTextContent("本地错误：count"),
    );
    expect(controller.getSnapshot().draft.text).toBe("retained");
  } finally {
    view.unmount();
  }
});
