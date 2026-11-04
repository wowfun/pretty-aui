import { Fragment as _Fragment, jsx as _jsx, jsxs as _jsxs } from "react/jsx-runtime";
import { ModelMenu } from "./ModelMenu.js";
import { ComposerImages } from "./ComposerImages.js";
import { EMPTY_DRAFT, MAX_DRAFT_IMAGE_BYTES, imageBytes, } from "../core/composer.js";
import { ComposerMenu, fitComposerPanel, moveMenuFocus, } from "./ComposerMenu.js";
import { ImageInputError, readComposerImages } from "./composer-images.js";
import DOMPurify from "isomorphic-dompurify";
import { Marked, Renderer } from "marked";
import { Component, createContext, memo, useCallback, useContext, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, } from "react";
import { createChat } from "../core/chat-controller.js";
import { defaultLabels } from "./types.js";
import { MessageActions } from "./MessageActions.js";
import { BuiltInToolBody } from "./ToolBlocks.js";
import { formatToolValue } from "./tool-block-model.js";
const ChatContext = createContext(undefined);
const controllerKeys = new WeakMap();
let controllerKeyCounter = 0;
const CONNECTING_SNAPSHOT = {
    draft: EMPTY_DRAFT,
    promptCapabilities: { image: false, audio: false, embeddedContext: false },
    phase: "connecting",
    loadedSessions: [],
    sessionTrail: [],
    historyGap: false,
    activities: [],
    configOptions: [],
    commands: [],
    contextSelection: {
        items: [],
        canAdd: false,
        canRemove: false,
        busy: false,
    },
    interactions: [],
    authMethods: [],
    capabilities: {
        listSessions: false,
        loadSession: false,
        resumeSession: false,
        closeSession: false,
        deleteSession: false,
    },
};
const CONNECTING_CONTROLLER = {
    setDraft() { },
    appendDraft() { },
    addDraftImages() { },
    removeDraftImage() { },
    selectCommand() { },
    recoverDraft() { },
    refreshComposerActions() { },
    getComposerActions: () => [],
    async runComposerAction() {
        return false;
    },
    sendDraft() {
        throw new Error("The chat session is still connecting");
    },
    ready: new Promise(() => undefined),
    getSnapshot: () => CONNECTING_SNAPSHOT,
    subscribe: () => () => undefined,
    appendNotice: () => false,
    send() {
        throw new Error("The chat session is still connecting");
    },
    async cancel() { },
    async addContext() { },
    async removeContext() { },
    async reconnect() { },
    async newSession() { },
    async listSessions() {
        return { sessions: [] };
    },
    async openSession() { },
    async openChildSession() { },
    async openAncestorSession() { },
    async closeSession() { },
    async deleteSession() { },
    async setConfigOption() { },
    async authenticate() { },
    async logout() { },
    respondPermission: () => false,
    respondElicitation: () => false,
    async destroy() { },
};
function useChatContext(macro) {
    const value = useContext(ChatContext);
    if (!value) {
        throw new Error(`pretty-aui: ${macro} must be rendered inside a ChatRoot.`);
    }
    return value;
}
/**
 * Renders the normalized chat timeline and ACP interactions.
 *
 * A controller created from `options` is destroyed on unmount. A controller
 * passed through `controller` remains owned by the caller.
 */
