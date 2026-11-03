import { useEffect, useState } from "react";
import type { ComposerImage } from "../core/types.js";
import type { ChatLabels } from "../presentation.js";
import { createImagePreview } from "./composer-images.js";

export function ComposerImages({
  images,
  sessionInstanceId,
  disabled,
  remove,
  labels,
}: {
  images: readonly ComposerImage[];
  sessionInstanceId: string | undefined;
  disabled: boolean;
  remove: (id: string) => void;
  labels: ChatLabels;
}) {
  const [previews, setPreviews] = useState<ReadonlyMap<string, string>>(
    new Map(),
  );
  useEffect(() => {
    let alive = true;
    const urls = new Map<string, string>();
    setPreviews(new Map());
    void (async () => {
      for (const image of images) {
        if (!alive) break;
        try {
          const url = await createImagePreview(image);
          if (!alive) {
            URL.revokeObjectURL(url);
            break;
          }
          urls.set(image.id, url);
          setPreviews(new Map(urls));
        } catch {
          /* The original payload remains available when a preview fails. */
        }
      }
    })();
    return () => {
      alive = false;
      for (const url of urls.values()) URL.revokeObjectURL(url);
    };
  }, [images, sessionInstanceId]);
  return (
    <>
      {images.map((image) => (
        <span key={image.id} className="paui-context-chip">
          {previews.get(image.id) && (
            <img src={previews.get(image.id)} alt={image.name} />
          )}
          <span>{image.name}</span>
          <button
            type="button"
            disabled={disabled}
            aria-label={labels.removeImage(image.name)}
            onClick={() => remove(image.id)}
          >
            ×
          </button>
        </span>
      ))}
    </>
  );
}
