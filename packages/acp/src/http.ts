import "./zod-csp-init.js";
import { createHttpStream } from "@agentclientprotocol/sdk/experimental/http-client";
import { SessionError } from "@pretty-aui/session";
import {
  resolveMaxMessageBytes,
  type AcpConnector,
  type AcpWireStream,
} from "./transport.js";

export interface StreamableHttpConnectorOptions {
  readonly headers?: Readonly<Record<string, string>>;
  readonly cookies?: "include" | "omit";
  readonly fetch?: typeof globalThis.fetch;
  readonly maxMessageBytes?: number;
}

/**
 * Isolated Streamable HTTP ACP connector (`@pretty-aui/acp/http`).
 * Enforces manual same-origin redirect verification (<= 5 redirects, rejecting browser
 * `opaqueredirect` and cross-origin `Location` headers) so authorization headers never cross origins.
 */
export function createStreamableHttpConnector(
  url: string,
  options: StreamableHttpConnectorOptions = {},
): AcpConnector {
  const fetchImpl = createSameOriginFetch(
    url,
    options.fetch ?? globalThis.fetch,
  );
  const maxMessageBytes = resolveMaxMessageBytes(options.maxMessageBytes);

  return {
    maxMessageBytes,
    open({ signal }) {
      return createHttpStream(url, {
        fetch: (input, init) =>
          fetchImpl(input, {
            ...init,
            signal: init?.signal ?? signal,
          }),
        ...(options.headers ? { headers: { ...options.headers } } : {}),
        ...(options.cookies ? { cookies: options.cookies } : {}),
      }) as unknown as AcpWireStream;
    },
  };
}

function createSameOriginFetch(
  endpoint: string,
  fetchImpl: typeof globalThis.fetch | undefined,
): typeof globalThis.fetch {
  if (!fetchImpl) {
    throw new SessionError(
      "INVALID_CONFIGURATION",
      "Streamable HTTP requires a fetch implementation",
      { phase: "transport/http" },
    );
  }

  let endpointUrl: URL;
  try {
    endpointUrl = new URL(
      endpoint,
      typeof globalThis.location === "undefined"
        ? undefined
        : globalThis.location.href,
    );
  } catch (cause) {
    throw new SessionError(
      "INVALID_CONFIGURATION",
      `ACP HTTP endpoint must be an absolute URL: ${endpoint}`,
      { cause, phase: "transport/http" },
    );
  }

  return async (input, init) => {
    let requestUrl = resolveRequestUrl(input, endpointUrl);
    for (let redirects = 0; redirects <= 5; redirects += 1) {
      const response = await fetchImpl(input, { ...init, redirect: "manual" });
      if (response.type === "opaqueredirect") {
        throw new SessionError(
          "INVALID_CONFIGURATION",
          "ACP HTTP redirects are opaque in browsers; configure a redirect-free endpoint",
          { phase: "transport/redirect" },
        );
      }
      if (response.status < 300 || response.status > 399) {
        return response;
      }
      const location = response.headers.get("location");
      if (!location) return response;

      const redirected = new URL(location, requestUrl);
      if (redirected.origin !== endpointUrl.origin) {
        throw new SessionError(
          "INVALID_CONFIGURATION",
          `ACP HTTP redirect crossed an origin boundary: ${redirected.origin}`,
          { phase: "transport/redirect" },
        );
      }
      if (redirects === 5) {
        throw new SessionError(
          "INVALID_CONFIGURATION",
          "ACP HTTP exceeded the 5-redirect limit",
          { phase: "transport/redirect" },
        );
      }
      input = redirected.href;
      requestUrl = redirected;
    }
    throw new SessionError(
      "INVALID_CONFIGURATION",
      "Unreachable HTTP redirect state",
      { phase: "transport/redirect" },
    );
  };
}

function resolveRequestUrl(input: RequestInfo | URL, fallback: URL): URL {
  if (typeof input === "string") return new URL(input, fallback);
  if (input instanceof URL) return input;
  return new URL(input.url, fallback);
}