export function Chat(props) {
    return (_jsxs(ChatRoot, { ...props, children: [_jsx(ChatHeader, {}), _jsx(ChatTranscript, {}), _jsx(ChatInteractions, {}), _jsx(ChatComposer, {})] }));
}
/** Owns or borrows one controller and provides one snapshot subscription. */
export function ChatRoot(props) {
    if ("controller" in props) {
        const { controller, ...presentation } = props;
        return (_jsx(SubscribedChatRoot, { ...presentation, controller: controller }, controllerKey(controller)));
    }
    const { options, ...presentation } = props;
    return _jsx(OwnedChatRoot, { ...presentation, options: options });
}
function OwnedChatRoot(props) {
    const { options, ...presentation } = props;
    const immutableOptions = useRef(options);
    const [controller, setController] = useState();
    useEffect(() => {
        const ownedController = createChat(immutableOptions.current);
        setController(ownedController);
        return () => {
            void ownedController.destroy();
        };
    }, []);
    if (!controller) {
        return (_jsx(SubscribedChatRoot, { ...presentation, controller: CONNECTING_CONTROLLER }, "connecting"));
    }
    return (_jsx(SubscribedChatRoot, { ...presentation, controller: controller }, controllerKey(controller)));
}
function SubscribedChatRoot(props) {
    const { controller } = props;
    const snapshot = useSyncExternalStore(useCallback((listener) => subscribeOnAnimationFrame(controller, listener), [controller]), useCallback(() => controller.getSnapshot(), [controller]), useCallback(() => controller.getSnapshot(), [controller]));
    const labels = useMemo(() => ({ ...defaultLabels, ...props.labels }), [props.labels]);
    const id = useId().replaceAll(":", "");
    const [actionError, setActionError] = useState();
    const runAction = useCallback((operation) => {
        setActionError(undefined);
        void operation().catch((reason) => {
            setActionError(reason instanceof Error ? reason.message : String(reason));
        });
    }, []);
    const colorScheme = props.colorScheme ?? "system";
    const surface = props.surface ?? "inline";
    const value = useMemo(() => ({
        controller,
        snapshot,
        labels,
        sessionOrganization: props.sessionOrganization,
        toolActivityRenderer: props.toolActivityRenderer,
        actionError,
        runAction,
        ids: {
            instance: `paui-${id}`,
            sessionsTitle: `paui-${id}-sessions-title`,
        },
    }), [
        actionError,
        controller,
        id,
        labels,
        props.sessionOrganization,
        props.toolActivityRenderer,
        runAction,
        snapshot,
    ]);
    return (_jsx("section", { className: ["pretty-aui", props.className].filter(Boolean).join(" "), "data-pretty-aui-slot": "root", "data-surface": surface, "data-scheme": colorScheme, "data-phase": snapshot.phase, style: props.style, "aria-label": snapshot.agentName ?? labels.assistantName, children: _jsx(ChatContext.Provider, { value: value, children: props.children }) }));
}
const SESSION_DATE_FORMAT = new Intl.DateTimeFormat(undefined, {
    dateStyle: "long",
    timeStyle: "medium",
});
const EMPTY_DECORATIONS = new Map();
function applyDecoration(rows, id, row) {
    if (row)
        rows.set(id, row);
    else
        rows.delete(id);
}
/** Renders session identity, protocol state, new-session, and history actions. */
export function ChatHeader() {
    const { controller, snapshot, labels, runAction, sessionOrganization } = useChatContext("ChatHeader");
    const [sessionsOpen, setSessionsOpen] = useState(false);
    const [organization, setOrganization] = useState();
    const pendingRead = useRef(null);
    const cached = organization?.adapter === sessionOrganization ? organization : undefined;
    const decorations = cached?.rows ?? EMPTY_DECORATIONS;
    const refreshOrganization = useCallback(async () => {
        if (!sessionOrganization ||
            pendingRead.current?.adapter === sessionOrganization)
            return;
        const read = {
            adapter: sessionOrganization,
            writes: new Map(),
        };
        pendingRead.current = read;
        try {
            const rows = await read.adapter.list();
            if (pendingRead.current !== read)
                return;
            const next = new Map(rows.map((row) => [row.sessionId, row]));
            // A slow list response can arrive after a successful local edit.
            for (const [id, row] of read.writes)
                applyDecoration(next, id, row);
            setOrganization({ adapter: read.adapter, rows: next });
        }
        catch (reason) {
            if (pendingRead.current !== read)
                return;
            setOrganization((previous) => ({
                adapter: read.adapter,
                rows: previous?.adapter === read.adapter ? previous.rows : undefined,
                error: reason instanceof Error ? reason.message : String(reason),
            }));
        }
        finally {
            if (pendingRead.current === read)
                pendingRead.current = null;
        }
    }, [sessionOrganization]);
    useEffect(() => {
        void refreshOrganization();
        return () => {
            pendingRead.current = null;
        };
    }, [refreshOrganization]);
    const updateDecoration = cached?.rows
        ? async (session, changes) => {
            const row = await cached.adapter.patch(session, changes);
            const read = pendingRead.current;
            if (read?.adapter === cached.adapter)
                read.writes.set(session.sessionId, row);
            setOrganization((previous) => {
                if (!previous?.rows || previous.adapter !== cached.adapter)
                    return previous;
                const rows = new Map(previous.rows);
                applyDecoration(rows, session.sessionId, row);
                return { ...previous, rows };
            });
        }
        : undefined;
    const currentTitle = decorations.get(snapshot.sessionId ?? "")?.alias ||
        (snapshot.sessionTitle ?? labels.sessionUntitled);
    const parent = snapshot.sessionTrail.at(-1);
    const canCreateSession = snapshot.protocolVersion !== undefined &&
        snapshot.phase !== "connecting" &&
        snapshot.phase !== "auth_required" &&
        snapshot.phase !== "closed" &&
        snapshot.loadedSessions.length < 16;
    return (_jsxs(_Fragment, { children: [_jsxs("header", { className: "paui-header", "data-pretty-aui-slot": "header", children: [_jsxs("div", { className: `paui-identity${parent ? " paui-identity--child" : ""}`, children: [_jsx("span", { className: "paui-presence", "data-phase": snapshot.phase, "aria-hidden": "true" }), parent ? (_jsxs("div", { className: "paui-lineage", "data-depth": snapshot.sessionTrail.length, children: [_jsx("button", { className: "paui-lineage__back", type: "button", disabled: snapshot.phase !== "idle", "aria-label": labels.backToSession(parent.title ?? parent.sessionId), onClick: () => runAction(() => controller.openAncestorSession(parent.sessionId)), children: _jsx(BackIcon, {}) }), _jsxs("div", { className: "paui-lineage__titles", children: [snapshot.sessionTrail.map((ancestor) => {
                                                const title = ancestor.title ?? ancestor.sessionId;
                                                return (_jsxs("span", { className: "paui-lineage__ancestor", children: [_jsx("button", { type: "button", disabled: snapshot.phase !== "idle", onClick: () => runAction(() => controller.openAncestorSession(ancestor.sessionId)), children: title }), _jsx("span", { "aria-hidden": "true", children: "/" })] }, ancestor.sessionId));
                                            }), _jsx("strong", { children: currentTitle })] }), _jsx("span", { className: "paui-protocol", children: snapshot.protocolVersion
                                            ? `ACP v${snapshot.protocolVersion}`
                                            : snapshot.phase })] })) : (_jsxs("div", { children: [_jsx("strong", { children: currentTitle }), _jsx("span", { className: "paui-protocol", children: snapshot.protocolVersion
                                            ? `ACP v${snapshot.protocolVersion}`
                                            : snapshot.phase })] }))] }), _jsxs("div", { className: "paui-header__actions", children: [snapshot.usage ? (_jsx("span", { className: "paui-usage", children: labels.usage(snapshot.usage.used, snapshot.usage.size) })) : null, snapshot.capabilities.listSessions ||
                                sessionOrganization ||
                                snapshot.loadedSessions.length > 1 ? (_jsxs("button", { className: "paui-icon-button", type: "button", onClick: () => {
                                    setSessionsOpen(true);
                                    void refreshOrganization();
                                }, children: [_jsx(HistoryIcon, {}), _jsx("span", { className: "paui-sr-only", children: labels.sessions })] })) : null, _jsxs("button", { className: "paui-icon-button", type: "button", disabled: !canCreateSession, onClick: () => runAction(() => controller.newSession()), children: [_jsx(NewChatIcon, {}), _jsx("span", { className: "paui-sr-only", children: labels.newChat })] })] })] }), sessionsOpen ? (_jsx(SessionDrawer, { controller: controller, snapshot: snapshot, labels: labels, decorations: decorations, organizationError: cached?.error, updateDecoration: updateDecoration, onClose: () => setSessionsOpen(false) })) : null] }));
}
/** Renders normalized conversation history and owns transcript scrolling. */
export function ChatTranscript() {
    const { snapshot, labels, toolActivityRenderer } = useChatContext("ChatTranscript");
    const scrollerRef = useRef(null);
    const contentRef = useRef(null);
    const pinnedRef = useRef(true);
    const lastScrollTopRef = useRef(0);
    const sessionKey = sessionCacheKey(snapshot);
    const sessionRef = useRef(sessionKey);
    const sessionScrollRef = useRef(new Map());
    const [pinned, setPinned] = useState(true);
    const scrollToBottom = useCallback((behavior = "auto") => {
        const scroller = scrollerRef.current;
        if (!scroller)
            return;
        if (typeof scroller.scrollTo === "function") {
            scroller.scrollTo({ top: scroller.scrollHeight, behavior });
        }
        else {
            scroller.scrollTop = scroller.scrollHeight;
        }
        lastScrollTopRef.current = scroller.scrollTop;
        pinnedRef.current = true;
        setPinned(true);
    }, []);
    const updatePinned = useCallback(() => {
        const scroller = scrollerRef.current;
        if (!scroller)
            return;
        const distance = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight;
        const movedUp = scroller.scrollTop < lastScrollTopRef.current - 1;
        const next = distance <= 24 ? true : movedUp ? false : pinnedRef.current;
        lastScrollTopRef.current = scroller.scrollTop;
        pinnedRef.current = next;
        sessionScrollRef.current.set(sessionKey, {
            top: scroller.scrollTop,
            pinned: next,
        });
        setPinned(next);
    }, [sessionKey]);
    useLayoutEffect(() => {
        const previousSessionKey = sessionRef.current;
        if (previousSessionKey === sessionKey)
            return;
        const scroller = scrollerRef.current;
        if (!scroller)
            return;
        sessionScrollRef.current.set(previousSessionKey, {
            top: scroller.scrollTop,
            pinned: pinnedRef.current,
        });
        sessionRef.current = sessionKey;
        const restored = sessionScrollRef.current.get(sessionKey);
        if (restored) {
            scroller.scrollTop = restored.top;
            lastScrollTopRef.current = restored.top;
            pinnedRef.current = restored.pinned;
            setPinned(restored.pinned);
        }
        else {
            scrollToBottom();
        }
    }, [scrollToBottom, sessionKey]);
    useLayoutEffect(() => {
        if (pinnedRef.current)
            scrollToBottom();
    }, [scrollToBottom, snapshot.activities, snapshot.historyGap]);
    useEffect(() => {
        const content = contentRef.current;
        if (!content || typeof ResizeObserver === "undefined")
            return;
        const observer = new ResizeObserver(() => {
            if (pinnedRef.current)
                scrollToBottom();
        });
        observer.observe(content);
        if (scrollerRef.current)
            observer.observe(scrollerRef.current);
        return () => observer.disconnect();
    }, [scrollToBottom]);
    const turns = useMemo(() => groupTurns(snapshot.activities), [snapshot.activities]);
    const [disclosures, setDisclosures] = useState(() => new Map());
    const saved = disclosures.get(snapshot.sessionId);
    const expandedTurns = saved?.instance === snapshot.sessionInstanceId ? saved?.turns : undefined;
    const toggleTurn = (id) => {
        // Retain only loaded sessions and turns still present, on a user toggle
        // rather than scanning retained disclosures on every streaming update.
        const next = new Map(disclosures);
        for (const session of next.keys()) {
            if (session !== snapshot.sessionId &&
                !snapshot.loadedSessions.some((row) => row.sessionId === session))
                next.delete(session);
        }
        const ids = new Set(turns
            .filter((turn) => expandedTurns?.has(turn.id))
            .map((turn) => turn.id));
        if (ids.has(id))
            ids.delete(id);
        else
            ids.add(id);
        if (ids.size)
            next.set(snapshot.sessionId, {
                instance: snapshot.sessionInstanceId,
                turns: ids,
            });
        else
            next.delete(snapshot.sessionId);
        setDisclosures(next);
    };
    const turnActive = snapshot.phase === "running" ||
        snapshot.phase === "awaiting_user" ||
        snapshot.phase === "cancelling";
    return (_jsxs(_Fragment, { children: [_jsx("main", { ref: scrollerRef, className: "paui-body", "data-pretty-aui-slot": "transcript", tabIndex: 0, onScroll: updatePinned, children: _jsxs("div", { className: "paui-transcript", ref: contentRef, children: [snapshot.historyGap ? (_jsxs("aside", { className: "paui-notice", role: "status", children: [_jsx(InfoIcon, {}), _jsxs("div", { children: [_jsx("strong", { children: labels.historyGapTitle }), _jsx("span", { children: labels.historyGap })] })] })) : null, !snapshot.activities.length ? (_jsxs("div", { className: "paui-empty", children: [_jsx(SparkIcon, {}), _jsx("strong", { children: labels.emptyTitle }), _jsx("p", { children: labels.emptyDescription })] })) : null, turns.map((turn, index) => (_jsx(TurnGroup, { turn: turn, followedByTurn: index < turns.length - 1, labels: labels, expanded: expandedTurns?.has(turn.id) ?? false, onToggle: toggleTurn, toolActivityRenderer: toolActivityRenderer, active: turnActive && index === turns.length - 1 }, sessionKey + turn.id)))] }) }), !pinned ? (_jsx("div", { className: "paui-to-bottom-row", children: _jsx("button", { className: "paui-to-bottom", type: "button", onClick: () => scrollToBottom("smooth"), "aria-label": labels.scrollToLatest, children: _jsx(DownIcon, {}) }) })) : null] }));
}
/** Renders authentication, ACP interactions, and reconnectable errors. */
export function ChatInteractions() {
    const { controller, snapshot, labels, actionError, runAction } = useChatContext("ChatInteractions");
    const interactionsRef = useRef(null);
    const interactionIdentity = snapshot.interactions
        .map((interaction) => interaction.id)
        .join("\u0000");
    useEffect(() => {
        if (!snapshot.interactions.length)
            return;
        const root = interactionsRef.current;
        if (!root)
            return;
        const activeElement = activeElementFor(root);
        if (activeElement && root.contains(activeElement))
            return;
        root.querySelector(FOCUSABLE_SELECTOR)?.focus();
    }, [interactionIdentity, snapshot.interactions.length]);
    return (_jsxs("div", { ref: interactionsRef, className: "paui-interactions", "data-pretty-aui-slot": "interactions", children: [snapshot.phase === "auth_required" ? _jsx(AuthPanel, {}) : null, snapshot.interactions.map((interaction) => interaction.type === "permission" ? (_jsx(PermissionCard, { interaction: interaction, controller: controller, labels: labels }, interaction.id)) : (_jsx(ElicitationCard, { interaction: interaction, controller: controller, labels: labels }, interaction.id))), snapshot.error ? (_jsxs("aside", { className: "paui-error", role: "alert", children: [_jsxs("div", { children: [_jsx("strong", { children: labels.error }), _jsx("span", { children: snapshot.error.message })] }), snapshot.error.retryable ? (_jsx("button", { type: "button", onClick: () => runAction(() => controller.reconnect()), children: labels.retry })) : null] })) : null, actionError && !snapshot.error ? (_jsx("aside", { className: "paui-error", role: "alert", children: _jsxs("div", { children: [_jsx("strong", { children: labels.error }), _jsx("span", { children: actionError })] }) })) : null] }));
}
// Notices keep their own flow rows without breaking the surrounding turn.
function groupTurns(activities) {
    const turns = [];
    let turn;
    for (const activity of activities) {
        const user = activity.type === "message" && activity.role === "user";
        if (user || !turn) {
            turn = { id: activity.id, steps: 0, groups: [] };
            turns.push(turn);
            if (user) {
                turn.user = activity;
                turn.groups.push({ notice: false, activities: [] });
                continue;
            }
        }
        const notice = activity.type === "notice";
        let group = turn.groups.at(-1);
        if (!group || group.notice !== notice) {
            group = { notice, activities: [] };
            turn.groups.push(group);
        }
        group.activities.push(activity);
        if (!notice) {
            turn.steps++;
            turn.last = activity;
            if (activity.type === "message" && activity.role === "assistant")
                turn.answer = activity;
        }
    }
    return turns;
}
function TurnGroup({ turn, followedByTurn, active, labels, toolActivityRenderer, expanded, onToggle, }) {
    const { user, answer } = turn;
    const fold = !active &&
        user &&
        answer &&
        turn.steps > 1 &&
        (answer.replayCompleted ??
            (answer.timestamp !== undefined ||
                (followedByTurn &&
                    user.timestamp === undefined &&
                    turn.last === answer)));
    const seconds = fold && user.timestamp !== undefined && answer.timestamp !== undefined
        ? Math.max(0, Math.floor((answer.timestamp - user.timestamp) / 1000))
        : undefined;
    const row = (activity) => (_jsx(ActivityRow, { activity: activity, labels: labels, toolActivityRenderer: toolActivityRenderer, running: active && activity === turn.last, showMessageActions: !active && activity === answer }, activity.id));
    return (_jsx(_Fragment, { children: turn.groups.map((group, index) => {
            if (group.notice)
                return (_jsx("div", { className: "paui-notice-group", children: group.activities.map(row) }, index));
            const visible = fold && !expanded
                ? group.activities.includes(answer)
                    ? row(answer)
                    : null
                : group.activities.map(row);
            if (index > 0 && !visible)
                return null;
            return (_jsxs("article", { className: "paui-turn", children: [index === 0 && user && (_jsx(MessageView, { message: user, labels: labels, showActions: true })), (group.activities.length > 0 || fold) && (_jsxs("div", { className: "paui-activities", children: [index === 0 && fold && (_jsxs("button", { type: "button", className: "paui-turn-summary", "aria-expanded": expanded, onClick: () => onToggle(turn.id), children: [labels.turnCompleted(seconds), " ", _jsx("span", { "aria-hidden": "true", children: expanded ? "⌃" : "⌄" })] })), visible] }))] }, index));
        }) }));
}
const ActivityRow = memo(function ActivityRow({ activity, labels, toolActivityRenderer, running, showMessageActions, }) {
    return (_jsx("div", { className: "paui-activity", "data-pretty-aui-slot": "activity", "data-kind": activity.type === "message"
            ? activity.role
            : activity.type === "tool" && activity.subagent
                ? "subagent"
                : activity.type, "data-level": activity.type === "notice" ? activity.level : undefined, "data-status": activityStatus(activity), children: _jsx(ActivityView, { activity: activity, labels: labels, toolActivityRenderer: toolActivityRenderer, running: running, showMessageActions: showMessageActions }) }));
});
function ActivityView({ activity, labels, toolActivityRenderer, running, showMessageActions, }) {
    switch (activity.type) {
        case "message":
            return (_jsx(MessageView, { message: activity, labels: labels, running: running, showActions: showMessageActions }));
        case "context":
            return _jsx(ContextActivity, { activity: activity, labels: labels });
        case "notice":
            return (_jsxs("div", { className: "paui-host-notice", role: activity.level === "error" ? "alert" : "status", children: [_jsx("span", { className: "paui-host-notice__icon", "aria-hidden": "true", children: activity.level === "error" ? _jsx(WarningIcon, {}) : _jsx(InfoIcon, {}) }), _jsx("span", { children: activity.text })] }));
        case "tool":
            if (activity.subagent) {
                return (_jsx(SubagentActivity, { tool: activity, labels: labels, renderer: toolActivityRenderer }));
            }
            return (_jsxs("details", { className: "paui-disclosure paui-tool", "data-state": activity.status, children: [_jsxs("summary", { className: "paui-flow-summary", children: [_jsx(DisclosureLeading, { icon: _jsx(ToolKindIcon, { kind: activity.kind }) }), _jsx("span", { className: "paui-flow-title", children: flowTitle(activity.kind, labels.tool) }), _jsx("span", { className: "paui-flow-separator", "aria-hidden": "true" }), _jsx("span", { className: "paui-flow-preview", children: activity.title }), _jsx("span", { className: "paui-sr-only", children: activity.status })] }), _jsx("div", { className: "paui-disclosure__body", children: _jsx(ToolBody, { tool: activity, labels: labels, renderer: toolActivityRenderer }) })] }));
        case "plan":
            return (_jsxs("details", { className: "paui-disclosure paui-plan", open: true, children: [_jsxs("summary", { children: [_jsx(PlanIcon, {}), _jsx("span", { children: labels.plan }), _jsx(StatusBadge, { status: planStatus(activity.entries) })] }), _jsx("ol", { className: "paui-plan__list", children: activity.entries.map((entry, index) => (_jsxs("li", { "data-status": entry.status, children: [_jsx("span", { className: "paui-plan__mark", "aria-hidden": "true" }), _jsx("span", { children: entry.content })] }, `${entry.content}-${index}`))) })] }));
        case "terminal":
            return (_jsxs("details", { className: "paui-disclosure paui-terminal", children: [_jsxs("summary", { children: [_jsx(TerminalIcon, {}), _jsx("span", { children: activity.title }), _jsx(StatusBadge, { status: activity.exited ? "completed" : "in_progress" })] }), _jsx("pre", { children: activity.output })] }));
        case "unsupported":
            return (_jsx("div", { className: "paui-unsupported", children: labels.unsupportedContent(activity.kind) }));
    }
}
function ContextActivity({ activity, labels, }) {
    return (_jsxs("details", { className: "paui-disclosure paui-context-injection", children: [_jsxs("summary", { className: "paui-flow-summary", children: [_jsx(DisclosureLeading, { icon: _jsx(ContextIcon, {}) }), _jsx("span", { className: "paui-flow-title", children: labels.contextInjection }), _jsx("span", { className: "paui-flow-separator", "aria-hidden": "true" }), _jsx("span", { className: "paui-flow-preview", children: activity.label })] }), _jsx("div", { className: "paui-context-injection__body", tabIndex: 0, children: activity.content.map((block, index) => (_jsx(ContextBlockView, { block: block, labels: labels }, `${activity.id}:${index}`))) })] }));
}
function ContextBlockView({ block, labels, }) {
    if (block.type === "text" && typeof block.text === "string") {
        return _jsx(ContextLiteralText, { text: block.text, labels: labels });
    }
    if (block.type === "resource" && isRecord(block.resource)) {
        const resource = block.resource;
        return (_jsxs("section", { className: "paui-context-block", children: [_jsxs("div", { className: "paui-context-meta", children: [_jsx("span", { children: String(resource.uri ?? labels.resource) }), typeof resource.mimeType === "string" ? (_jsx("span", { children: resource.mimeType })) : null] }), typeof resource.text === "string" ? (_jsx(ContextLiteralText, { text: resource.text, labels: labels })) : typeof resource.blob === "string" ? (_jsx("span", { className: "paui-muted", children: `Binary resource · ${resource.blob.length.toLocaleString()} base64 characters` })) : null] }));
    }
    if (block.type === "resource_link" && typeof block.uri === "string") {
        const title = typeof block.title === "string"
            ? block.title
            : typeof block.name === "string"
                ? block.name
                : labels.resource;
        const mimeType = typeof block.mimeType === "string" ? block.mimeType : undefined;
        const description = typeof block.description === "string" ? block.description : undefined;
        return (_jsxs("section", { className: "paui-context-block", children: [_jsxs("div", { className: "paui-context-meta", children: [_jsx("span", { children: title }), mimeType ? _jsx("span", { children: mimeType }) : null] }), _jsx("span", { className: "paui-context-identifier", children: block.uri }), description ? _jsx("span", { children: description }) : null] }));
    }
    if ((block.type === "image" || block.type === "audio") &&
        typeof block.mimeType === "string" &&
        typeof block.data === "string") {
        return (_jsx("span", { className: "paui-context-meta", children: `${flowTitle(block.type, block.type)} · ${block.mimeType} · ${block.data.length.toLocaleString()} base64 characters` }));
    }
    return _jsx(ContextLiteralText, { text: formatToolValue(block), labels: labels });
}
function ContextLiteralText({ text, labels, }) {
    const bounded = boundContextText(text);
    return (_jsxs(_Fragment, { children: [_jsx("pre", { className: "paui-context-text", children: bounded.text }), bounded.truncated ? (_jsx("span", { className: "paui-context-truncated", children: labels.contextTruncated(text.length) })) : null] }));
}
function boundContextText(text) {
    if (text.length <= 20_000)
        return { text, truncated: false };
    let end = 20_000;
    const last = text.charCodeAt(end - 1);
    if (last >= 0xd800 && last <= 0xdbff)
        end -= 1;
    return { text: text.slice(0, end), truncated: true };
}
function SubagentActivity({ tool, labels, renderer, }) {
    const { controller, snapshot, runAction } = useChatContext("ChatTranscript");
    const subagent = tool.subagent;
    const running = tool.status === "pending" || tool.status === "in_progress";
    const observed = useObservedDuration(tool.id, running);
    const status = subagentStatus(tool, labels);
    const canOpen = snapshot.capabilities.loadSession || snapshot.capabilities.resumeSession;
    return (_jsxs("div", { className: "paui-subagent-row", children: [_jsxs("details", { className: "paui-disclosure paui-subagent", "data-state": tool.status, "data-running": running || undefined, children: [_jsxs("summary", { className: "paui-flow-summary", children: [_jsx(DisclosureLeading, { icon: _jsx(AgentIcon, {}) }), _jsx("span", { className: "paui-flow-title", children: labels.agentName(subagent.agent) }), subagent.description ? (_jsxs(_Fragment, { children: [_jsx("span", { className: "paui-flow-separator", "aria-hidden": "true" }), _jsx("span", { className: "paui-flow-preview", children: subagent.description })] })) : null, _jsxs("span", { className: "paui-subagent-status", "data-status": tool.status, children: [running ? (_jsxs("span", { className: "paui-subagent-status__ongoing", children: [_jsx("span", { className: "paui-subagent-status__spinner", "aria-hidden": "true" }), _jsx("span", { children: labels.agentOngoing })] })) : (_jsx("span", { children: status })), observed ? _jsx("span", { children: labels.agentObserved(observed) }) : null] })] }), _jsx("div", { className: "paui-disclosure__body", children: _jsx(ToolBody, { tool: tool, labels: labels, renderer: renderer }) })] }), subagent.sessionId ? (_jsx("button", { className: "paui-subagent-open", type: "button", disabled: !canOpen || snapshot.phase !== "idle", "aria-label": labels.openChildSession, onClick: () => runAction(() => controller.openChildSession(subagent.sessionId)), children: _jsx(OpenChildIcon, {}) })) : null] }));
}
function useObservedDuration(id, running) {
    const startedAt = useRef(Date.now());
    const [now, setNow] = useState(startedAt.current);
    useEffect(() => {
        startedAt.current = Date.now();
        setNow(startedAt.current);
    }, [id]);
    useEffect(() => {
        if (!running)
            return;
        const interval = window.setInterval(() => setNow(Date.now()), 1_000);
        return () => window.clearInterval(interval);
    }, [running]);
    return running ? formatObservedDuration(now - startedAt.current) : undefined;
}
function formatObservedDuration(milliseconds) {
    const seconds = Math.max(0, Math.floor(milliseconds / 1_000));
    if (seconds < 60)
        return `${seconds}s`;
    const minutes = Math.floor(seconds / 60);
    const remainder = seconds % 60;
    if (minutes < 60)
        return `${minutes}m ${String(remainder).padStart(2, "0")}s`;
    const hours = Math.floor(minutes / 60);
    return `${hours}h ${String(minutes % 60).padStart(2, "0")}m`;
}
function subagentStatus(tool, labels) {
    if (tool.subagent?.background && tool.status === "completed") {
        return labels.agentBackground;
    }
    if (tool.status === "completed")
        return labels.agentCompleted;
    if (tool.status === "failed")
        return labels.agentFailed;
    if (tool.status === "cancelled")
        return labels.agentCancelled;
    return flowTitle(tool.status, labels.agentCompleted);
}
function MessageView({ message, labels, running = false, showActions = false, }) {
    if (message.role === "thought") {
        return (_jsx(ThoughtDisclosure, { message: message, labels: labels, running: running }));
    }
    return (_jsxs("div", { className: "paui-message", "data-pretty-aui-slot": "message", "data-role": message.role, "data-pending": message.pending || undefined, "aria-live": message.role === "assistant" && running ? "polite" : undefined, "aria-atomic": message.role === "assistant" && running ? "false" : undefined, children: [_jsxs("div", { className: "paui-message__bubble", children: [_jsx("span", { className: "paui-message__label", children: message.role === "user" ? labels.you : labels.assistantName }), _jsx("div", { className: "paui-message__content", children: message.content.map((block, index) => (_jsx(ContentView, { block: block, labels: labels }, index))) })] }), showActions ? (_jsx(MessageActions, { content: message.content, timestamp: message.timestamp, clock: message.role === "user" ? "start" : "end", labels: labels })) : null] }));
}
function ThoughtDisclosure({ message, labels, running, }) {
    const previewRef = useRef(null);
    const preview = thoughtPreview(message.content, running);
    useLayoutEffect(() => {
        const element = previewRef.current;
        if (!element)
            return;
        element.scrollLeft = running
            ? element.scrollWidth - element.clientWidth
            : 0;
    }, [preview, running]);
    return (_jsxs("details", { className: "paui-thought", "data-running": running || undefined, children: [_jsxs("summary", { className: "paui-flow-summary", children: [_jsx(DisclosureLeading, { icon: _jsx(ThoughtIcon, {}) }), _jsx("span", { className: "paui-flow-title", children: labels.thinking }), preview ? (_jsxs(_Fragment, { children: [_jsx("span", { className: "paui-flow-separator", "aria-hidden": "true" }), _jsx("span", { ref: previewRef, className: "paui-flow-preview", "data-follow-end": running || undefined, children: preview })] })) : null] }), _jsx("div", { className: "paui-thought__body", children: message.content.map((block, index) => (_jsx(ContentView, { block: block, labels: labels }, index))) })] }));
}
function DisclosureLeading({ icon }) {
    return (_jsxs("span", { className: "paui-flow-leading", "aria-hidden": "true", children: [_jsx("span", { className: "paui-flow-icon", children: icon }), _jsx("span", { className: "paui-flow-chevron", children: _jsx(ChevronIcon, {}) })] }));
}
function thoughtPreview(content, running) {
    if (running) {
        for (let index = content.length - 1; index >= 0; index -= 1) {
            const text = contentPlainText(content[index]).trimEnd();
            if (!text)
                continue;
            return text
                .slice(text.lastIndexOf("\n") + 1)
                .replace(/\r$/, "")
                .trim();
        }
        return "";
    }
    const text = content
        .map(contentPlainText)
        .filter(Boolean)
        .join("\n")
        .trimEnd();
    if (!text)
        return "";
    const lines = text.split(/\r?\n/);
    return lines[0]?.trim() ?? "";
}
function contentPlainText(block) {
    if (block.type === "text" && typeof block.text === "string") {
        return block.text;
    }
    if (block.type === "resource" &&
        isRecord(block.resource) &&
        typeof block.resource.text === "string") {
        return block.resource.text;
    }
    return "";
}
function flowTitle(value, fallback) {
    if (!value)
        return fallback;
    const words = value.replaceAll(/[_-]+/g, " ").trim();
    return words ? `${words[0].toUpperCase()}${words.slice(1)}` : fallback;
}
function ToolKindIcon({ kind }) {
    const normalized = kind?.toLowerCase() ?? "";
    if (normalized.includes("read") ||
        normalized.includes("browse") ||
        normalized.includes("context")) {
        return _jsx(ReadToolIcon, {});
    }
    if (normalized.includes("search") || normalized.includes("find")) {
        return _jsx(SearchToolIcon, {});
    }
    if (normalized.includes("bash") ||
        normalized.includes("shell") ||
        normalized.includes("terminal") ||
        normalized.includes("execute")) {
        return _jsx(TerminalIcon, {});
    }
    return _jsx(ToolIcon, {});
}
function ToolBody({ tool, labels, renderer, }) {
    const fallback = _jsx(DefaultToolBody, { tool: tool, labels: labels });
    return renderer ? (_jsx(ToolRendererBoundary, { fallback: fallback, resetKey: tool.id, children: _jsx(CustomToolBody, { tool: tool, renderer: renderer, fallback: fallback }) }, tool.id)) : (fallback);
}
function DefaultToolBody({ tool, labels, }) {
    return (_jsx(BuiltInToolBody, { tool: tool, labels: labels, renderContent: (value, key) => (_jsx(ToolContentView, { value: value, labels: labels }, key)) }));
}
function CustomToolBody({ tool, renderer, fallback, }) {
    const rendered = renderer(tool);
    return rendered === undefined ? fallback : rendered;
}
class ToolRendererBoundary extends Component {
    state = { failed: false };
    static getDerivedStateFromError() {
        return { failed: true };
    }
    componentDidCatch(error) {
        console.error("pretty-aui: custom tool renderer failed", error);
    }
    componentDidUpdate(previous) {
        if (this.state.failed && previous.resetKey !== this.props.resetKey) {
            this.setState({ failed: false });
        }
    }
    render() {
        return this.state.failed ? this.props.fallback : this.props.children;
    }
}
function ContentView({ block, labels, }) {
    const markdownHtml = useMemo(() => block.type === "text" && typeof block.text === "string"
        ? renderMarkdown(block.text)
        : undefined, [block]);
    if (markdownHtml !== undefined) {
        return (_jsx("div", { className: "paui-markdown", dangerouslySetInnerHTML: { __html: markdownHtml } }));
    }
    if (block.type === "image_unavailable")
        return (_jsx("span", { title: labels.imageUnavailableDetails, children: labels.imageUnavailable }));
    if (block.type === "image" &&
        typeof block.data === "string" &&
        typeof block.mimeType === "string" &&
        block.mimeType.startsWith("image/")) {
        return (_jsx("img", { className: "paui-media", src: `data:${block.mimeType};base64,${block.data}`, alt: "" }));
    }
    if (block.type === "audio" &&
        typeof block.data === "string" &&
        typeof block.mimeType === "string" &&
        block.mimeType.startsWith("audio/")) {
        return (_jsx("audio", { className: "paui-media", controls: true, src: `data:${block.mimeType};base64,${block.data}` }));
    }
    if (block.type === "resource_link" && typeof block.uri === "string") {
        const title = typeof block.title === "string"
            ? block.title
            : typeof block.name === "string"
                ? block.name
                : block.uri;
        return safeUrl(block.uri) ? (_jsxs("a", { className: "paui-resource", href: block.uri, target: "_blank", rel: "noreferrer", children: [_jsx(LinkIcon, {}), _jsx("span", { children: title })] })) : (_jsx("span", { className: "paui-unsupported", children: labels.unsupportedContent(labels.unsafeResourceLink) }));
    }
    if (block.type === "resource" && isRecord(block.resource)) {
        const resource = block.resource;
        const uri = typeof resource.uri === "string" ? resource.uri : labels.resource;
        if (typeof resource.text === "string") {
            return (_jsxs("details", { className: "paui-resource", children: [_jsxs("summary", { children: [_jsx(FileIcon, {}), uri] }), _jsx("pre", { children: resource.text })] }));
        }
        return (_jsxs("span", { className: "paui-resource", children: [_jsx(FileIcon, {}), uri] }));
    }
    return (_jsx("span", { className: "paui-unsupported", children: labels.unsupportedContent(block.type) }));
}
function ToolContentView({ value, labels, }) {
    if (!isRecord(value))
        return null;
    if (value.type === "content" &&
        isRecord(value.content) &&
        typeof value.content.type === "string") {
        return (_jsx(ContentView, { block: value.content, labels: labels }));
    }
    if (value.type === "diff") {
        const path = typeof value.path === "string" ? value.path : labels.changedFiles;
        const patch = typeof value.patch === "string"
            ? value.patch
            : typeof value.newText === "string"
                ? value.newText
                : undefined;
        return (_jsxs("details", { className: "paui-diff", children: [_jsxs("summary", { children: [_jsx(DiffIcon, {}), path] }), patch ? (_jsx("pre", { children: patch })) : (_jsx("span", { className: "paui-muted", children: labels.binaryChange }))] }));
    }
    if (value.type === "terminal") {
        return (_jsxs("span", { className: "paui-muted", children: [_jsx(TerminalIcon, {}), " ", labels.terminalOutputInActivity] }));
    }
    return (_jsx("span", { className: "paui-unsupported", children: labels.unsupportedContent(typeof value.type === "string" ? value.type : labels.toolResult) }));
}
/** Renders draft entry, commands, context, configuration, send, and cancel. */
export function ChatComposer() {
    const { controller, snapshot, labels, runAction, ids } = useChatContext("ChatComposer");
    const value = snapshot.draft.text;
    const [commandIndex, setCommandIndex] = useState(0);
    const [commandsDismissed, setCommandsDismissed] = useState(false);
    const composingRef = useRef(false);
    const textareaRef = useRef(null);
    const commandsRef = useRef(null);
    const sessionKey = sessionCacheKey(snapshot);
    const fileRef = useRef(null);
    const [mounted, setMounted] = useState(false);
    useEffect(() => {
        setMounted(true);
    }, []);
    const imageOwnerRef = useRef(0);
    useLayoutEffect(() => {
        imageOwnerRef.current++;
        return () => {
            imageOwnerRef.current++;
        };
    }, [sessionKey]);
    const addImages = (files) => runAction(async () => {
        const owner = snapshot.sessionInstanceId;
        const generation = imageOwnerRef.current;
        if (!snapshot.promptCapabilities.image)
            throw new Error(labels.imagesUnsupported);
        const images = await readComposerImages(files, controller.getSnapshot().draft.images).catch((error) => {
            if (error instanceof ImageInputError)
                throw new Error(labels.imageError(error.issue));
            throw error;
        });
        if (owner !== controller.getSnapshot().sessionInstanceId ||
            imageOwnerRef.current !== generation)
            return;
        controller.addDraftImages(images);
    });
    const hostActions = useMemo(() => controller.getComposerActions(), [controller, snapshot.composerActionsRevision]);
    const chooseAction = (action) => runAction(async () => {
        if (await controller.runComposerAction(action))
            textareaRef.current?.focus();
    });
    const mode = snapshot.configOptions.find((o) => o.category === "mode" || o.id === "mode");
    const model = snapshot.configOptions.find((o) => o.type === "select" && (o.category === "model" || o.id === "model"));
    const effort = snapshot.configOptions.find((o) => o.type === "select" &&
        (o.category === "thought_level" || o.id === "effort"));
    const addActions = () => [
        {
            id: "images",
            label: labels.addImages,
            disabled: !snapshot.promptCapabilities.image,
            ...(!snapshot.promptCapabilities.image
                ? { description: labels.imagesUnsupported }
                : {}),
            run: () => {
                fileRef.current?.click();
                return undefined;
            },
        },
        ...(snapshot.contextSelection.canAdd
            ? [
                {
                    id: "context",
                    label: labels.addContext,
                    disabled: snapshot.contextSelection.busy,
                    run: async () => {
                        await controller.addContext();
                        return undefined;
                    },
                },
            ]
            : []),
        ...hostActions.filter((action) => !action.placement),
        {
            id: "commands",
            label: labels.commands,
            children: snapshot.commands.map((cmd) => ({
                id: `command:${cmd.name}`,
                label: `/${cmd.name}`,
                description: cmd.description,
                run: () => {
                    controller.selectCommand(cmd.name);
                    textareaRef.current?.focus();
                    return undefined;
                },
            })),
        },
    ];
    const placement = snapshot.activities.some((activity) => activity.type !== "notice") ||
        snapshot.interactions.length ||
        snapshot.phase === "auth_required" ||
        snapshot.error
        ? "docked"
        : "hero";
    useLayoutEffect(() => {
        const textarea = textareaRef.current;
        if (!textarea)
            return;
        textarea.style.height = "0px";
        textarea.style.height = `${Math.min(textarea.scrollHeight, 336)}px`;
    }, [placement, value]);
    const unavailable = !snapshot.sessionId ||
        snapshot.phase === "connecting" ||
        snapshot.phase === "auth_required" ||
        snapshot.phase === "closed";
    const disabled = unavailable || snapshot.draft.locked;
    const running = snapshot.phase === "running" ||
        snapshot.phase === "awaiting_user" ||
        snapshot.phase === "cancelling";
    const submit = () => {
        if ((!value.trim() && !snapshot.draft.images.length) || disabled || running)
            return;
        setCommandsDismissed(true);
        runAction(async () => {
            await controller.sendDraft().done;
        });
    };
    const matchingCommands = !snapshot.draft.locked &&
        value.startsWith("/") &&
        !/\s/.test(value.slice(1)) &&
        !commandsDismissed
        ? snapshot.commands.filter((command) => command.name.startsWith(value.slice(1).split(/\s/, 1)[0] ?? ""))
        : [];
    const selectedCommandIndex = Math.min(commandIndex, Math.max(0, matchingCommands.length - 1));
    const chooseCommand = (name) => {
        controller.setDraft(`/${name} `);
        setCommandsDismissed(true);
        textareaRef.current?.focus();
    };
    const onKeyDown = (event) => {
        if (event.repeat)
            return;
        if (matchingCommands.length && event.key === "ArrowDown") {
            event.preventDefault();
            setCommandIndex((selectedCommandIndex + 1) % matchingCommands.length);
            return;
        }
        if (matchingCommands.length && event.key === "ArrowUp") {
            event.preventDefault();
            setCommandIndex((selectedCommandIndex - 1 + matchingCommands.length) %
                matchingCommands.length);
            return;
        }
        if (matchingCommands.length && event.key === "Escape") {
            event.preventDefault();
            setCommandsDismissed(true);
            return;
        }
        if (matchingCommands.length && event.key === "Tab" && !event.shiftKey) {
            event.preventDefault();
            const command = matchingCommands[selectedCommandIndex];
            if (command)
                chooseCommand(command.name);
            return;
        }
        if (event.key === "Enter" &&
            !event.shiftKey &&
            !composingRef.current &&
            !event.nativeEvent.isComposing) {
            event.preventDefault();
            const command = matchingCommands[selectedCommandIndex];
            if (command)
                chooseCommand(command.name);
            else
                submit();
        }
    };
    const commandsId = `${ids.instance}-commands`;
    useLayoutEffect(() => fitComposerPanel(commandsRef.current), [matchingCommands.length, placement]);
    useLayoutEffect(() => {
        const listbox = commandsRef.current;
        const option = listbox?.querySelector(`#${commandsId}-${selectedCommandIndex}`);
        if (!listbox || !option)
            return;
        if (option.offsetTop < listbox.scrollTop) {
            listbox.scrollTop = option.offsetTop;
        }
        else if (option.offsetTop + option.offsetHeight >
            listbox.scrollTop + listbox.clientHeight) {
            listbox.scrollTop =
                option.offsetTop + option.offsetHeight - listbox.clientHeight;
        }
    }, [commandsId, matchingCommands.length, selectedCommandIndex]);
    return (_jsxs("footer", { className: "paui-composer-wrap", "data-pretty-aui-slot": "composer", "data-placement": placement, children: [matchingCommands.length ? (_jsx("div", { ref: commandsRef, className: "paui-commands", role: "listbox", id: commandsId, "aria-label": labels.commands, children: matchingCommands.map((command, index) => (_jsxs("button", { type: "button", id: `${commandsId}-${index}`, role: "option", "aria-selected": index === selectedCommandIndex, onMouseDown: (event) => event.preventDefault(), onClick: () => chooseCommand(command.name), children: [_jsxs("code", { children: ["/", command.name] }), _jsx("span", { children: command.description })] }, command.name))) })) : null, _jsxs("div", { className: "paui-composer-unit", children: [hostActions.some((action) => action.placement === "shortcut") && (_jsx("div", { className: "paui-shortcuts", children: hostActions
                            .filter((action) => action.placement === "shortcut")
                            .map((action) => action.children ? (_jsx(ComposerMenu, { label: action.label, variant: "shortcut", actions: action.children, disabled: disabled || !!action.disabled, onOpen: () => setCommandsDismissed(true), onChoose: chooseAction }, sessionKey + action.id)) : (_jsx("button", { className: "paui-shortcut", type: "button", disabled: disabled || action.disabled, onClick: () => chooseAction(action), children: action.label }, action.id))) })), _jsxs("div", { className: "paui-composer", "data-pretty-aui-slot": "composer-input", onDragOver: (event) => {
                            if (event.dataTransfer.types.includes("Files"))
                                event.preventDefault();
                        }, onDrop: (event) => {
                            if (!event.dataTransfer.files.length)
                                return;
                            event.preventDefault();
                            event.stopPropagation();
                            if (!disabled)
                                addImages(Array.from(event.dataTransfer.files));
                        }, children: [mounted && (_jsx("input", { ref: fileRef, type: "file", accept: "image/png,image/jpeg,image/webp,image/gif", multiple: true, hidden: true, onChange: (event) => {
                                    const files = Array.from(event.currentTarget.files ?? []);
                                    event.currentTarget.value = "";
                                    if (files.length)
                                        addImages(files);
                                } })), snapshot.draft.images.length > 0 && (_jsxs("div", { className: "paui-composer-images", role: "group", "aria-label": labels.addImages, children: [_jsx(ComposerImages, { images: snapshot.draft.images, sessionInstanceId: snapshot.sessionInstanceId, disabled: disabled, remove: (id) => controller.removeDraftImage(id), labels: labels }), _jsx("small", { children: labels.imageBudget(imageBytes(snapshot.draft.images), MAX_DRAFT_IMAGE_BYTES - imageBytes(snapshot.draft.images)) })] })), snapshot.draft.recoverable.map((item, index) => {
                                const preview = (item.text || item.images.map((image) => image.name).join(", "))
                                    .replace(/\s+/g, " ")
                                    .slice(0, 80);
                                return (_jsxs("button", { type: "button", disabled: disabled, "aria-label": `${labels.recoverDraft} ${index + 1}: ${preview}`, onClick: () => runAction(async () => controller.recoverDraft(item.id)), children: [labels.recoverDraft, " ", _jsxs("small", { children: [index + 1, ". ", preview] })] }, item.id));
                            }), snapshot.contextSelection.items.length ? (_jsx("div", { className: "paui-composer__context", "data-pretty-aui-slot": "composer-context", role: "group", "aria-label": labels.contextSelection, children: snapshot.contextSelection.items.map((item) => (_jsxs("span", { className: "paui-context-chip", "data-pretty-aui-slot": "composer-context-item", title: item.label, children: [_jsx("span", { className: "paui-context-chip__label", children: item.label }), snapshot.contextSelection.canRemove ? (_jsx("button", { type: "button", "aria-label": labels.removeContext(item.label), title: labels.removeContext(item.label), disabled: disabled || running || snapshot.contextSelection.busy, onMouseDown: (event) => event.preventDefault(), onClick: () => runAction(() => controller.removeContext(item.id)), children: _jsx("span", { "aria-hidden": "true", children: "\u00D7" }) })) : null] }, item.id))) })) : null, _jsx("textarea", { ref: textareaRef, rows: 1, value: value, disabled: unavailable, readOnly: snapshot.draft.locked, "aria-busy": snapshot.draft.locked || undefined, onPaste: (event) => {
                                    if (event.clipboardData.getData("text/plain"))
                                        return;
                                    const files = Array.from(event.clipboardData.files);
                                    if (files.length) {
                                        event.preventDefault();
                                        if (!disabled)
                                            addImages(files);
                                    }
                                }, placeholder: labels.composerPlaceholder, "aria-label": labels.composerPlaceholder, role: "combobox", "aria-autocomplete": "list", "aria-haspopup": "listbox", "aria-controls": matchingCommands.length ? commandsId : undefined, "aria-expanded": Boolean(matchingCommands.length), "aria-activedescendant": matchingCommands.length
                                    ? `${commandsId}-${selectedCommandIndex}`
                                    : undefined, onInput: (event) => {
                                    if (snapshot.draft.locked)
                                        return;
                                    const nextValue = event.currentTarget.value;
                                    controller.setDraft(nextValue);
                                    setCommandIndex(0);
                                    setCommandsDismissed(false);
                                }, onCompositionStart: () => {
                                    composingRef.current = true;
                                }, onCompositionEnd: () => {
                                    composingRef.current = false;
                                }, onKeyDown: onKeyDown }), _jsxs("div", { className: "paui-composer__actions", "data-pretty-aui-slot": "composer-actions", children: [_jsx(ComposerMenu, { label: labels.composerAdd, variant: "add", actions: addActions, disabled: disabled, onOpen: () => setCommandsDismissed(true), onChoose: chooseAction }, sessionKey), mode && _jsx(ConfigBar, { controller: controller, options: [mode] }), _jsx(ConfigBar, { controller: controller, options: snapshot.configOptions.filter((o) => o !== mode && o !== model && o !== effort) }), _jsx("span", { className: "paui-composer-spacer" }), model ? (_jsx(ModelMenu, { model: model, effort: effort, labels: labels, onSelect: (id, value) => controller.setConfigOption(id, value), runAction: runAction }, sessionKey + model.id)) : (effort && (_jsx(ConfigSelect, { controller: controller, label: effort.name, option: effort }, sessionKey + effort.id))), running ? (_jsxs("button", { className: "paui-send paui-stop", type: "button", onMouseDown: (event) => event.preventDefault(), onClick: () => runAction(() => controller.cancel()), disabled: snapshot.phase === "cancelling", children: [_jsx(StopIcon, {}), _jsx("span", { className: "paui-sr-only", children: labels.stop })] })) : (_jsxs("button", { className: "paui-send", type: "button", onMouseDown: (event) => event.preventDefault(), onClick: submit, disabled: disabled || (!value.trim() && !snapshot.draft.images.length), children: [_jsx(SendIcon, {}), _jsx("span", { className: "paui-sr-only", children: labels.send })] }))] })] })] })] }));
}
function ConfigBar({ controller, options, }) {
    const { labels, runAction } = useChatContext("ChatComposer");
    return (_jsx("div", { className: "paui-config", children: options.map((option) => {
            const label = configOptionLabel(option, labels);
            return option.type === "boolean" ? (_jsxs("label", { title: option.description, children: [_jsx("input", { type: "checkbox", checked: Boolean(option.currentValue), onChange: (event) => runAction(() => controller.setConfigOption(option.id, event.target.checked)) }), _jsx("span", { children: label })] }, option.id)) : option.type === "select" ? (_jsx(ConfigSelect, { controller: controller, label: label, option: option }, option.id)) : null;
        }) }));
}
function ConfigSelect({ controller, label, option, }) {
    const { runAction } = useChatContext("ChatComposer");
    const rootRef = useRef(null);
    const triggerRef = useRef(null);
    const listboxRef = useRef(null);
    const id = useId().replaceAll(":", "");
    const listboxId = `paui-config-${id}`;
    const choices = option.options ?? [];
    const selectedIndex = choices.findIndex((choice) => choice.value === String(option.currentValue));
    const selected = selectedIndex >= 0 ? choices[selectedIndex] : undefined;
    const [open, setOpen] = useState(false);
    const [activeIndex, setActiveIndex] = useState(Math.max(0, selectedIndex));
    const openList = (index = Math.max(0, selectedIndex)) => {
        if (!choices.length)
            return;
        setActiveIndex(index);
        setOpen(true);
    };
    const closeList = (restoreFocus = false) => {
        setOpen(false);
        if (restoreFocus)
            triggerRef.current?.focus();
    };
    const choose = (index) => {
        const choice = choices[index];
        if (!choice)
            return;
        closeList(true);
        if (choice.value !== String(option.currentValue)) {
            runAction(() => controller.setConfigOption(option.id, choice.value));
        }
    };
    const move = (delta) => {
        if (!choices.length)
            return;
        setActiveIndex((index) => (index + delta + choices.length) % choices.length);
    };
    useEffect(() => {
        if (!open)
            return;
        const onPointerDown = (event) => {
            if (rootRef.current && event.composedPath().includes(rootRef.current)) {
                return;
            }
            setOpen(false);
        };
        window.addEventListener("pointerdown", onPointerDown, true);
        return () => window.removeEventListener("pointerdown", onPointerDown, true);
    }, [open]);
    useEffect(() => {
        if (!open)
            return;
        const activeOption = listboxRef.current?.querySelector(`#${listboxId}-option-${activeIndex}`);
        activeOption?.scrollIntoView?.({ block: "nearest" });
    }, [activeIndex, listboxId, open]);
    const onKeyDown = (event) => {
        if (event.key === "ArrowDown" || event.key === "ArrowUp") {
            event.preventDefault();
            const delta = event.key === "ArrowDown" ? 1 : -1;
            if (!open) {
                const start = selectedIndex >= 0 ? selectedIndex : 0;
                openList((start + delta + choices.length) % choices.length);
            }
            else
                move(delta);
            return;
        }
        if (event.key === "Home" && open) {
            event.preventDefault();
            setActiveIndex(0);
            return;
        }
        if (event.key === "End" && open) {
            event.preventDefault();
            setActiveIndex(Math.max(0, choices.length - 1));
            return;
        }
        if (event.key === "Enter" || event.key === " ") {
            event.preventDefault();
            if (open)
                choose(activeIndex);
            else
                openList();
            return;
        }
        if (event.key === "Escape" && open) {
            event.preventDefault();
            closeList(true);
            return;
        }
        if (event.key === "Tab")
            closeList();
    };
    return (_jsxs("div", { className: "paui-config__field", ref: rootRef, children: [_jsxs("button", { ref: triggerRef, className: "paui-config__trigger", type: "button", role: "combobox", "aria-label": label, "aria-controls": open ? listboxId : undefined, "aria-expanded": open, "aria-haspopup": "listbox", "aria-activedescendant": open ? `${listboxId}-option-${activeIndex}` : undefined, title: option.description, disabled: !choices.length, onClick: () => (open ? closeList() : openList()), onKeyDown: onKeyDown, children: [_jsx("span", { children: selected?.name ?? String(option.currentValue) }), _jsx(ChevronIcon, {})] }), open ? (_jsx("div", { ref: listboxRef, className: "paui-config__listbox", id: listboxId, role: "listbox", "aria-label": label, children: choices.map((choice, index) => (_jsxs("button", { id: `${listboxId}-option-${index}`, className: "paui-config__option", type: "button", role: "option", "aria-selected": choice.value === String(option.currentValue), "data-active": index === activeIndex || undefined, title: choice.description, tabIndex: -1, onMouseMove: index === activeIndex ? undefined : () => setActiveIndex(index), onMouseDown: (event) => event.preventDefault(), onClick: () => choose(index), children: [_jsx("span", { children: choice.name }), _jsx("span", { className: "paui-config__check", "aria-hidden": "true", children: choice.value === String(option.currentValue) ? (_jsx(ConfigCheckIcon, {})) : null })] }, choice.value))) })) : null] }));
}
function configOptionLabel(option, labels) {
    return option.category === "mode" || option.id === "mode"
        ? labels.mode
        : option.name;
}
function PermissionCard({ interaction, controller, labels, }) {
    const { ids } = useChatContext("ChatInteractions");
    const titleId = `${ids.instance}-${interaction.id}-title`;
    return (_jsxs("section", { className: "paui-interaction", role: "alertdialog", "aria-labelledby": titleId, children: [_jsx("div", { className: "paui-interaction__icon", children: _jsx(ShieldIcon, {}) }), _jsxs("div", { className: "paui-interaction__content", children: [_jsx("strong", { id: titleId, children: interaction.title || labels.permission }), interaction.description ? _jsx("p", { children: interaction.description }) : null, _jsxs("div", { className: "paui-interaction__actions", children: [interaction.options.map((option, index) => (_jsx("button", { type: "button", className: option.kind.startsWith("reject")
                                    ? "paui-button-secondary"
                                    : index === 0
                                        ? "paui-button-primary"
                                        : "paui-button-secondary", onClick: () => controller.respondPermission(interaction.id, {
                                    outcome: "selected",
                                    optionId: option.id,
                                }), children: option.name }, option.id))), _jsx("button", { type: "button", className: "paui-button-ghost", onClick: () => controller.respondPermission(interaction.id, {
                                    outcome: "cancelled",
                                }), children: labels.cancel })] })] })] }));
}
function ElicitationCard({ interaction, controller, labels, }) {
    const { ids } = useChatContext("ChatInteractions");
    const titleId = `${ids.instance}-${interaction.id}-title`;
    if (interaction.mode === "url" && interaction.url) {
        const canOpen = safeUrl(interaction.url);
        return (_jsxs("section", { className: "paui-interaction", role: "dialog", "aria-labelledby": titleId, children: [_jsx("div", { className: "paui-interaction__icon", children: _jsx(LinkIcon, {}) }), _jsxs("div", { className: "paui-interaction__content", children: [_jsx("strong", { id: titleId, children: interaction.message }), _jsx("code", { className: "paui-url", children: interaction.url }), _jsxs("div", { className: "paui-interaction__actions", children: [_jsx("button", { className: "paui-button-primary", type: "button", disabled: !canOpen, onClick: () => canOpen
                                        ? window.open(interaction.url, "_blank", "noopener,noreferrer")
                                        : undefined, children: labels.openLink }), _jsx("button", { className: "paui-button-secondary", type: "button", onClick: () => controller.respondElicitation(interaction.id, {
                                        action: "accept",
                                    }), children: labels.finish }), _jsx("button", { className: "paui-button-ghost", type: "button", onClick: () => controller.respondElicitation(interaction.id, {
                                        action: "decline",
                                    }), children: labels.decline })] })] })] }));
    }
    return (_jsx(ElicitationForm, { interaction: interaction, controller: controller, labels: labels, titleId: titleId }));
}
function ElicitationForm({ interaction, controller, labels, titleId, }) {
    const schema = interaction.requestedSchema;
    const properties = isRecord(schema?.properties) ? schema.properties : {};
    const required = Array.isArray(schema?.required)
        ? schema.required.filter((key) => typeof key === "string")
        : [];
    const submit = (event) => {
        event.preventDefault();
        const form = event.currentTarget;
        const data = new FormData(form);
        const content = {};
        for (const [name, property] of Object.entries(properties)) {
            if (!isRecord(property))
                continue;
            if (property.type === "boolean")
                content[name] = data.get(name) === "on";
            else if (property.type === "number" || property.type === "integer") {
                const raw = data.get(name);
                if (typeof raw !== "string" || raw.trim() === "")
                    continue;
                const number = Number(raw);
                if (Number.isFinite(number))
                    content[name] = number;
            }
            else if (property.type === "array")
                content[name] = data.getAll(name).map(String);
            else
                content[name] = String(data.get(name) ?? "");
        }
        controller.respondElicitation(interaction.id, {
            action: "accept",
            content,
        });
    };
    return (_jsxs("form", { className: "paui-interaction paui-form", onSubmit: submit, "aria-labelledby": titleId, children: [_jsx("div", { className: "paui-interaction__icon", children: _jsx(FormIcon, {}) }), _jsxs("div", { className: "paui-interaction__content", children: [_jsx("strong", { id: titleId, children: interaction.message }), _jsx("div", { className: "paui-fields", children: Object.entries(properties).map(([name, raw]) => isRecord(raw) ? (_jsx(ElicitationField, { name: name, schema: raw, required: required.includes(name) }, name)) : null) }), _jsxs("div", { className: "paui-interaction__actions", children: [_jsx("button", { className: "paui-button-primary", type: "submit", children: labels.accept }), _jsx("button", { className: "paui-button-ghost", type: "button", onClick: () => controller.respondElicitation(interaction.id, {
                                    action: "decline",
                                }), children: labels.decline })] })] })] }));
}
function ElicitationField({ name, schema, required, }) {
    const label = typeof schema.title === "string" ? schema.title : name;
    const description = typeof schema.description === "string" ? schema.description : undefined;
    const choices = Array.isArray(schema.enum)
        ? schema.enum.filter((value) => typeof value === "string")
        : [];
    if (schema.type === "boolean") {
        return (_jsxs("label", { className: "paui-field paui-field--check", children: [_jsx("input", { name: name, type: "checkbox" }), _jsx("span", { children: label })] }));
    }
    if (choices.length) {
        return (_jsxs("label", { className: "paui-field", children: [_jsx("span", { children: label }), _jsx("select", { name: name, required: required, children: choices.map((choice) => (_jsx("option", { children: choice }, choice))) }), description ? _jsx("small", { children: description }) : null] }));
    }
    return (_jsxs("label", { className: "paui-field", children: [_jsx("span", { children: label }), _jsx("input", { name: name, required: required, type: schema.type === "number" || schema.type === "integer"
                    ? "number"
                    : "text" }), description ? _jsx("small", { children: description }) : null] }));
}
function AuthPanel() {
    const { controller, snapshot, labels, runAction } = useChatContext("ChatInteractions");
    return (_jsxs("section", { className: "paui-auth", children: [_jsx(ShieldIcon, {}), _jsx("strong", { children: labels.authRequired }), _jsx("div", { children: snapshot.authMethods.map((method) => (_jsx("button", { type: "button", onClick: () => runAction(() => controller.authenticate(method.id)), children: method.name }, method.id))) })] }));
}
function SessionDrawer({ controller, snapshot, labels, decorations, organizationError, updateDecoration, onClose, }) {
    const { ids } = useChatContext("ChatHeader");
    const closeRef = useRef(null);
    const dialogRef = useRef(null);
    const menuRef = useRef(null);
    const menuItemRef = useRef(null);
    const menuTriggerRef = useRef(null);
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState();
    const [menuSessionId, setMenuSessionId] = useState();
    const [menuPosition, setMenuPosition] = useState();
    const openMenu = (trigger, sessionId) => {
        menuTriggerRef.current = trigger;
        setMenuSessionId(sessionId);
    };
    const [archived, setArchived] = useState(false);
    const [renaming, setRenaming] = useState();
    const [name, setName] = useState("");
    const returnToSession = useRef(undefined);
    const returnAction = useRef(null);
    useLayoutEffect(() => {
        if (!returnToSession.current || loading || renaming)
            return;
        returnToSession.current = undefined;
        const drawer = dialogRef.current;
        if (!drawer?.contains(activeElementFor(drawer)))
            (returnAction.current ?? closeRef.current)?.focus();
    }, [loading, renaming]);
    const sessions = useMemo(() => mergeDrawerSessions(snapshot, decorations, archived), [snapshot.sessions, snapshot.loadedSessions, decorations, archived]);
    const sections = useMemo(() => {
        const groups = new Map();
        for (const row of sessions) {
            const key = row.pinned ? "pinned" : "cwd:" + (row.cwd ?? "");
            const group = groups.get(key);
            if (group)
                group.push(row);
            else
                groups.set(key, [row]);
        }
        return [...groups];
    }, [sessions]);
    const [collapsed, setCollapsed] = useState(() => new Set());
    const [preview, setPreview] = useState();
    const previewSession = preview && sessions.find((row) => row.sessionId === preview.id);
    const showPreview = (element, id) => {
        const box = element.getBoundingClientRect();
        const drawer = dialogRef.current.getBoundingClientRect();
        const below = box.top - drawer.top < drawer.height / 2;
        setPreview({
            id,
            below,
            y: below ? box.top - drawer.top : drawer.bottom - box.bottom,
        });
    };
    const menuSession = sessions.find((session) => session.sessionId === menuSessionId);
    const drawerNow = Date.now();
    const menuDeleteDisabled = loading ||
        menuSession?.loaded?.phase === "running" ||
        menuSession?.loaded?.phase === "cancelling" ||
        (menuSession?.loaded?.interactionCount ?? 0) > 0;
    const closeMenu = useCallback((restoreFocus = false) => {
        const trigger = menuTriggerRef.current;
        setMenuSessionId(undefined);
        setMenuPosition(undefined);
        if (restoreFocus && trigger?.isConnected)
            trigger.focus();
    }, []);
    useEffect(() => {
        const activeElement = activeElementFor(dialogRef.current);
        const previousFocus = activeElement instanceof HTMLElement ? activeElement : undefined;
        closeRef.current?.focus();
        return () => {
            if (previousFocus?.isConnected)
                previousFocus.focus();
        };
    }, []);
    useEffect(() => {
        if (snapshot.capabilities.listSessions && !snapshot.sessions) {
            setLoading(true);
            void controller
                .listSessions()
                .catch((reason) => setError(reason instanceof Error ? reason.message : String(reason)))
                .finally(() => setLoading(false));
        }
    }, [controller, snapshot.capabilities.listSessions, snapshot.sessions]);
    useLayoutEffect(() => {
        if (!menuSessionId)
            return;
        const drawer = dialogRef.current;
        const menu = menuRef.current;
        const trigger = menuTriggerRef.current;
        if (!drawer || !menu || !trigger)
            return;
        const drawerRect = drawer.getBoundingClientRect();
        const menuRect = menu.getBoundingClientRect();
        const triggerRect = trigger.getBoundingClientRect();
        const margin = 8;
        const gap = 4;
        const maxLeft = Math.max(margin, drawerRect.width - menuRect.width - margin);
        const left = Math.min(Math.max(triggerRect.right - drawerRect.left - menuRect.width, margin), maxLeft);
        const below = triggerRect.bottom - drawerRect.top + gap;
        const above = triggerRect.top - drawerRect.top - menuRect.height - gap;
        const preferredTop = below + menuRect.height <= drawerRect.height - margin ? below : above;
        const maxTop = Math.max(margin, drawerRect.height - menuRect.height - margin);
        const top = Math.min(Math.max(preferredTop, margin), maxTop);
        setMenuPosition({ left, top });
    }, [menuSessionId]);
    useLayoutEffect(() => {
        if (menuSessionId && menuPosition)
            menuItemRef.current?.focus();
    }, [menuPosition, menuSessionId]);
    useEffect(() => {
        if (!menuSessionId)
            return;
        const onPointerDown = (event) => {
            const path = event.composedPath();
            if ((menuRef.current && path.includes(menuRef.current)) ||
                (menuTriggerRef.current && path.includes(menuTriggerRef.current)))
                return;
            closeMenu();
        };
        const onGeometryChange = () => closeMenu();
        window.addEventListener("pointerdown", onPointerDown, true);
        window.addEventListener("scroll", onGeometryChange, true);
        window.addEventListener("resize", onGeometryChange);
        return () => {
            window.removeEventListener("pointerdown", onPointerDown, true);
            window.removeEventListener("scroll", onGeometryChange, true);
            window.removeEventListener("resize", onGeometryChange);
        };
    }, [closeMenu, menuSessionId]);
    useEffect(() => {
        const onKey = (event) => {
            if (event.key === "Escape") {
                event.preventDefault();
                if (menuSessionId) {
                    event.stopPropagation();
                    closeMenu(true);
                    return;
                }
                if (renaming) {
                    returnToSession.current = renaming;
                    setRenaming(undefined);
                    return;
                }
                onClose();
                return;
            }
            if (event.key !== "Tab")
                return;
            const focusable = dialogRef.current
                ? [
                    ...dialogRef.current.querySelectorAll(FOCUSABLE_SELECTOR),
                ].filter((element) => !element.hasAttribute("disabled"))
                : [];
            const visible = (element) => getComputedStyle(element).display !== "none";
            const first = focusable.find(visible);
            const last = focusable.reverse().find(visible);
            if (!first || !last)
                return;
            const activeElement = activeElementFor(dialogRef.current);
            if (event.shiftKey && activeElement === first) {
                event.preventDefault();
                last.focus();
            }
            else if (!event.shiftKey && activeElement === last) {
                event.preventDefault();
                first.focus();
            }
            else if (!activeElement ||
                !dialogRef.current?.contains(activeElement)) {
                event.preventDefault();
                first.focus();
            }
        };
        window.addEventListener("keydown", onKey, true);
        return () => window.removeEventListener("keydown", onKey, true);
    }, [closeMenu, menuSessionId, onClose, renaming]);
    const select = async (sessionId) => {
        setLoading(true);
        setError(undefined);
        try {
            await controller.openSession(sessionId);
            onClose();
        }
        catch (reason) {
            setError(reason instanceof Error ? reason.message : String(reason));
        }
        finally {
            setLoading(false);
        }
    };
    const loadMore = async (cursor) => {
        setLoading(true);
        setError(undefined);
        try {
            await controller.listSessions(cursor);
        }
        catch (reason) {
            setError(reason instanceof Error ? reason.message : String(reason));
        }
        finally {
            setLoading(false);
        }
    };
    const apply = async (session, changes) => {
        returnToSession.current = session.sessionId;
        closeMenu();
        setPreview(undefined);
        setLoading(true);
        setError(undefined);
        try {
            await updateDecoration?.(session, changes);
            setRenaming(undefined);
        }
        catch (reason) {
            setError(reason instanceof Error ? reason.message : String(reason));
        }
        finally {
            setLoading(false);
        }
    };
    const deleteSession = async (session) => {
        const title = session.title ?? labels.sessionUntitled;
        if (!window.confirm(labels.confirmDeleteSession(title))) {
            closeMenu(true);
            return;
        }
        returnToSession.current = session.sessionId;
        closeMenu();
        setLoading(true);
        setError(undefined);
        try {
            await controller.deleteSession(session.sessionId);
            if (decorations.has(session.sessionId))
                await updateDecoration?.(session, {
                    pinned: false,
                    archived: false,
                    alias: "",
                });
        }
        catch (reason) {
            setError(reason instanceof Error ? reason.message : String(reason));
        }
        finally {
            setLoading(false);
        }
    };
    return (_jsx("div", { className: "paui-drawer-backdrop", role: "presentation", onMouseDown: (event) => {
            if (event.target === event.currentTarget)
                onClose();
        }, children: _jsxs("aside", { ref: dialogRef, className: "paui-drawer", role: "dialog", "aria-modal": "true", "aria-labelledby": ids.sessionsTitle, children: [_jsxs("header", { children: [_jsx("strong", { id: ids.sessionsTitle, children: archived ? labels.archivedSessions : labels.sessions }), updateDecoration && (_jsx("button", { className: "paui-session-switch", type: "button", onClick: () => {
                                setArchived(!archived);
                                setRenaming(undefined);
                                closeMenu();
                            }, children: archived ? labels.sessions : labels.archivedSessions })), _jsxs("button", { ref: closeRef, className: "paui-icon-button", type: "button", onClick: onClose, children: [_jsx(CloseIcon, {}), _jsx("span", { className: "paui-sr-only", children: labels.close })] })] }), _jsxs("div", { className: "paui-session-list", onScroll: () => setPreview(undefined), children: [loading && !snapshot.sessions ? (_jsx("span", { className: "paui-muted", children: "\u2026" })) : null, !loading && !sessions.length ? (_jsx("span", { className: "paui-muted", children: labels.noSessions })) : null, sections.map(([key, members], groupIndex) => {
                            const cwd = members[0]?.cwd;
                            const groupName = key === "pinned"
                                ? labels.pinned
                                : cwd?.split(/[\\/]/).filter(Boolean).at(-1) ||
                                    cwd ||
                                    labels.defaultWorkspace;
                            return (_jsxs("div", { role: "group", "aria-label": groupName, children: [_jsxs("button", { type: "button", className: "paui-session-group", title: key === "pinned" ? groupName : cwd, "aria-expanded": !collapsed.has(key), onClick: () => {
                                            setCollapsed((current) => {
                                                const next = new Set(current);
                                                if (next.has(key))
                                                    next.delete(key);
                                                else
                                                    next.add(key);
                                                return next;
                                            });
                                            closeMenu();
                                            setPreview(undefined);
                                        }, children: [key === "pinned" ? _jsx(PinIcon, {}) : _jsx(FolderIcon, {}), _jsx("span", { children: groupName })] }), !collapsed.has(key) &&
                                        members.map((session, index) => {
                                            const active = session.sessionId === snapshot.sessionId;
                                            const title = session.alias ||
                                                (session.title ?? labels.sessionUntitled);
                                            const status = session.loaded?.interactionCount
                                                ? labels.pendingInteractions(session.loaded.interactionCount)
                                                : session.loaded && session.loaded.phase !== "idle"
                                                    ? labels.sessionPhase(session.loaded.phase)
                                                    : formatSessionAge(session.updatedAt, drawerNow, labels.sessionAge) || labels.sessionTimeUnknown;
                                            const hasActions = !!updateDecoration ||
                                                (snapshot.capabilities.deleteSession && !active);
                                            const menuOpen = session.sessionId === menuSessionId;
                                            const statusId = `${ids.instance}-status-${groupIndex}-${index}`;
                                            return (_jsxs("div", { className: "paui-session", onContextMenu: (e) => {
                                                    if (e.target instanceof Element &&
                                                        e.target.closest("form, .paui-session__actions"))
                                                        return;
                                                    const trigger = e.currentTarget.querySelector("[aria-haspopup=menu]:enabled");
                                                    if (!trigger)
                                                        return;
                                                    e.preventDefault();
                                                    openMenu(trigger, session.sessionId);
                                                }, onPointerEnter: (e) => {
                                                    if (e.pointerType === "mouse")
                                                        showPreview(e.currentTarget, session.sessionId);
                                                }, onPointerLeave: () => setPreview(undefined), onFocusCapture: (e) => showPreview(e.currentTarget, session.sessionId), onBlurCapture: (e) => {
                                                    if (!e.currentTarget.contains(e.relatedTarget))
                                                        setPreview(undefined);
                                                }, "data-active": active || undefined, "data-has-actions": hasActions || undefined, "data-loaded": session.loaded !== undefined || undefined, "data-menu-open": menuOpen || undefined, children: [renaming === session.sessionId ? (_jsxs("form", { className: "paui-session__rename", onSubmit: (e) => {
                                                            e.preventDefault();
                                                            void apply(session, { alias: name.trim() });
                                                        }, children: [_jsx("input", { autoFocus: true, "aria-label": labels.renameSession, maxLength: 256, value: name, onChange: (e) => setName(e.target.value) }), _jsx("button", { type: "submit", disabled: loading, children: labels.accept }), _jsx("button", { type: "button", onClick: () => {
                                                                    returnToSession.current = session.sessionId;
                                                                    setRenaming(undefined);
                                                                }, children: labels.cancel })] })) : (_jsxs("button", { className: "paui-session__select", type: "button", "aria-current": active ? "page" : undefined, "aria-describedby": session.fullTime
                                                            ? `${statusId} ${statusId}-time`
                                                            : statusId, disabled: loading || active, onClick: () => void select(session.sessionId), children: [session.loaded?.phase === "running" ? (_jsx("span", { className: "paui-session__spinner", "aria-hidden": "true" })) : null, session.pinned && (_jsx("span", { role: "img", "aria-label": labels.pinned, title: labels.pinned, children: _jsx(PinIcon, {}) })), _jsx("strong", { className: "paui-session__title", children: _jsx("span", { children: title }) })] })), _jsxs("span", { className: "paui-session__trailing", children: [_jsx("span", { className: "paui-session__meta", id: statusId, children: status }), session.fullTime && (_jsx("span", { hidden: true, id: `${statusId}-time`, children: session.fullTime })), hasActions && !renaming ? (_jsxs("span", { className: "paui-session__actions", children: [_jsx("button", { className: "paui-session__action", type: "button", ref: returnToSession.current === session.sessionId
                                                                            ? returnAction
                                                                            : undefined, "aria-controls": menuOpen
                                                                            ? `${ids.instance}-session-menu`
                                                                            : undefined, "aria-expanded": menuOpen, "aria-haspopup": "menu", "aria-label": labels.sessionActions(title), disabled: loading, onClick: (event) => {
                                                                            event.stopPropagation();
                                                                            if (menuOpen) {
                                                                                closeMenu(true);
                                                                                return;
                                                                            }
                                                                            openMenu(event.currentTarget, session.sessionId);
                                                                        }, children: _jsx(EllipsisIcon, {}) }), updateDecoration && (_jsxs(_Fragment, { children: [_jsx("button", { type: "button", className: "paui-session__action paui-session__quick", "aria-label": session.archived
                                                                                    ? labels.restoreSession
                                                                                    : labels.archiveSession, title: session.archived
                                                                                    ? labels.restoreSession
                                                                                    : labels.archiveSession, disabled: loading, onClick: () => void apply(session, {
                                                                                    archived: !session.archived,
                                                                                }), children: _jsx(ArchiveIcon, {}) }), _jsx("button", { type: "button", className: "paui-session__action paui-session__quick", "aria-label": session.pinned
                                                                                    ? labels.unpinSession
                                                                                    : labels.pinSession, "aria-pressed": !!session.pinned, title: session.pinned
                                                                                    ? labels.unpinSession
                                                                                    : labels.pinSession, disabled: loading, onClick: () => void apply(session, {
                                                                                    pinned: !session.pinned,
                                                                                }), children: _jsx(PinIcon, {}) })] }))] })) : null] })] }, session.sessionId));
                                        })] }, key));
                        }), snapshot.sessions?.nextCursor ? (_jsx("button", { className: "paui-load-more", type: "button", disabled: loading, onClick: () => void loadMore(snapshot.sessions?.nextCursor), children: labels.loadMore })) : null, error || organizationError ? (_jsx("span", { className: "paui-error-text", role: "alert", children: error ?? organizationError })) : null] }), previewSession && preview && !menuSession && !renaming && (_jsxs("div", { className: "paui-session-preview", role: "tooltip", style: preview.below ? { top: preview.y } : { bottom: preview.y }, children: [_jsx("strong", { children: previewSession.alias ||
                                previewSession.title ||
                                labels.sessionUntitled }), previewSession.cwd && _jsx("small", { children: previewSession.cwd }), previewSession.fullTime && (_jsx("small", { children: previewSession.fullTime })), previewSession.loaded && (_jsx("small", { className: "paui-session-preview__state", children: previewSession.loaded.interactionCount
                                ? labels.pendingInteractions(previewSession.loaded.interactionCount)
                                : labels.sessionPhase(previewSession.loaded.phase) }))] })), menuSession ? (_jsxs("div", { ref: menuRef, id: `${ids.instance}-session-menu`, className: "paui-session-menu", onKeyDown: moveMenuFocus, role: "menu", "aria-label": labels.sessionActions(menuSession.alias ||
                        (menuSession.title ?? labels.sessionUntitled)), style: menuPosition ?? { visibility: "hidden" }, children: [updateDecoration && (_jsxs(_Fragment, { children: [_jsx("button", { ref: menuItemRef, type: "button", role: "menuitem", onClick: () => void apply(menuSession, { pinned: !menuSession.pinned }), children: menuSession.pinned ? labels.unpinSession : labels.pinSession }), _jsx("button", { type: "button", role: "menuitem", onClick: () => {
                                        setRenaming(menuSession.sessionId);
                                        setName(menuSession.alias || (menuSession.title ?? ""));
                                        closeMenu();
                                    }, children: labels.renameSession }), _jsx("button", { type: "button", role: "menuitem", onClick: () => void apply(menuSession, { archived: !menuSession.archived }), children: menuSession.archived
                                        ? labels.restoreSession
                                        : labels.archiveSession })] })), snapshot.capabilities.deleteSession &&
                            menuSession.sessionId !== snapshot.sessionId && (_jsxs("button", { ref: updateDecoration ? undefined : menuItemRef, type: "button", role: "menuitem", "data-danger": "true", "aria-disabled": menuDeleteDisabled, onClick: () => {
                                if (menuDeleteDisabled)
                                    return;
                                void deleteSession(menuSession);
                            }, children: [_jsx(TrashIcon, {}), _jsx("span", { children: labels.deleteSession })] }))] })) : null] }) }));
}
function mergeDrawerSessions(snapshot, decorations, archived) {
    const rows = new Map();
    for (const row of snapshot.sessions?.sessions ?? [])
        rows.set(row.sessionId, row);
    for (const loaded of snapshot.loadedSessions) {
        const catalog = rows.get(loaded.sessionId);
        const updatedAt = (Date.parse(catalog?.updatedAt ?? "") || 0) >
            (Date.parse(loaded.updatedAt ?? "") || 0)
            ? catalog?.updatedAt
            : (loaded.updatedAt ?? catalog?.updatedAt);
        rows.set(loaded.sessionId, { ...catalog, ...loaded, updatedAt, loaded });
    }
    for (const [id, metadata] of decorations) {
        const row = rows.get(id);
        if (row || metadata.pinned || metadata.archived)
            rows.set(id, {
                ...metadata,
                ...row,
                title: row?.title ?? metadata.title,
                updatedAt: row?.updatedAt ?? metadata.updatedAt,
            });
    }
    return [...rows.values()]
        .filter((row) => !!row.archived === archived)
        .map((row) => {
        const timestamp = Date.parse(row.updatedAt ?? "");
        return {
            ...row,
            activityTime: timestamp || 0,
            fullTime: Number.isFinite(timestamp)
                ? SESSION_DATE_FORMAT.format(timestamp)
                : undefined,
        };
    })
        .sort((a, b) => Number(!!b.pinned) - Number(!!a.pinned) ||
        b.activityTime - a.activityTime);
}
function activeElementFor(element) {
    const root = element?.getRootNode();
    if (root instanceof Document || root instanceof ShadowRoot) {
        return root.activeElement;
    }
    return document.activeElement;
}
const markdown = new Marked({ gfm: true, breaks: true });
const FOCUSABLE_SELECTOR = 'a[href], button, input, select, textarea, [tabindex]:not([tabindex="-1"])';
const markdownRenderer = new Renderer();
markdownRenderer.html = ({ text }) => escapeHtml(text);
markdownRenderer.image = ({ text }) => `<span class="paui-markdown-image-alt">${escapeHtml(text)}</span>`;
markdownRenderer.checkbox = ({ checked }) => (checked ? "[x] " : "[ ] ");
markdownRenderer.table = function (token) {
    const table = Renderer.prototype.table.call(this, token);
    return `<div class="paui-markdown-table">${table}</div>`;
};
markdownRenderer.link = ({ href, title, tokens }) => {
    const content = escapeHtml(tokens.map((token) => token.raw).join(""));
    if (!safeUrl(href))
        return content;
    return `<a href="${escapeAttribute(href)}" target="_blank" rel="noopener noreferrer"${title ? ` title="${escapeAttribute(title)}"` : ""}>${content}</a>`;
};
markdown.use({ renderer: markdownRenderer });
function renderMarkdown(source) {
    const rendered = markdown.parse(source);
    return DOMPurify.sanitize(rendered, {
        USE_PROFILES: { html: true },
        ADD_ATTR: ["target", "rel"],
        FORBID_TAGS: [
            "style",
            "form",
            "input",
            "button",
            "textarea",
            "select",
            "option",
        ],
        FORBID_ATTR: ["style"],
    });
}
function escapeAttribute(value) {
    return escapeHtml(value).replaceAll('"', "&quot;").replaceAll("'", "&#39;");
}
function escapeHtml(value) {
    return value
        .replaceAll("&", "&amp;")
        .replaceAll("<", "&lt;")
        .replaceAll(">", "&gt;");
}
function safeUrl(value) {
    try {
        const url = new URL(value, globalThis.location?.href ?? "https://example.invalid");
        return ["http:", "https:", "mailto:"].includes(url.protocol);
    }
    catch {
        return false;
    }
}
function controllerKey(controller) {
    const existing = controllerKeys.get(controller);
    if (existing !== undefined)
        return existing;
    const key = ++controllerKeyCounter;
    controllerKeys.set(controller, key);
    return key;
}
function sessionCacheKey(snapshot) {
    if (!snapshot.sessionId)
        return undefined;
    return snapshot.sessionInstanceId
        ? `${snapshot.sessionId}\u0000${snapshot.sessionInstanceId}`
        : snapshot.sessionId;
}
function subscribeOnAnimationFrame(controller, listener) {
    if (typeof globalThis.requestAnimationFrame !== "function") {
        return controller.subscribe(listener);
    }
    let frame;
    let previous = controller.getSnapshot();
    const unsubscribe = controller.subscribe(() => {
        const next = controller.getSnapshot();
        const streaming = previous.phase === "running" && next.phase === "running";
        previous = next;
        if (!streaming) {
            if (frame !== undefined) {
                if (typeof globalThis.cancelAnimationFrame === "function") {
                    globalThis.cancelAnimationFrame(frame);
                }
                frame = undefined;
            }
            listener();
            return;
        }
        if (frame !== undefined)
            return;
        frame = globalThis.requestAnimationFrame(() => {
            frame = undefined;
            listener();
        });
    });
    return () => {
        unsubscribe();
        if (frame !== undefined &&
            typeof globalThis.cancelAnimationFrame === "function") {
            globalThis.cancelAnimationFrame(frame);
        }
    };
}
function planStatus(entries) {
    if (entries.some((entry) => entry.status === "in_progress"))
        return "in_progress";
    if (entries.length && entries.every((entry) => entry.status === "completed"))
        return "completed";
    return "pending";
}
function activityStatus(activity) {
    switch (activity.type) {
        case "tool":
            return activity.status;
        case "plan":
            return planStatus(activity.entries);
        case "terminal":
            return activity.exited ? "completed" : "in_progress";
        case "message":
            return activity.pending ? "pending" : undefined;
        case "unsupported":
            return "unsupported";
        case "context":
        case "notice":
            return undefined;
    }
}
export function formatSessionAge(value, now = Date.now(), format = defaultLabels.sessionAge) {
    if (!value)
        return "";
    const at = new Date(value).valueOf();
    if (Number.isNaN(at))
        return value;
    const minute = 60_000;
    const hour = 60 * minute;
    const day = 24 * hour;
    const diff = Math.max(0, now - at);
    if (diff < minute)
        return format(0, "now");
    if (diff < hour)
        return format(Math.floor(diff / minute), "minute");
    if (diff < day)
        return format(Math.floor(diff / hour), "hour");
    if (diff < 7 * day)
        return format(Math.floor(diff / day), "day");
    if (diff < 30 * day)
        return format(Math.floor(diff / (7 * day)), "week");
    if (diff < 365 * day)
        return format(Math.floor(diff / (30 * day)), "month");
    return format(Math.floor(diff / (365 * day)), "year");
}
function isRecord(value) {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}
function StatusBadge({ status }) {
    return (_jsx("span", { className: "paui-status", "data-status": status, children: status.replaceAll("_", " ") }));
}
function Icon({ children }) {
    return (_jsx("svg", { viewBox: "0 0 20 20", "aria-hidden": "true", focusable: "false", children: children }));
}
const HistoryIcon = () => (_jsx(Icon, { children: _jsx("path", { d: "M3 10a7 7 0 1 0 2-4.9M3 3v4h4M10 6v4l3 2" }) }));
const NewChatIcon = () => (_jsx(Icon, { children: _jsx("path", { d: "M4 4h8a3 3 0 0 1 3 3v4a3 3 0 0 1-3 3H8l-4 3v-3a3 3 0 0 1-1-2V7a3 3 0 0 1 3-3M10 7v5M7.5 9.5h5" }) }));
const CloseIcon = () => (_jsx(Icon, { children: _jsx("path", { d: "m5 5 10 10M15 5 5 15" }) }));
const EllipsisIcon = () => (_jsxs(Icon, { children: [_jsx("circle", { cx: "5", cy: "10", r: "1", fill: "currentColor", stroke: "none" }), _jsx("circle", { cx: "10", cy: "10", r: "1", fill: "currentColor", stroke: "none" }), _jsx("circle", { cx: "15", cy: "10", r: "1", fill: "currentColor", stroke: "none" })] }));
const PinIcon = () => (_jsx(Icon, { children: _jsx("path", { d: "m12 3 5 5-2 1-1.5 4-2 2-2.5-3-5 5 4-6-2.5-2.5 2-2 4-1.5z" }) }));
const ArchiveIcon = () => (_jsxs(Icon, { children: [_jsx("rect", { x: "3", y: "4", width: "14", height: "3", rx: "1" }), _jsx("path", { d: "M4.5 7v9h11V7M8 10h4" })] }));
const FolderIcon = () => (_jsx(Icon, { children: _jsx("path", { d: "M2.5 6V4.5h6l2 2H17v2.2M2.5 7.5h15l-2 8h-12z" }) }));
const TrashIcon = () => (_jsx(Icon, { children: _jsx("path", { d: "M4 6h12M8 3h4l1 3M6 6l1 11h6l1-11M9 9v5M12 9v5" }) }));
const SendIcon = () => (_jsx("svg", { viewBox: "0 0 16 16", "aria-hidden": "true", focusable: "false", children: _jsx("path", { d: "M8.3125.9802c.3552.0729.6665.224 0.9502.4521.2245.1807.4676.4256.7168.6748L14.707 6.8347 13.293 8.2487 9 3.9558v11.0859H7V3.9558L2.707 8.2487 1.293 6.8347l4.7275-4.7276c.2492-.2492.4923-.4941.7168-.6748.2393-.1924.5471-.3883.9502-.4521.2098-.0332.4156-.025.625 0Z", fill: "currentColor" }) }));
const StopIcon = () => (_jsx("svg", { viewBox: "0 0 16 16", "aria-hidden": "true", focusable: "false", children: _jsx("rect", { x: "3", y: "3", width: "10", height: "10", rx: "3", fill: "currentColor" }) }));
const DownIcon = () => (_jsx(Icon, { children: _jsx("path", { d: "m5 8 5 5 5-5" }) }));
const BackIcon = () => (_jsx(Icon, { children: _jsx("path", { d: "m12.5 4.5-5 5 5 5" }) }));
const ChevronIcon = () => (_jsx("svg", { viewBox: "0 0 14 14", "aria-hidden": "true", focusable: "false", children: _jsx("path", { d: "m4 5.5 3 3 3-3" }) }));
const ConfigCheckIcon = () => (_jsx("svg", { viewBox: "0 0 14 14", "aria-hidden": "true", focusable: "false", children: _jsx("path", { d: "m3 7 2.5 2.5L11 4" }) }));
const ToolIcon = () => (_jsx(Icon, { children: _jsx("path", { d: "M12.5 4.2a4 4 0 0 0-5 5L3 13.7 6.3 17l4.5-4.5a4 4 0 0 0 5-5l-2.3 2.3-3.3-3.3 2.3-2.3Z" }) }));
const AgentIcon = () => (_jsxs(Icon, { children: [_jsx("circle", { cx: "10", cy: "5", r: "2" }), _jsx("circle", { cx: "5", cy: "14", r: "2" }), _jsx("circle", { cx: "15", cy: "14", r: "2" }), _jsx("path", { d: "m8.8 6.7-2.6 5.6M11.2 6.7l2.6 5.6M7 14h6" })] }));
const OpenChildIcon = () => (_jsx(Icon, { children: _jsx("path", { d: "M5 5h5v5M10 5 4.5 10.5M9 9h6v6H9" }) }));
const PlanIcon = () => (_jsx(Icon, { children: _jsx("path", { d: "M6 5h10M6 10h10M6 15h10M3 5h.01M3 10h.01M3 15h.01" }) }));
const ThoughtIcon = () => (_jsxs("svg", { className: "paui-think-icon", viewBox: "0 0 14 14", "aria-hidden": "true", focusable: "false", children: [_jsx("path", { d: "M7.06431 5.93342C7.68763 5.93342 8.19307 6.43904 8.19322 7.06233C8.19322 7.68573 7.68772 8.19123 7.06431 8.19123C6.44099 8.19113 5.9354 7.68567 5.9354 7.06233C5.93555 6.43911 6.44108 5.93353 7.06431 5.93342Z", fill: "currentColor" }), _jsx("path", { fillRule: "evenodd", clipRule: "evenodd", d: "M8.6815.963693c1.4354-.516674 2.9451-.588864 3.8818.347657.9367.9367.8644 2.44641.3477 3.88184-.1984.55112-.4724 1.12477-.8145 1.7041.4004.64909.7176 1.29289.9395 1.90918.5167 1.43543.5891 2.94513-.3477 3.88183-.9367.9367-2.4463.8644-3.8818.3477-.61628-.2219-1.26009-.5391-1.90918-.9395-.57935.3421-1.15297.616-1.7041.8145-1.43545.5166-2.94512.589-3.88184-.3477-.936521-.9367-.864331-2.4465-.347656-3.88188.208126-.57809.499486-1.18084.865236-1.78907-.30714-.53529-.55661-1.06415-.74024-1.57421C.572068 3.88278.499714 2.37306 1.43638 1.43635c.9367-.936695 2.44642-.864306 3.88184-.34766.51006.18363 1.03893.43311 1.57421.74024.60823-.36575 1.21098-.65712 1.78907-.865237ZM11.3573 8.01154c-.449.61099-.9672 1.21719-1.54787 1.79786-.58066.5807-1.18688 1.0989-1.79785 1.5478.41412.2269.81712.4115 1.20117.5499 1.33285.4797 2.21185.3476 2.62695-.0674.4151-.4151.5472-1.2941.0674-2.62698-.1383-.38406-.323-.78704-.5498-1.20118ZM2.56529 8.02912c-.19185.3641-.35034.71884-.47266 1.0586-.47972 1.33268-.34751 2.21178.06738 2.62698.41504.415 1.29414.5471 2.62696.0674.3236-.1165.66089-.2657 1.00683-.4454-.5448-.4144-1.08458-.8834-1.60351-1.4023-.61451-.61453-1.1586-1.25807-1.625-1.90528Zm4.34179-4.78222c-.66643.45789-1.34248 1.01631-1.99316 1.66699-.65067.65067-1.2091 1.32674-1.66699 1.99316.47981.7262 1.08084 1.46754 1.79199 2.17871.61051.61051 1.24291 1.14074 1.86914 1.58204.68562-.4653 1.38274-1.03704 2.05273-1.70704.67001-.67001 1.24171-1.3671 1.70701-2.05273-.4413-.62623-.97149-1.25863-1.58201-1.86914-.71117-.71116-1.45251-1.31217-2.17871-1.79199Zm4.80762-1.08692c-.4151-.41489-1.2943-.5471-2.62695-.06738-.3394.12219-.69393.28011-1.05762.47168.64715.46637 1.28982 1.01152 1.9043 1.62598.51897.51894.98787 1.0587 1.40237 1.60351.1796-.34592.3288-.68325.4453-1.00683.4797-1.33278.3476-2.21192-.0674-2.62696ZM4.91197 2.2176c-1.33275-.47972-2.21193-.34765-2.62696.06738-.415.41505-.5471 1.29422-.06738 2.62696.09946.27628.22349.56233.36914.85546.43254-.5787.92797-1.1516 1.47852-1.70214.55055-.55056 1.12343-1.04598 1.70214-1.47852-.29312-.14564-.57919-.26968-.85546-.36914Z", fill: "currentColor" })] }));
const ReadToolIcon = () => (_jsx(Icon, { children: _jsx("path", { d: "M5 3h10v14H5zM8 7h4M8 10h4" }) }));
const SearchToolIcon = () => (_jsxs(Icon, { children: [_jsx("circle", { cx: "8.5", cy: "8.5", r: "5.5" }), _jsx("path", { d: "m12.5 12.5 4 4" })] }));
const TerminalIcon = () => (_jsx(Icon, { children: _jsx("path", { d: "m4 6 4 4-4 4M10 14h6" }) }));
const ShieldIcon = () => (_jsx(Icon, { children: _jsx("path", { d: "M10 2 16 5v5c0 4-2.5 6.5-6 8-3.5-1.5-6-4-6-8V5l6-3Zm-2 8 1.5 1.5L13 8" }) }));
const LinkIcon = () => (_jsx(Icon, { children: _jsx("path", { d: "M8 12 12 8M6.5 13.5l-1 1a3 3 0 0 1-4-4l3-3a3 3 0 0 1 4 0M13.5 6.5l1-1a3 3 0 0 1 4 4l-3 3a3 3 0 0 1-4 0" }) }));
const FileIcon = () => (_jsx(Icon, { children: _jsx("path", { d: "M5 2h7l4 4v12H5V2Zm7 0v5h4" }) }));
const DiffIcon = () => (_jsx(Icon, { children: _jsx("path", { d: "M5 3v14M3 5l2-2 2 2M15 17V3M13 15l2 2 2-2M9 7h3M9 13h3" }) }));
const ContextIcon = () => (_jsx(Icon, { children: _jsx("path", { d: "M6 5h10v10H6zM3 8v9h9" }) }));
const InfoIcon = () => (_jsxs(Icon, { children: [_jsx("circle", { cx: "10", cy: "10", r: "7" }), _jsx("path", { d: "M10 9v5M10 6h.01" })] }));
const WarningIcon = () => (_jsxs(Icon, { children: [_jsx("path", { d: "M10 2 19 18H1L10 2Z" }), _jsx("path", { d: "M10 7v5M10 15h.01" })] }));
const SparkIcon = () => (_jsx(Icon, { children: _jsx("path", { d: "m10 2 1.5 4.5L16 8l-4.5 1.5L10 14l-1.5-4.5L4 8l4.5-1.5L10 2ZM15.5 13l.7 2.3 2.3.7-2.3.7-.7 2.3-.7-2.3-2.3-.7 2.3-.7.7-2.3Z" }) }));
const FormIcon = () => (_jsx(Icon, { children: _jsx("path", { d: "M4 3h12v14H4zM7 7h6M7 10h6M7 13h3" }) }));
//# sourceMappingURL=Chat.js.map