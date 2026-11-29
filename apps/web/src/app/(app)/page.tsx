import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { eq } from "drizzle-orm";
import { db } from "@spektrum/db";
import { users } from "@spektrum/db/schema";
import { DashboardClient } from "./dashboard/dashboard-client";
import { listAccessibleProjects } from "@/lib/projects";
import { resolvePrincipal } from "@/lib/access";

export const dynamic = "force-dynamic";

export default async function DashboardPage() {
  const principal = await resolvePrincipal(await headers());
  // Guests have no account, so they have no dashboard: their entry point is
  // the shared editor URL. A banned/expired cookie resolves to null.
  if (!principal || principal.kind === "guest") {
    redirect(`/login?from=${encodeURIComponent("/")}`);
  }

  const [profile] = await db
    .select({ name: users.name, email: users.email })
    .from(users)
    .where(eq(users.id, principal.id))
    .limit(1);
  const projects = await listAccessibleProjects(principal);
  return (
    <DashboardClient
      userName={profile?.name ?? profile?.email ?? principal.id}
      userEmail={profile?.email ?? ""}
      projects={projects}
      bannerEnabled={process.env.SHUTDOWN_BANNER === "true"}
    />
  );
}
