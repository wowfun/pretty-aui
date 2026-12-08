# `@pretty-aui/acp` Subtree Rules

- Every public entrypoint (`src/index.ts`, `src/transport.ts`, `src/http.ts`) must import `./zod-csp-init.js` as its very first import statement, and `package.json` must list `"./dist/zod-csp-init.js"` in `"sideEffects"`.
- Zero DOM access or UI strings; project wire tool calls into `@pretty-aui/session`'s `SessionToolItem`.
- Keep transport admission `O(1)` (`string.length <= maxMessageBytes` on WebSocket frames, single `JSON.stringify` on outbound WebSocket sends); never re-serialize decoded streams or walk parsed JSON trees on per-token hot paths.
- Keep `createStreamableHttpConnector` isolated in `src/http.ts` so WebSocket-only consumers do not bundle HTTP redirect code.
