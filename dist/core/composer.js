import { PrettyAuiError } from "./errors.js";
import { MAX_MEDIA_BASE64, MAX_CONTENT_TEXT } from "./protocol/normalize.js";
export const MAX_DRAFT_IMAGE_BYTES = 8 * 1024 * 1024;
export const MAX_PENDING_IMAGE_BYTES = 32 * 1024 * 1024;
export const MAX_HISTORY_IMAGE_BYTES = 64 * 1024 * 1024;
export const EMPTY_DRAFT = Object.freeze({
    text: "",
    images: Object.freeze([]),
    revision: 0,
    locked: false,
    recoverable: Object.freeze([]),
});
export function appendText(current, addition) {
    return addition
        ? current
            ? `${current}\n\n${addition}`
            : addition
        : current;
}
export function commandText(text, name, commands) {
    if (!commands.some((command) => command.name === name))
        throw invalid("Unknown Agent command");
    const leading = /^\/([^\s]+)(\s|$)/.exec(text);
    const body = leading && commands.some((command) => command.name === leading[1])
        ? text.slice(leading[0].length)
        : text;
    return `/${name} ${body}`;
}
export function imageBytes(images) {
    return images.reduce((sum, image) => sum + image.data.length, 0);
}
export function validateDraft(text, images) {
    if (text.length > MAX_CONTENT_TEXT)
        throw invalid("Draft text exceeds 1 MiB");
    if (images.length > 4 || imageBytes(images) > MAX_DRAFT_IMAGE_BYTES)
        throw invalid("A message allows four images and 8 MiB of base64 data");
    const ids = new Set();
    for (const image of images) {
        if (!image.id ||
            ids.has(image.id) ||
            image.type !== "image" ||
            !/^image\/(png|jpeg|webp|gif)$/.test(image.mimeType) ||
            !image.data ||
            image.data.length > MAX_MEDIA_BASE64 ||
            image.data.length % 4 ||
            !/^[A-Za-z0-9+/]*={0,2}$/.test(image.data))
            throw invalid("Invalid draft image");
        ids.add(image.id);
    }
}
/** One controller owns this in-memory store; keys are record incarnations. */
export class ComposerStore {
    #drafts = new Map();
    #inflight = new Map();
    #validatedImages = new WeakSet([
        EMPTY_DRAFT.images,
    ]);
    #ownImages(images) {
        if (this.#validatedImages.has(images))
            return images;
        const owned = Object.freeze(images.map((image) => Object.freeze({ ...image })));
        validateDraft("", owned);
        this.#validatedImages.add(owned);
        return owned;
    }
    get(key) {
        return this.#drafts.get(key) ?? EMPTY_DRAFT;
    }
    set(key, text, images = this.get(key).images) {
        const old = this.get(key);
        if (old.locked)
            throw invalid("Wait for local submission preparation");
        this.#replace(key, {
            ...old,
            text,
            images,
            revision: old.revision + 1,
        });
    }
    #replace(key, draft) {
        if (draft.text.length > MAX_CONTENT_TEXT)
            throw invalid("Draft text exceeds 1 MiB");
        draft = { ...draft, images: this.#ownImages(draft.images) };
        let bytes = imageBytes(draft.images) +
            draft.recoverable.reduce((sum, item) => sum + imageBytes(item.images), 0);
        for (const [other, value] of this.#drafts)
            if (other !== key)
                bytes +=
                    imageBytes(value.images) +
                        value.recoverable.reduce((sum, item) => sum + imageBytes(item.images), 0);
        for (const value of this.#inflight.values())
            bytes += imageBytes(value.images);
        if (bytes > MAX_PENDING_IMAGE_BYTES)
            throw invalid("Pending and recoverable images exceed 32 MiB");
        this.#drafts.set(key, Object.freeze(draft));
    }
    lock(key) {
        const draft = this.get(key);
        if (this.#inflight.has(key))
            throw invalid("A submission is already in flight");
        if (draft.locked)
            throw invalid("A draft is already being prepared");
        this.#replace(key, { ...draft, locked: true });
        return {
            id: `${key}:${draft.revision}`,
            text: draft.text,
            images: draft.images,
        };
    }
    unlock(key) {
        this.#drafts.set(key, { ...this.get(key), locked: false });
    }
    dispatched(key) {
        const draft = this.get(key);
        if (!draft.locked || this.#inflight.has(key))
            throw invalid("No prepared submission is available");
        this.#inflight.set(key, {
            id: `${key}:${draft.revision}`,
            text: draft.text,
            images: draft.images,
        });
        this.#drafts.set(key, {
            ...draft,
            text: "",
            images: EMPTY_DRAFT.images,
            locked: false,
            revision: draft.revision + 1,
        });
    }
    failed(key, submission) {
        const inflight = this.#inflight.get(key);
        if (inflight && inflight.id !== submission.id)
            throw invalid("Stale submission failure");
        this.#inflight.delete(key);
        const draft = this.get(key);
        if (draft.locked) {
            this.unlock(key);
            return;
        }
        if (!draft.text && !draft.images.length)
            this.#replace(key, {
                ...draft,
                text: submission.text,
                images: submission.images,
                revision: draft.revision + 1,
            });
        else
            this.#replace(key, {
                ...draft,
                recoverable: [...draft.recoverable, submission],
            });
    }
    recover(key, id) {
        const draft = this.get(key);
        if (draft.locked)
            throw invalid("Wait for local submission preparation");
        const failed = draft.recoverable.find((item) => item.id === id);
        if (!failed)
            throw invalid("Failed submission is unavailable");
        this.#replace(key, {
            ...draft,
            text: appendText(draft.text, failed.text),
            images: [...draft.images, ...failed.images],
            recoverable: draft.recoverable.filter((item) => item !== failed),
            revision: draft.revision + 1,
        });
    }
    settled(key) {
        this.#inflight.delete(key);
    }
    delete(key) {
        this.#drafts.delete(key);
        this.#inflight.delete(key);
    }
    clear() {
        this.#drafts.clear();
        this.#inflight.clear();
    }
}
function invalid(message) {
    return new PrettyAuiError("INVALID_CONFIGURATION", message, {
        phase: "composer",
    });
}
//# sourceMappingURL=composer.js.map