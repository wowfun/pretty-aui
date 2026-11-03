import { Fragment as _Fragment, jsx as _jsx, jsxs as _jsxs } from "react/jsx-runtime";
import { useEffect, useState } from "react";
import { createImagePreview } from "./composer-images.js";
export function ComposerImages({ images, sessionInstanceId, disabled, remove, labels, }) {
    const [previews, setPreviews] = useState(new Map());
    useEffect(() => {
        let alive = true;
        const urls = new Map();
        setPreviews(new Map());
        void (async () => {
            for (const image of images) {
                if (!alive)
                    break;
                try {
                    const url = await createImagePreview(image);
                    if (!alive) {
                        URL.revokeObjectURL(url);
                        break;
                    }
                    urls.set(image.id, url);
                    setPreviews(new Map(urls));
                }
                catch {
                    /* The original payload remains available when a preview fails. */
                }
            }
        })();
        return () => {
            alive = false;
            for (const url of urls.values())
                URL.revokeObjectURL(url);
        };
    }, [images, sessionInstanceId]);
    return (_jsx(_Fragment, { children: images.map((image) => (_jsxs("span", { className: "paui-context-chip", children: [previews.get(image.id) && (_jsx("img", { src: previews.get(image.id), alt: image.name })), _jsx("span", { children: image.name }), _jsx("button", { type: "button", disabled: disabled, "aria-label": labels.removeImage(image.name), onClick: () => remove(image.id), children: "\u00D7" })] }, image.id))) }));
}
//# sourceMappingURL=ComposerImages.js.map