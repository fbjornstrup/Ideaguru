/**
 * "clerk" is the real sign-in used everywhere the app is deployed.
 * "dev" is a local stand-in for development and automated tests: it trusts a
 * cookie, so it must never be reachable on a deployed site.
 */
export type AuthMode = "clerk" | "dev";

export const AUTH_MODE: AuthMode = process.env.NEXT_PUBLIC_AUTH_MODE === "dev" ? "dev" : "clerk";

export const DEV_USER_COOKIE = "ideaguru_dev_user";
