import Link from "next/link";
import { auth } from "@/auth";
import { Toaster } from "@/components/ui/toaster";
import { logoutAction } from "./actions";

const OWNER_NAV: [string, string][] = [
  ["/admin", "Dashboard"], ["/admin/leads", "Leads"], ["/admin/bookings", "Bookings"], ["/admin/inbox", "Inbox"],
  ["/admin/questions", "Questions"], ["/admin/settings", "Scoring & booking"], ["/admin/templates", "Messages"], ["/admin/channel", "Channel"], ["/admin/simulator", "Simulator"],
];
const AGENT_NAV: [string, string][] = [["/admin/leads", "Leads"], ["/admin/bookings", "Bookings"], ["/admin/inbox", "Inbox"]];

export default async function AdminLayout({ children }: { children: React.ReactNode }) {
  const session = await auth();
  const role = (session?.user as { role?: string } | undefined)?.role;
  if (!role) return <>{children}</>; // the login page; middleware guards everything else
  const nav = role === "owner" ? OWNER_NAV : AGENT_NAV;
  return (
    <div className="min-h-dvh">
      <header className="sticky top-0 z-10 border-b bg-card">
        <div className="mx-auto flex max-w-6xl items-center gap-3 px-4 py-2">
          <nav aria-label="Admin" className="flex flex-1 gap-1 overflow-x-auto text-sm">
            {nav.map(([href, label]) => (
              <Link key={href} href={href} className="whitespace-nowrap rounded-md px-2 py-2 hover:bg-muted">{label}</Link>
            ))}
          </nav>
          <form action={logoutAction}><button className="cursor-pointer whitespace-nowrap text-sm text-muted-foreground underline">Sign out</button></form>
        </div>
      </header>
      <main className="mx-auto flex max-w-6xl flex-col gap-4 px-4 py-6">{children}</main>
      <Toaster />
    </div>
  );
}
