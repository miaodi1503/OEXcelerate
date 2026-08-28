import { HttpAgent } from "@ag-ui/client";

/**
 * Resolve the AG-UI backend endpoint.
 *
 * Priority:
 *  1. `VITE_AGUI_URL` — build-time override for local dev (point straight at
 *     the translator, e.g. http://localhost:8090/oexcelerate).
 *  2. `window.RUNTIME_CONFIG.AGUI_URL` — injected by the BFF `/config.js`.
 *  3. Same-origin `/oexcelerate` — the BFF proxies this to the upstream and injects
 *     the user's token server-side, so the browser stays token-free.
 */
export function resolveAguiUrl(): string {
    const buildTime = import.meta.env.VITE_AGUI_URL?.trim();
    if (buildTime) return buildTime;

    const runtime = window.RUNTIME_CONFIG?.AGUI_URL?.trim();
    if (runtime) return runtime;

    return "/oexcelerate";
}

/**
 * Create an AG-UI agent bound to the oexcelerate workflow backend.
 *
 * A single `HttpAgent` instance keeps a stable `threadId` and accumulates the
 * message history across turns, which the backend threads natively into the
 * workflow so it keeps conversational context. Requests are same-origin to the
 * BFF (credentials: the session cookie), so no bearer token is set here.
 */
export function createoexcelerateAgent(): HttpAgent {
    return new HttpAgent({ url: resolveAguiUrl() });
}

