import { clerkMiddleware, createRouteMatcher } from "@clerk/nextjs/server";
import { NextResponse, type NextRequest } from "next/server";
import { AUTH_MODE, DEV_USER_COOKIE } from "@/lib/auth/mode";

/**
 * Runs before every page: people who are not signed in are sent to sign-in.
 * API routes are left alone here because each of them checks the user itself
 * and answers with a clean "401" instead of a redirect.
 */
const PUBLIC_PATHS = ["/sign-in", "/sign-up", "/privacy", "/api/"];
const isPublic = (pathname: string) =>
  PUBLIC_PATHS.some((path) => pathname === path || pathname.startsWith(path.endsWith("/") ? path : `${path}/`));

const isPublicRoute = createRouteMatcher(["/sign-in(.*)", "/sign-up(.*)", "/privacy", "/api/(.*)"]);

const clerkProxy = clerkMiddleware(
  async (auth, request) => {
    if (!isPublicRoute(request)) await auth.protect();
  },
  { signInUrl: "/sign-in", signUpUrl: "/sign-up" },
);

function devProxy(request: NextRequest) {
  if (process.env.VERCEL) return new NextResponse("Sign-in is not configured.", { status: 503 });
  const { pathname } = request.nextUrl;
  if (isPublic(pathname) || request.cookies.get(DEV_USER_COOKIE)?.value) return NextResponse.next();
  return NextResponse.redirect(new URL("/sign-in", request.url));
}

export default AUTH_MODE === "clerk" ? clerkProxy : devProxy;

export const config = {
  matcher: [
    // Everything except Next.js internals and static files.
    "/((?!_next|sw\\.js|icons/|[^?]*\\.(?:html?|css|js(?!on)|jpe?g|webp|png|gif|svg|ttf|woff2?|ico|csv|docx?|xlsx?|zip|webmanifest)).*)",
    "/(api|trpc)(.*)",
  ],
};
