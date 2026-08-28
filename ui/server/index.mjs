// =============================================================================
// Backend-for-Frontend (BFF) for the oexcelerate app.
//
// This server:
//   1. Serves the built React bundle (dist/).
//   2. Owns the Entra sign-in (OpenID Connect auth-code + PKCE) as a
//      **confidential client** — tokens live server-side, NEVER in the browser.
//   3. Proxies the AG-UI SSE stream at /oexcelerate, injecting the user's access
//      token as a bearer header server-side so the browser is same-origin and
//      token-free (mitigates XSS token theft — important for a oexcelerate app).
//
// Auth is **secret-less**: the confidential client authenticates to Entra with
// a *federated* credential backed by this container's user-assigned managed
// identity (workload identity federation), so no client secret is stored
// anywhere — consistent with the platform's "managed identity, no keys" model.
//
// Session state (MSAL token cache + the signed-in account) is kept in-process,
// keyed by an opaque httpOnly cookie. This is intentionally simple for a
// template: it requires a single replica (or sticky sessions). For horizontal
// scale, swap the in-memory Map for a distributed store (Redis / Cosmos) via an
// MSAL DistributedCachePlugin. See README "Production frontend (BFF)".
// =============================================================================

import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import path from "node:path";

import express from "express";
import cookieParser from "cookie-parser";
import multer from "multer";
import { BlobServiceClient } from "@azure/storage-blob";
import { ConfidentialClientApplication, CryptoProvider } from "@azure/msal-node";
import { DefaultAzureCredential, ManagedIdentityCredential } from "@azure/identity";

// --- Configuration ----------------------------------------------------------
const PORT = parseInt(process.env.PORT ?? "8080", 10);
const AUTH_ENABLED = (process.env.AUTH_ENABLED ?? "false").toLowerCase() === "true";

// The app the *user* signs into (confidential web client). Its FIC trusts the
// managed identity below, so no secret is needed.
const WEB_CLIENT_ID = process.env.WEB_CLIENT_ID ?? "";
// Entra authority, e.g. https://login.microsoftonline.com/<tenantId>
const AUTHORITY = process.env.AUTH_AUTHORITY ?? "";
// Delegated scope requested for the gateway API, e.g.
// api://oexcelerate-agent-gateway/Agent.Access
const GATEWAY_SCOPE = process.env.GATEWAY_SCOPE ?? "";
// clientId of the user-assigned managed identity used as the federated
// credential (client assertion). Empty => system-assigned identity.
const UAMI_CLIENT_ID = process.env.AZURE_CLIENT_ID ?? "";
// Upstream AG-UI endpoint the BFF forwards runs to (APIM Layer-0 edge in prod,
// or the translator directly for local dev).
const UPSTREAM_AGUI_URL = process.env.UPSTREAM_AGUI_URL ?? "http://localhost:8090/oexcelerate";
// This app's public origin, used to build the OAuth redirect URI. When unset it
// is derived per-request from the incoming Host header.
const PUBLIC_ORIGIN = (process.env.PUBLIC_ORIGIN ?? "").replace(/\/$/, "");

const SESSION_COOKIE = "oexcelerate_sid";
const SCOPES = GATEWAY_SCOPE ? [GATEWAY_SCOPE] : [];

// --- Federated (secret-less) client assertion -------------------------------
// The managed identity mints a token for the Entra token-exchange audience;
// MSAL presents it as the client assertion. Cached until near expiry.
const miCredential = AUTH_ENABLED
    ? new ManagedIdentityCredential(UAMI_CLIENT_ID ? { clientId: UAMI_CLIENT_ID } : undefined)
    : null;

async function getClientAssertion() {
    const token = await miCredential.getToken("api://AzureADTokenExchange/.default");
    return token.token;
}

// --- Server-side blob access for citation previews --------------------------
// Citation tokens decode to a *private* source blob URL. The browser must never
// receive a SAS; instead this BFF fetches the blob bytes itself using a managed
// identity (RBAC: "Storage Blob Data Reader") and streams them back same-origin.
// DefaultAzureCredential resolves to the container's managed identity in Azure
// and to `az login` during local dev, keeping the flow secret-less.
const STORAGE_SCOPE = "https://storage.azure.com/.default";
const STORAGE_API_VERSION = "2021-08-06";
const blobCredential = new DefaultAzureCredential(
    UAMI_CLIENT_ID ? { managedIdentityClientId: UAMI_CLIENT_ID } : undefined
);
/** @type {{ token: string, expiresOnTimestamp: number } | null} */
let cachedStorageToken = null;
async function getStorageToken() {
    const now = Date.now();
    if (cachedStorageToken && cachedStorageToken.expiresOnTimestamp - now > 60_000) {
        return cachedStorageToken.token;
    }
    const result = await blobCredential.getToken(STORAGE_SCOPE);
    cachedStorageToken = result;
    return result.token;
}

