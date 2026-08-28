/// <reference types="vite/client" />

interface ImportMetaEnv {
    readonly VITE_AGUI_URL?: string;
}

interface ImportMeta {
    readonly env: ImportMetaEnv;
}

// Runtime config served by the BFF at /config.js. Only non-secret, client-
// relevant values — auth is entirely server-side, so no client id/scope here.
interface Window {
    RUNTIME_CONFIG?: {
        AGUI_URL?: string;
        AUTH_ENABLED?: string;
    };
}
