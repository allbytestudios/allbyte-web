import type { Tier } from "./tier";

const API = "https://api.allbyte.studio";

export interface User {
  userId: string;
  email: string;
  username: string;
  /** One of the 5 enum values from src/lib/tier.ts. May still be string|null
   *  on legacy responses from before the backend refactor. */
  tier: Tier | string | null;
  stripeCustomerId: string | null;
  notificationPreferences: Record<string, boolean> | null;
}

class AuthStore {
  currentUser = $state<User | null>(null);
  authToken = $state<string | null>(null);
  authReady = $state(false);
}

export const auth = new AuthStore();

export function oauthLogin(provider: "google" | "discord" | "patreon") {
  // The login always comes back to "/", the studio's page. Remember where it
  // started, so that someone who logs in from the game's page gets back there.
  try { sessionStorage.setItem("allbyte_login_from", window.location.pathname); } catch { /* lands on "/" */ }
  window.location.href = `${API}/auth/oauth/${provider}`;
}

export async function initAuth() {
  // Auto-login as admin on any dev build (import.meta.env.DEV is always
  // false in production bundles, so this never leaks to prod). Hostname is
  // intentionally NOT checked — dev servers accessed via host.docker.internal,
  // LAN IPs, or tunneling (e.g., Playwright from a container) all need this
  // to work so test automation gets the full admin surface by default.
  if (import.meta.env.DEV) {
    auth.currentUser = {
      userId: "dev-local",
      email: "dev@localhost",
      username: "dev",
      tier: "admin",
      stripeCustomerId: null,
      notificationPreferences: null,
    };
    auth.authToken = "dev-local-token";
    auth.authReady = true;
    return;
  }

  // Check for OAuth callback token in URL hash
  const hash = window.location.hash;
  let cameFromLogin = false;
  if (hash) {
    const params = new URLSearchParams(hash.substring(1));
    const oauthToken = params.get("token");
    // Clear hash from URL immediately
    history.replaceState(null, "", window.location.pathname + window.location.search);
    if (oauthToken) {
      localStorage.setItem("allbyte_token", oauthToken);
      cameFromLogin = true;
    }
  }

  const token = localStorage.getItem("allbyte_token");
  if (!token) {
    auth.authReady = true;
    return;
  }
  try {
    const resp = await fetch(`${API}/auth/me`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (resp.ok) {
      const data = await resp.json();
      auth.currentUser = data.user;
      auth.authToken = token;
    } else {
      localStorage.removeItem("allbyte_token");
    }
  } catch {
    // API unreachable
  }
  auth.authReady = true;

  if (cameFromLogin && auth.currentUser) {
    // No starting page is recorded when the login began on the game's own
    // address, which has its own storage. Lead those players to the game.
    let from: string | null = "/play/";
    try {
      from = sessionStorage.getItem("allbyte_login_from") ?? from;
      sessionStorage.removeItem("allbyte_login_from");
    } catch { /* stay here */ }
    if (from && /^\/(?!\/)/.test(from) && from !== window.location.pathname) {
      window.location.replace(from);
      return;
    }
  }

  // Handle pending action from OAuth redirect
  if (auth.currentUser) {
    const pending = sessionStorage.getItem("allbyte_pending_action");
    if (pending) {
      sessionStorage.removeItem("allbyte_pending_action");
      if (pending === "subscribe") {
        window.location.href = "/subscribe/";
      }
    }
  }
}


export async function saveNotificationPrefs(
  preferences: Record<string, boolean> | null
): Promise<string | null> {
  const token = localStorage.getItem("allbyte_token");
  if (!token) return "Not authenticated";
  const resp = await fetch(`${API}/auth/notification-prefs`, {
    method: "PUT",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({ preferences }),
  });
  if (!resp.ok) {
    const data = await resp.json();
    return data.error || "Failed to save preferences";
  }
  if (auth.currentUser) {
    auth.currentUser = { ...auth.currentUser, notificationPreferences: preferences };
  }
  return null;
}

export function logout() {
  localStorage.removeItem("allbyte_token");
  auth.authToken = null;
  auth.currentUser = null;
}

export function devLogin(tier: string) {
  auth.currentUser = {
    userId: "dev-local",
    email: "dev@localhost",
    username: "dev",
    tier,
    stripeCustomerId: null,
    notificationPreferences: null,
  };
  auth.authToken = "dev-local-token";
  auth.authReady = true;
}
