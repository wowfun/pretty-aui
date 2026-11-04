import type { AuthMethod, ChatActivity, ChatCommand, ChatConfigOption, ChatNoticeActivity, ContentBlock, SessionPage, UsageInfo } from "../types.js";
export declare const MAX_CONTENT_TEXT: number;
export declare const MAX_MEDIA_BASE64: number;
export declare function isRecord(value: unknown): value is Record<string, unknown>;
export declare function asString(value: unknown, maxLength?: number): string | undefined;
export declare function asHttpUrl(value: unknown): string | undefined;
export declare function asRecordArray(value: unknown, maxItems?: number): Record<string, unknown>[];
export declare function normalizeContent(value: unknown): ContentBlock[];
export declare function boundedRecord(value: unknown): Readonly<Record<string, unknown>> | undefined;
export declare function normalizeAuthMethods(value: unknown): AuthMethod[];
export declare function normalizeCommands(value: unknown): ChatCommand[];
export declare function normalizeConfigOptions(value: unknown): ChatConfigOption[];
export declare function normalizeModes(value: unknown): ChatConfigOption[];
export declare function normalizeSessions(value: unknown): SessionPage;
export declare function normalizeUsage(value: unknown): UsageInfo | undefined;
export interface ReducerEffect {
    readonly state?: string | undefined;
    readonly stopReason?: string | undefined;
    readonly commands?: readonly ChatCommand[] | undefined;
    readonly configOptions?: readonly ChatConfigOption[] | undefined;
    readonly sessionTitle?: string | null | undefined;
    readonly usage?: UsageInfo | undefined;
    readonly unsupported?: string | undefined;
    readonly diagnostics?: readonly {
        readonly code: string;
        readonly message: string;
    }[] | undefined;
}
export declare class TimelineStore {
    #private;
    get imageRevision(): number;
    get activities(): readonly ChatActivity[];
    imagePayloads(): {
        readonly activityId: string;
        readonly bytes: number;
        readonly protected: boolean;
    }[];
    evictImages(activityId: string): void;
    reset(): void;
    beginTurn(): void;
    addNotice(activity: ChatNoticeActivity): void;
    addUserMessage(content: readonly ContentBlock[], pending: boolean, timestamp?: number): string;
    markFinalAnswer(timestamp?: number, replayCompleted?: boolean): void;
    finishTurn(finalAnswerTimestamp?: number): void;
    finalizeReplay(): ReducerEffect;
    markUserAccepted(contextItems?: readonly {
        readonly id: string;
        readonly label: string;
        readonly content: readonly ContentBlock[];
    }[]): void;
    reduce(update: unknown, protocol: 1 | 2): ReducerEffect;
}
//# sourceMappingURL=normalize.d.ts.map