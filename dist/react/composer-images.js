import { MAX_DRAFT_IMAGE_BYTES, imageBytes } from "../core/composer.js";
let queue = Promise.resolve();
let sequence = 0;
export class ImageInputError extends Error {
    issue;
    constructor(issue) {
        super(`Image validation failed: ${issue}`);
        this.issue = issue;
    }
}
export function createImagePreview(image) {
    const task = queue.then(async () => {
        const bytes = Uint8Array.from(atob(image.data), (char) => char.charCodeAt(0));
        const url = URL.createObjectURL(new Blob([bytes], { type: image.mimeType }));
        const preview = new Image();
        try {
            preview.src = url;
            await preview.decode();
            return url;
        }
        catch (error) {
            URL.revokeObjectURL(url);
            throw error;
        }
        finally {
            preview.src = "";
        }
    });
    queue = task.then(() => undefined, () => undefined);
    return task;
}
/** File IO and browser decoding are serialized across composer instances. */
export function readComposerImages(files, existing) {
    const task = queue
        .then(async () => {
        if (files.length + existing.length > 4)
            throw new ImageInputError("count");
        let remaining = MAX_DRAFT_IMAGE_BYTES - imageBytes(existing);
        const images = [];
        for (const file of files) {
            const encodedSize = 4 * Math.ceil(file.size / 3);
            if (!file.size || encodedSize > remaining)
                throw new ImageInputError("budget");
            const bytes = new Uint8Array(await file.arrayBuffer());
            const mimeType = imageMime(bytes);
            if (!mimeType || (file.type && file.type !== mimeType))
                throw new ImageInputError("type");
            const dimensions = imageDimensions(bytes, mimeType);
            if (dimensions)
                checkDimensions(...dimensions);
            const blob = new Blob([bytes], { type: mimeType });
            await decodeImage(blob);
            let binary = "";
            for (let offset = 0; offset < bytes.length; offset += 0x8000)
                binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
            images.push({
                type: "image",
                id: `image-${++sequence}`,
                name: file.name || "image",
                mimeType,
                data: btoa(binary),
            });
            remaining -= encodedSize;
        }
        return images;
    })
        .catch((error) => {
        throw error instanceof ImageInputError
            ? error
            : new ImageInputError("decode");
    });
    queue = task.then(() => undefined, () => undefined);
    return task;
}
export function imageMime(bytes) {
    const ascii = (start, end) => String.fromCharCode(...bytes.subarray(start, end));
    if ([137, 80, 78, 71, 13, 10, 26, 10].every((value, index) => bytes[index] === value))
        return "image/png";
    if (bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255)
        return "image/jpeg";
    if (["GIF87a", "GIF89a"].includes(ascii(0, 6)))
        return "image/gif";
    if (ascii(0, 4) === "RIFF" && ascii(8, 12) === "WEBP")
        return "image/webp";
    return undefined;
}
function imageDimensions(bytes, mime) {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    if (mime === "image/png" && bytes.length >= 24)
        return [view.getUint32(16), view.getUint32(20)];
    if (mime === "image/gif" && bytes.length >= 10)
        return [view.getUint16(6, true), view.getUint16(8, true)];
    if (mime === "image/jpeg") {
        for (let at = 2; at + 9 < bytes.length;) {
            if (bytes[at] !== 255)
                break;
            const marker = bytes[at + 1];
            if (marker === 255) {
                at++;
                continue;
            }
            const size = view.getUint16(at + 2);
            if (size < 2)
                break;
            if ([
                0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd,
                0xce, 0xcf,
            ].includes(marker))
                return [view.getUint16(at + 7), view.getUint16(at + 5)];
            at += size + 2;
        }
    }
    if (mime === "image/webp" && bytes.length >= 30) {
        const chunk = String.fromCharCode(...bytes.subarray(12, 16));
        const u24 = (at) => bytes[at] | (bytes[at + 1] << 8) | (bytes[at + 2] << 16);
        if (chunk === "VP8X")
            return [1 + u24(24), 1 + u24(27)];
        if (chunk === "VP8 ")
            return [
                view.getUint16(26, true) & 0x3fff,
                view.getUint16(28, true) & 0x3fff,
            ];
        if (chunk === "VP8L") {
            const bits = view.getUint32(21, true);
            return [1 + (bits & 0x3fff), 1 + ((bits >>> 14) & 0x3fff)];
        }
    }
    return undefined;
}
export function checkDimensions(width, height) {
    if (width <= 0 ||
        height <= 0 ||
        width > 8000 ||
        height > 8000 ||
        width * height > 16_000_000)
        throw new ImageInputError("dimensions");
}
async function decodeImage(blob) {
    if (typeof createImageBitmap === "function") {
        const bitmap = await createImageBitmap(blob);
        try {
            checkDimensions(bitmap.width, bitmap.height);
        }
        finally {
            bitmap.close();
        }
        return;
    }
    const url = URL.createObjectURL(blob);
    const preview = new Image();
    try {
        preview.src = url;
        await preview.decode();
        checkDimensions(preview.naturalWidth, preview.naturalHeight);
    }
    finally {
        preview.src = "";
        URL.revokeObjectURL(url);
    }
}
//# sourceMappingURL=composer-images.js.map