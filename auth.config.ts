import type { NextAuthConfig } from "next-auth";

export type AdminRole = "owner" | "agent";

/** Pages an agent may open: their working views. Settings, channel setup and the simulator are owner-only. */
const AGENT_PATHS = ["/admin/leads", "/admin/bookings", "/admin/inbox"];

export function canAccess(role: string | undefined, path: string): boolean {
  if (role === "owner") return true;
  if (role === "agent") return AGENT_PATHS.some((p) => path === p || path.startsWith(`${p}/`)) || (path.startsWith("/api/admin/") && !path.startsWith("/api/admin/whatsapp"));
  return false;
}

/** Edge-safe part of the Auth.js config, shared with middleware. No database access here. */
export const authConfig = {
  pages: { signIn: "/admin/login" },
  session: { strategy: "jwt", maxAge: 12 * 3600 },
  providers: [],
  callbacks: {
    authorized({ auth, request }) {
      const path = request.nextUrl.pathname;
      if (path === "/admin/login") return true;
      const role = (auth?.user as { role?: string } | undefined)?.role;
      if (!role) return false;
      if (canAccess(role, path)) return true;
      const home = role === "agent" ? "/admin/leads" : "/admin";
      // Behind Caddy the internal host is not the public one, so build the redirect from the forwarded headers.
      const host = request.headers.get("x-forwarded-host") ?? request.headers.get("host") ?? request.nextUrl.host;
      const proto = request.headers.get("x-forwarded-proto") ?? request.nextUrl.protocol.replace(":", "");
      return Response.redirect(`${proto}://${host}${home}`);
    },
    jwt({ token, user }) {
      if (user) token.role = (user as { role?: string }).role;
      return token;
    },
    session({ session, token }) {
      (session.user as { role?: unknown }).role = token.role;
      return session;
    },
  },
} satisfies NextAuthConfig;
