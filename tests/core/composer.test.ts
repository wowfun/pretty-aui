import { createChat } from "../../src/core/index.js";
import {
  ComposerStore,
  commandText,
  MAX_DRAFT_IMAGE_BYTES,
} from "../../src/core/composer.js";
import { createV1Harness, createV2Harness } from "../helpers/agents.js";
import type { ComposerImage } from "../../src/core/types.js";
import { RequestError } from "@agentclientprotocol/sdk";
import { TimelineStore } from "../../src/core/protocol/normalize.js";

const image = (id: string, bytes = 4): ComposerImage => ({
  id,
  name: `${id}.png`,
  type: "image",
  mimeType: "image/png",
  data: "AAAA".repeat(bytes / 4),
});

describe("controller composer ownership", () => {
  it.each([1, 2] as const)(
    "rechecks a v%s host payload changed after initial admission",
    async (protocol) => {
      const harness = protocol === 1 ? createV1Harness() : createV2Harness(0);
      const controller = createChat({
        connector: { ...harness.connector, maxMessageBytes: 1024 },
        protocol,
        session: { cwd: "/workspace" },
      });
      try {
        await controller.ready;
        const input = { type: "text" as const, text: "initially valid" };
        const turn = controller.send(input);
        input.text = "界".repeat(500);
        await expect(turn.done).rejects.toThrow(/wire-message/);
        expect(harness.prompts).toEqual([]);
      } finally {
        await controller.destroy();
        await harness.close();
      }
    },
  );
  it("preserves validated image identities across text edits without scanning payloads", () => {
    const store = new ComposerStore();
    const original = image("large", MAX_DRAFT_IMAGE_BYTES);
    store.set("session", "", [original]);
    const owned = store.get("session").images;
    expect(owned[0]).not.toBe(original);
    expect(Object.isFrozen(owned)).toBe(true);
    const scan = vi.spyOn(RegExp.prototype, "test");
    try {
      for (let i = 0; i < 20; i++) store.set("session", `${i}`);
      expect(store.get("session").images).toBe(owned);
      expect(scan.mock.calls.some((args) => args[0] === original.data)).toBe(
        false,
      );
    } finally {
      scan.mockRestore();
    }
    expect(() =>
      store.set("session", "bad", [{ ...original, data: "!AAA" }]),
    ).toThrow(/Invalid draft image/);
    expect(store.get("session").images).toBe(owned);
  });

  it("rejects overlapping or stale submissions without releasing another reservation", () => {
    const store = new ComposerStore();
    store.set("session", "A", [image("a")]);
    const first = store.lock("session");
    store.dispatched("session");
    store.set("session", "B");
    expect(() => store.lock("session")).toThrow(/in flight/);
    expect(() => store.failed("session", { ...first, id: "stale" })).toThrow(
      /Stale/,
    );
    store.failed("session", first);
    expect(store.get("session").recoverable[0]?.text).toBe("A");
  });

  it("does not revisit timeline image accounting on draft-only notifications", async () => {
    const harness = createV1Harness();
    const controller = createChat({
      connector: harness.connector,
      session: { cwd: "/workspace" },
    });
    try {
      await controller.ready;
      const spy = vi.spyOn(TimelineStore.prototype, "imagePayloads");
      try {
        for (let i = 0; i < 20; i++) controller.setDraft(`edit-${i}`);
        expect(spy).not.toHaveBeenCalled();
      } finally {
        spy.mockRestore();
      }
    } finally {
      await controller.destroy();
      await harness.close();
    }
  });
  it("evicts oldest history images across sessions without evicting pending drafts", async () => {
    const harness = createV1Harness();
    const controller = createChat({
      connector: { ...harness.connector, maxMessageBytes: 16 * 1024 * 1024 },
      protocol: 1,
      session: { cwd: "/workspace" },
    });
    try {
      await controller.ready;
      const first = controller.getSnapshot().sessionId!;
      for (let i = 0; i < 9; i++) {
        if (i === 1) await controller.newSession();
        controller.addDraftImages([
          image(`history-${i}`, MAX_DRAFT_IMAGE_BYTES),
        ]);
        await controller.sendDraft().done;
      }
      controller.addDraftImages([image("pending")]);
      const second = controller.getSnapshot().sessionId!;
      await controller.openSession(first);
      const history = JSON.stringify(controller.getSnapshot().activities);
      expect(history).toContain("image_unavailable");
      expect(history).not.toContain("AAAA");
      await controller.openSession(second);
      expect(controller.getSnapshot().draft.images[0]?.id).toBe("pending");
    } finally {
      await controller.destroy();
      await harness.close();
    }
  });
  it.each([1, 2] as const)(
    "preserves unsupported images before creating a v%s turn",
    async (protocol) => {
      const harness =
        protocol === 1
          ? createV1Harness({ noImages: true })
          : createV2Harness(0, { noImages: true });
      const controller = createChat({
        connector: harness.connector,
        protocol,
        session: { cwd: "/workspace" },
      });
      try {
        await controller.ready;
        controller.setDraft("keep this");
        expect(() => controller.addDraftImages([image("one")])).toThrow(
          /image/i,
        );
        expect(controller.getSnapshot().draft.text).toBe("keep this");
        expect(controller.getSnapshot().activities).toEqual([]);
      } finally {
        await controller.destroy();
        await harness.close();
      }
    },
  );

  it.each([1, 2] as const)(
    "delivers an image-only v%s message without hidden text",
    async (protocol) => {
      const harness = protocol === 1 ? createV1Harness() : createV2Harness(0);
      const controller = createChat({
        connector: harness.connector,
        protocol,
        session: { cwd: "/workspace" },
      });
      try {
        await controller.ready;
        controller.addDraftImages([image("one")]);
        await controller.sendDraft().done;
        expect(harness.prompts[0]?.prompt).toEqual([
          { type: "image", mimeType: "image/png", data: "AAAA" },
        ]);
        expect(controller.getSnapshot().draft.images).toEqual([]);
      } finally {
        await controller.destroy();
        await harness.close();
      }
    },
  );

  it.each([1, 2] as const)(
    "recovers only explicit v%s rejections without replacing newer drafts",
    async (protocol) => {
      let reject!: (reason: unknown) => void;
      const beforePromptAck = () =>
        new Promise<void>((_, fail) => {
          reject = fail;
        });
      const harness =
        protocol === 1
          ? createV1Harness({ beforePromptAck })
          : createV2Harness(0, { beforePromptAck });
      const controller = createChat({
        connector: harness.connector,
        protocol,
        session: { cwd: "/workspace" },
      });
      try {
        await controller.ready;
        controller.setDraft("undelivered");
        const turn = controller.sendDraft();
        await vi.waitFor(() => expect(reject).toBeTypeOf("function"));
        controller.setDraft("newer edit");
        reject(new RequestError(-32602, "Invalid prompt"));
        await expect(turn.done).rejects.toMatchObject({
          accepted: false,
          completionUnknown: false,
        });
        const draft = controller.getSnapshot().draft;
        expect(draft.text).toBe("newer edit");
        expect(draft.recoverable).toHaveLength(1);
        controller.recoverDraft(draft.recoverable[0]!.id);
        expect(controller.getSnapshot().draft.text).toBe(
          "newer edit\n\nundelivered",
        );
      } finally {
        await controller.destroy();
        await harness.close();
      }
    },
  );

  it.each([1, 2] as const)(
    "never restores or resends a v%s prompt after an unknown disconnect",
    async (protocol) => {
      let entered = false;
      let release!: () => void;
      const beforePromptAck = () =>
        new Promise<void>((resolve) => {
          entered = true;
          release = resolve;
        });
      const harness =
        protocol === 1
          ? createV1Harness({ beforePromptAck })
          : createV2Harness(0, { beforePromptAck });
      const controller = createChat({
        connector: harness.connector,
        protocol,
        session: { cwd: "/workspace" },
      });
      try {
        await controller.ready;
        controller.setDraft("in transit");
        const turn = controller.sendDraft();
        await vi.waitFor(() => expect(entered).toBe(true));
        await harness.disconnect();
        await expect(turn.done).rejects.toMatchObject({
          accepted: true,
          completionUnknown: true,
        });
        expect(controller.getSnapshot().draft.text).toBe("");
        expect(controller.getSnapshot().draft.recoverable).toEqual([]);
        expect(JSON.stringify(controller.getSnapshot().activities)).toContain(
          "in transit",
        );
        release();
      } finally {
        await controller.destroy();
        await harness.close();
      }
    },
  );
  it.each([1, 2] as const)(
    "keeps drafts on selection and reconnect with ACP v%s",
    async (protocol) => {
      const harness = protocol === 1 ? createV1Harness() : createV2Harness();
      const controller = createChat({
        connector: harness.connector,
        protocol,
        session: { cwd: "/workspace" },
      });
      try {
        await controller.ready;
        const first = controller.getSnapshot().sessionId!;
        controller.setDraft("first\n");
        controller.appendDraft("source_ref: retained");
        expect(controller.getSnapshot().draft.text).toBe(
          "first\n\n\nsource_ref: retained",
        );
        await controller.newSession();
        expect(controller.getSnapshot().draft.text).toBe("");
        controller.setDraft("second");
        await controller.openSession(first);
        const instance = controller.getSnapshot().sessionInstanceId;
        await controller.reconnect();
        expect(controller.getSnapshot().sessionInstanceId).toBe(instance);
        expect(controller.getSnapshot().draft.text).toContain(
          "source_ref: retained",
        );
      } finally {
        await controller.destroy();
        await harness.close();
      }
    },
  );

  it("appends asynchronous results to latest draft but rejects switched owners", async () => {
    const harness = createV1Harness();
    const controller = createChat({
      connector: harness.connector,
      session: { cwd: "/workspace" },
    });
    try {
      await controller.ready;
      let finish!: (text: string) => void;
      const action = {
        id: "reference",
        label: "Reference",
        run: () =>
          new Promise<string>((resolve) => {
            finish = resolve;
          }),
      };
      const pending = controller.runComposerAction(action);
      controller.setDraft("later edit");
      finish("reference");
      expect(await pending).toBe(true);
      expect(controller.getSnapshot().draft.text).toBe(
        "later edit\n\nreference",
      );
      const abandoned = controller.runComposerAction(action);
      const first = controller.getSnapshot().sessionId!;
      await controller.newSession();
      await controller.openSession(first);
      finish("wrong owner");
      expect(await abandoned).toBe(false);
      expect(controller.getSnapshot().draft.text).not.toContain("wrong owner");
    } finally {
      await controller.destroy();
      await harness.close();
    }
  });

  it.each([1, 2] as const)(
    "rejects oversized v%s prompts before turn/transcript mutation",
    async (protocol) => {
      const harness = protocol === 1 ? createV1Harness() : createV2Harness();
      const events: string[] = [];
      const controller = createChat({
        connector: { ...harness.connector, maxMessageBytes: 1024 },
        protocol,
        session: { cwd: "/workspace" },
        onEvent: (event) => events.push(event.type),
      });
      try {
        await controller.ready;
        controller.setDraft("界".repeat(500));
        expect(() => controller.sendDraft()).toThrow(/wire-message/);
        expect(controller.getSnapshot().activities).toEqual([]);
        expect(controller.getSnapshot().draft.text).toBe("界".repeat(500));
        expect(controller.getSnapshot().draft.locked).toBe(false);
        expect(events).not.toContain("turn_started");
        expect(harness.prompts).toEqual([]);
      } finally {
        await controller.destroy();
        await harness.close();
      }
    },
  );

  it("locks local preparation and preserves undelivered draft on context failure", async () => {
    const harness = createV1Harness();
    let reject!: (error: Error) => void;
    const controller = createChat({
      connector: harness.connector,
      session: { cwd: "/workspace" },
      context: {
        getSelection: () => [],
        subscribe: () => () => {},
        resolve: () =>
          new Promise((_, fail) => {
            reject = fail;
          }),
      },
    });
    try {
      await controller.ready;
      controller.setDraft("retained");
      const turn = controller.sendDraft();
      expect(() => controller.setDraft("racing edit")).toThrow(/preparation/);
      reject(new Error("cannot resolve"));
      await expect(turn.done).rejects.toThrow(/Context/);
      expect(controller.getSnapshot().draft).toMatchObject({
        text: "retained",
        locked: false,
      });
      expect(harness.prompts).toEqual([]);
    } finally {
      await controller.destroy();
      await harness.close();
    }
  });

  it("does not interpret paths as commands or remove command arguments", () => {
    const commands = [
      { name: "plan", description: "" },
      { name: "review", description: "" },
    ];
    expect(commandText("/data/trial input", "plan", commands)).toBe(
      "/plan /data/trial input",
    );
    expect(commandText("/review retain body", "plan", commands)).toBe(
      "/plan retain body",
    );
  });

  it("bounds all pending images and makes failed-draft merges atomic", () => {
    const store = new ComposerStore();
    for (let index = 0; index < 4; index++)
      store.set(`${index}`, "", [image(`${index}`, MAX_DRAFT_IMAGE_BYTES)]);
    expect(() => store.set("overflow", "", [image("over")])).toThrow(/32 MiB/);
    store.clear();
    store.set("session", "failed", [image("failed", MAX_DRAFT_IMAGE_BYTES)]);
    const failed = store.lock("session");
    store.dispatched("session");
    store.set("session", "new", [image("new")]);
    store.failed("session", failed);
    expect(store.get("session").recoverable).toHaveLength(1);
    const before = store.get("session");
    expect(() => store.recover("session", failed.id)).toThrow(/8 MiB/);
    expect(store.get("session")).toBe(before);
    store.set("session", "new", []);
    store.recover("session", failed.id);
    expect(store.get("session").text).toBe("new\n\nfailed");
    expect(store.get("session").recoverable).toEqual([]);
  });
});
