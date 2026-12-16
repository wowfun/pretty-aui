import { sliceSurrogatePrefix } from "./buffer.js";
import type { SessionNoticeInput, SessionNoticeItem } from "./store.js";

export const DEFAULT_MAX_NOTICES_PER_SESSION = 64;
export const MAX_NOTICE_TEXT_CHARS = 16_384;

export function appendBoundedNotice(
  notices: SessionNoticeItem[],
  id: string,
  notice: SessionNoticeInput,
  maxNotices = DEFAULT_MAX_NOTICES_PER_SESSION,
): SessionNoticeItem {
  const entry: SessionNoticeItem = {
    id,
    tone: notice.tone,
    text: sliceSurrogatePrefix(notice.text, MAX_NOTICE_TEXT_CHARS),
    ...(notice.turnId !== undefined ? { turnId: notice.turnId } : {}),
    ...(notice.afterItemId !== undefined
      ? { afterItemId: notice.afterItemId }
      : {}),
    ...(notice.kind !== undefined ? { kind: notice.kind } : {}),
    ...(notice.origin !== undefined ? { origin: notice.origin } : {}),
    ...(notice.requestId !== undefined ? { requestId: notice.requestId } : {}),
  };
  notices.push(entry);
  const cap = Math.max(1, maxNotices);
  if (notices.length > cap) {
    notices.splice(0, notices.length - cap);
  }
  return entry;
}

export function filterNoticesForTurn(
  notices: readonly SessionNoticeItem[],
  pinnedTurnId?: string | null,
): readonly SessionNoticeItem[] {
  if (!pinnedTurnId) return notices;
  return notices.filter(
    (notice) => notice.turnId === undefined || notice.turnId === pinnedTurnId,
  );
}
