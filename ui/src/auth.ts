// Client-side auth helper for the BFF model.
//
// The browser holds **no tokens**. Sign-in, token acquisition, and refresh all
// happen server-side in the BFF (see ui/server/index.mjs). This module just
// asks the BFF who the user is (`/auth/me`) and navigates to the server-driven
// sign-in / sign-out routes. That keeps access tokens out of browser-reachable
// storage — the main hardening win of the BFF pattern for a oexcelerate app.

export interface AuthState {
    /** Whether auth is enforced at all (false in local dev). */
    enabled: boolean;
    /** Whether the current user has a valid server-side session. */
    authenticated: boolean;
    /** Display name of the signed-in user, if any. */
    name: string | null;
}

/**
 * Ask the BFF for the current auth state.
 *
 * If the endpoint is unreachable (e.g. local Vite dev with no BFF in front),
 * we fail open to "auth disabled" so the dev experience is unchanged.
 */
export async function fetchAuthState(): Promise<AuthState> {
    try {
        const res = await fetch("/auth/me", { credentials: "same-origin" });
        if (!res.ok) return { enabled: false, authenticated: true, name: null };
        const body = (await res.json()) as Partial<AuthState>;
        return {
            enabled: Boolean(body.enabled),
            authenticated: Boolean(body.authenticated),
            name: body.name ?? null,
        };
    } catch {
        return { enabled: false, authenticated: true, name: null };
    }
}

/** Start a server-driven sign-in (full-page navigation to the BFF). */
export function signIn(): void {
    window.location.href = "/auth/login";
}

/** Sign out and clear the server-side session (full-page navigation). */
export function signOut(): void {
    window.location.href = "/auth/logout";
}
