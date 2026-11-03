import {
  checkDimensions,
  imageMime,
  readComposerImages,
} from "../../src/react/composer-images.js";
import { MAX_DRAFT_IMAGE_BYTES } from "../../src/core/composer.js";

const png = Uint8Array.from([
  137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82, 0, 0, 0, 1, 0,
  0, 0, 1,
]);
const file = (bytes: Uint8Array, type = "image/png") =>
  ({
    size: bytes.length,
    name: "original.png",
    type,
    arrayBuffer: async () => bytes.buffer,
  }) as File;

afterEach(() => vi.unstubAllGlobals());

it("preserves the exact original image bytes and closes decoded previews", async () => {
  const close = vi.fn();
  vi.stubGlobal(
    "createImageBitmap",
    vi.fn(async () => ({ width: 1, height: 1, close })),
  );
  const images = await readComposerImages([file(png)], []);
  expect(atob(images[0]!.data)).toBe(String.fromCharCode(...png));
  expect(close).toHaveBeenCalledOnce();
});

it("rejects MIME mismatch, unsupported files, count and total encoded budget before decoding", async () => {
  const decode = vi.fn();
  vi.stubGlobal("createImageBitmap", decode);
  await expect(
    readComposerImages([file(png, "image/jpeg")], []),
  ).rejects.toMatchObject({ issue: "type" });
  await expect(
    readComposerImages([file(new Uint8Array([1, 2, 3]), "text/plain")], []),
  ).rejects.toMatchObject({ issue: "type" });
  await expect(
    readComposerImages(Array(5).fill(file(png)), []),
  ).rejects.toMatchObject({ issue: "count" });
  await expect(
    readComposerImages(
      [
        {
          size: MAX_DRAFT_IMAGE_BYTES,
          arrayBuffer: vi.fn(),
        } as unknown as File,
      ],
      [],
    ),
  ).rejects.toMatchObject({ issue: "budget" });
  expect(decode).not.toHaveBeenCalled();
});

it("checks dimensions before decoding and refuses decode failures", async () => {
  expect(() => checkDimensions(8001, 1)).toThrow(/dimensions/);
  expect(() => checkDimensions(5000, 5000)).toThrow(/dimensions/);
  checkDimensions(4000, 4000);
  const bytes = png.slice();
  new DataView(bytes.buffer).setUint32(16, 9000);
  const decode = vi.fn();
  vi.stubGlobal("createImageBitmap", decode);
  await expect(readComposerImages([file(bytes)], [])).rejects.toMatchObject({
    issue: "dimensions",
  });
  expect(decode).not.toHaveBeenCalled();
  decode.mockRejectedValue(new Error("undecodable"));
  await expect(readComposerImages([file(png)], [])).rejects.toMatchObject({
    issue: "decode",
  });
});

it("recognizes only supported signatures", () => {
  const bytes = (s: string) => Uint8Array.from(s, (c) => c.charCodeAt(0));
  expect(imageMime(bytes("GIF89a..."))).toBe("image/gif");
  expect(imageMime(bytes("RIFF1234WEBP"))).toBe("image/webp");
  expect(imageMime(Uint8Array.from([255, 216, 255]))).toBe("image/jpeg");
  expect(imageMime(bytes("<svg/>"))).toBeUndefined();
});
