import {
  bindHeadingOutline,
  type HeadingOutlineHandle,
  type HeadingOutlineOptions,
} from "@pretty-aui/wikilink/outline";

export type { HeadingOutlineHandle, HeadingOutlineOptions };

export function mountOutline(
  options?: HeadingOutlineOptions,
): HeadingOutlineHandle {
  return bindHeadingOutline(options);
}