// Decode a base64url (or standard base64) segment, tolerating missing padding.
function decodeBase64Url(input) {
    try {
        let normalized = input.replace(/-/g, "+").replace(/_/g, "/");
        const mod = normalized.length % 4;
        if (mod === 1) return undefined; // never valid base64
        if (mod) normalized += "=".repeat(4 - mod);
        return Buffer.from(normalized, "base64").toString("utf8");
    } catch {
        return undefined;
    }
}

// Parse a Foundry citation token of the shape
//   <hexDocHash>_<base64url(sourceURL)><page>_text_sections_<sectionIndex>
// into the private source URL and the Foundry page index. Mirrors the
// browser-side decoder in src/chat/citations.ts.
function parseCitationToken(token) {
    const raw = String(token).trim();
    // Strip the `_text_sections_<n>` suffix and the leading hex doc hash.
    let core = raw.replace(/_text_sections?_\d+.*$/i, "");
    core = core.replace(/^[0-9a-f]{6,}_/i, "");
    // Recover the longest base64 prefix that yields a clean http(s) URL; the
    // remaining trailing chars (before `_text_sections_`) carry the page index.
    let url;
    let pagePart = "";
    for (let end = core.length; end >= 12; end--) {
        const decoded = decodeBase64Url(core.slice(0, end));
        if (!decoded) continue;
        if (!/^https?:\/\//i.test(decoded)) continue;
        if (/[\u0000-\u001f\u007f]/.test(decoded)) continue;
        if (/\.[a-z0-9]{2,5}$/i.test(decoded)) {
            url = decoded;
            pagePart = core.slice(end);
            break; // fully-formed decode (ends in a file extension)
        }
        if (!url) {
            url = decoded; // largest-end fallback
            pagePart = core.slice(end);
        }
    }
    // The Foundry page index is 0-based; PDF viewers (`#page=`) are 1-based.
    const pageMatch = pagePart.match(/^(\d+)/);
    const foundryPage = pageMatch ? Number.parseInt(pageMatch[1], 10) : undefined;
    const citedPage = Number.isInteger(foundryPage) && foundryPage >= 0 ? foundryPage + 1 : undefined;
    return { url, citedPage };
}

// --- In-memory session store (see file header for the scale caveat) ----------
/** @type {Map<string, { tokenCache?: string, account?: import("@azure/msal-node").AccountInfo, verifier?: string, state?: string }>} */
const sessions = new Map();

function getSession(req, res, create = false) {
    let sid = req.cookies?.[SESSION_COOKIE];
    if (sid && sessions.has(sid)) return { sid, data: sessions.get(sid) };
    if (!create) return null;
    sid = randomUUID();
    const data = {};
    sessions.set(sid, data);
    res.cookie(SESSION_COOKIE, sid, {
        httpOnly: true,
        secure: true,
        sameSite: "lax",
        path: "/",
    });
    return { sid, data };
}

// Build a per-session confidential client whose MSAL token cache is bound to
// that session (so concurrent users never share tokens).
function buildCca(sessionData) {
    return new ConfidentialClientApplication({
        auth: {
            clientId: WEB_CLIENT_ID,
            authority: AUTHORITY,
            clientAssertion: getClientAssertion,
        },
        cache: {
            cachePlugin: {
                beforeCacheAccess: async (ctx) => {
                    ctx.tokenCache.deserialize(sessionData.tokenCache ?? "");
                },
                afterCacheAccess: async (ctx) => {
                    if (ctx.cacheHasChanged) sessionData.tokenCache = ctx.tokenCache.serialize();
                },
            },
        },
    });
}

function originFor(req) {
    if (PUBLIC_ORIGIN) return PUBLIC_ORIGIN;
    const proto = req.headers["x-forwarded-proto"] ?? req.protocol;
    return `${proto}://${req.headers.host}`;
}

const app = express();
const upload = multer({
    storage: multer.memoryStorage(),
    limits: {
        files: 10,
        fileSize: 25 * 1024 * 1024,
    },
});
app.use(cookieParser());

// --- Runtime config for the browser -----------------------------------------
// Only non-secret, client-relevant values. The browser never receives auth
// client ids/authority/scope anymore — auth is entirely server-side.
app.get("/config.js", (_req, res) => {
    res.type("application/javascript").set("Cache-Control", "no-store").send(
        `window.RUNTIME_CONFIG = { AGUI_URL: "/oexcelerate", AUTH_ENABLED: "${AUTH_ENABLED}" };\n`
    );
});

// --- Auth endpoints ----------------------------------------------------------
app.get("/auth/login", async (req, res) => {
    if (!AUTH_ENABLED) return res.redirect("/");
    try {
        const { sid, data } = getSession(req, res, true);
        const crypto = new CryptoProvider();
        const { verifier, challenge } = await crypto.generatePkceCodes();
        const state = crypto.base64Encode(randomUUID());
        data.verifier = verifier;
        data.state = state;
        sessions.set(sid, data);

        const cca = buildCca(data);
        const url = await cca.getAuthCodeUrl({
            scopes: SCOPES,
            redirectUri: `${originFor(req)}/auth/callback`,
            codeChallenge: challenge,
            codeChallengeMethod: "S256",
            state,
        });
        res.redirect(url);
    } catch (err) {
        console.error("login error", err);
        res.status(500).send("Sign-in failed to start.");
    }
});

app.get("/auth/callback", async (req, res) => {
    if (!AUTH_ENABLED) return res.redirect("/");
    const session = getSession(req, res, false);
    if (!session) return res.status(400).send("No sign-in session; please try again.");
    const { data } = session;
    try {
        if (!req.query.code || req.query.state !== data.state) {
            return res.status(400).send("Invalid sign-in state.");
        }
        const cca = buildCca(data);
        const result = await cca.acquireTokenByCode({
            code: String(req.query.code),
            scopes: SCOPES,
            redirectUri: `${originFor(req)}/auth/callback`,
            codeVerifier: data.verifier,
        });
        data.account = result.account ?? undefined;
        delete data.verifier;
        delete data.state;
        res.redirect("/");
    } catch (err) {
        console.error("callback error", err);
        res.status(500).send("Sign-in failed.");
    }
});

app.get("/auth/me", (req, res) => {
    if (!AUTH_ENABLED) return res.json({ authenticated: true, name: "Local dev", enabled: false });
    const session = getSession(req, res, false);
    const account = session?.data.account;
    res.json({
        authenticated: Boolean(account),
        name: account?.name ?? account?.username ?? null,
        enabled: true,
    });
});

app.get("/auth/logout", (req, res) => {
    const session = getSession(req, res, false);
    if (session) sessions.delete(session.sid);
    res.clearCookie(SESSION_COOKIE, { path: "/" });
    if (!AUTH_ENABLED) return res.redirect("/");
    const logout = `${AUTHORITY}/oauth2/v2.0/logout?post_logout_redirect_uri=${encodeURIComponent(originFor(req))}`;
    res.redirect(logout);
});

// --- AG-UI SSE proxy ---------------------------------------------------------
// Buffers the request body (the full AG-UI thread), injects the user's access
// token server-side, forwards to the upstream, and streams the SSE response
// straight back. The browser never sees a token and stays same-origin.
app.all("/oexcelerate", express.raw({ type: () => true, limit: "8mb" }), async (req, res) => {
    let authorization;
    if (AUTH_ENABLED) {
        const session = getSession(req, res, false);
        const account = session?.data.account;
        if (!account) return res.status(401).json({ detail: "Not signed in" });
        try {
            const cca = buildCca(session.data);
            const token = await cca.acquireTokenSilent({ account, scopes: SCOPES });
            authorization = `Bearer ${token.accessToken}`;
        } catch (err) {
            console.error("token refresh failed", err);
            return res.status(401).json({ detail: "Session expired; sign in again" });
        }
    }

    const headers = {
        "Content-Type": req.headers["content-type"] ?? "application/json",
        Accept: req.headers["accept"] ?? "text/event-stream",
    };
    if (authorization) headers.Authorization = authorization;

    try {
        const upstream = await fetch(UPSTREAM_AGUI_URL, {
            method: req.method,
            headers,
            body: req.method === "GET" || req.method === "HEAD" ? undefined : req.body,
        });

        res.status(upstream.status);
        const contentType = upstream.headers.get("content-type");
        if (contentType) res.set("Content-Type", contentType);
        res.set("Cache-Control", "no-cache");
        res.flushHeaders?.();

        if (!upstream.body) return res.end();
        for await (const chunk of upstream.body) res.write(chunk);
        res.end();
    } catch (err) {
        console.error("upstream proxy error", err);
        if (!res.headersSent) res.status(502).json({ detail: "Upstream unreachable" });
        else res.end();
    }
});

// --- Citation source PDF proxy (BFF) ----------------------------------------
// GET /oexcelerate/cached/<token> — resolves a Foundry citation token to its
// private source blob, authenticates to storage with the managed identity, and
// streams the PDF bytes back as `application/pdf`. No SAS ever reaches the
// browser and the request is same-origin (no CORS). An optional `X-Cited-Page`
// response header tells the viewer which page to open at.
app.get("/oexcelerate/cached/:token", async (req, res) => {
    const { url, citedPage } = parseCitationToken(req.params.token);
    if (!url) {
        return res.status(400).json({ content: "Could not resolve the citation source." });
    }

    // SSRF guard: only ever fetch https Azure blob endpoints.
    let source;
    try {
        source = new URL(url);
    } catch {
        return res.status(400).json({ content: "Invalid citation source URL." });
    }
    if (source.protocol !== "https:" || !/\.blob\.core\.windows\.net$/i.test(source.hostname)) {
        return res.status(400).json({ content: "Unsupported citation source." });
    }

    try {
        const token = await getStorageToken();
        const upstream = await fetch(source.toString(), {
            headers: {
                Authorization: `Bearer ${token}`,
                "x-ms-version": STORAGE_API_VERSION,
            },
        });

        if (!upstream.ok) {
            const status = upstream.status === 404 ? 404 : 502;
            return res
                .status(status)
                .json({ content: `Source document unavailable (${upstream.status}).` });
        }

        // Always present as a PDF so the viewer renders it inline; the blob may
        // report application/octet-stream depending on how it was uploaded.
        res.status(200);
        res.set("Content-Type", "application/pdf");
        const length = upstream.headers.get("content-length");
        if (length) res.set("Content-Length", length);
        res.set("Cache-Control", "private, max-age=300");
        if (citedPage !== undefined) res.set("X-Cited-Page", String(citedPage));
        res.flushHeaders?.();

        if (!upstream.body) return res.end();
        for await (const chunk of upstream.body) res.write(chunk);
        res.end();
    } catch (err) {
        console.error("citation blob fetch error", err);
        if (!res.headersSent) {
            res.status(502).json({ content: "Failed to load the source document." });
        } else {
            res.end();
        }
    }
});

// --- File upload route ------------------------------------------------------
app.post("/upload", upload.array("files", 10), async (req, res) => {
    const files = Array.isArray(req.files) ? req.files : [];
    if (!files.length) {
        return res.status(400).json({ error: "No files were uploaded." });
    }

    const configuredContainer = (process.env.AZURE_STORAGE_CONTAINER_NAME ?? "").trim();
    const requestedContainer = String(req.body?.container ?? "").trim();
    const containerName = requestedContainer || configuredContainer;
    if (!containerName) {
        return res.status(400).json({
            error: "No Azure storage container is configured. Set AZURE_STORAGE_CONTAINER_NAME.",
        });
    }

    const storageUrl = (process.env.AZURE_STORAGE_ACCOUNT_URL ?? "").trim();
    if (!storageUrl) {
        return res.status(500).json({
            error: "Missing AZURE_STORAGE_ACCOUNT_URL. Set the Azure Storage account URL in App Service settings.",
        });
    }

    try {
        const credential = new DefaultAzureCredential();
        const blobService = new BlobServiceClient(storageUrl, credential);
        const containerClient = blobService.getContainerClient(containerName);

        const uploaded = [];
        for (const file of files) {
            const filename = String(file.originalname || "upload.bin").replace(/[\\/]+/g, "_");
            const blockClient = containerClient.getBlockBlobClient(filename);
            await blockClient.uploadData(file.buffer, {
                blobHTTPHeaders: {
                    blobContentType: file.mimetype || "application/octet-stream",
                },
            });
            uploaded.push({ name: filename, size: file.size });
        }

        return res.status(200).json({ uploaded, container: containerName });
    } catch (err) {
        console.error("upload error", err);
        const notFound = err?.statusCode === 404;
        return res.status(notFound ? 400 : 500).json({
            error: notFound
                ? `Container "${containerName}" does not exist.`
                : "Upload failed. Ensure the App Service identity has Storage Blob Data Contributor access.",
        });
    }
});

// --- Static bundle + SPA fallback -------------------------------------------
const distDir = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "dist");
app.use(express.static(distDir));
app.get("*", (_req, res) => res.sendFile(path.join(distDir, "index.html")));

app.listen(PORT, () => {
    console.log(
        `oexcelerate BFF listening on :${PORT} (auth=${AUTH_ENABLED ? "on" : "off"}) -> ${UPSTREAM_AGUI_URL}`
    );
});
