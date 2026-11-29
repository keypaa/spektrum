// /share/[token] — link-mode entry point (design §2, decision 10).
// Validates the token server-side, issues a signed link-access cookie and
// redirects to a relative editor URL. No project_members row is created.
import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import { eq } from "drizzle-orm";
import type { ReactElement } from "react";
import { db } from "@spektrum/db";
import { documents } from "@spektrum/db/schema";
import { BUDGETS, consume } from "@spektrum/shared/rate-limit";
import { auth } from "@/auth/auth";
import {
  LINK_ACCESS_COOKIE,
  LINK_ACCESS_MAX_AGE_SECONDS,
  linkAccessCookieOptions,
  signLinkAccess,
  type LinkClaims,
} from "@/lib/access";
import { safeProjectPath, verifyShareToken } from "@/lib/share-tokens";

export const dynamic = "force-dynamic";

function ShareError({ message }: { message: string }): ReactElement {
  return (
    <main className="flex min-h-screen items-center justify-center" style={{ background: "var(--bg-app)" }}>
      <div
        className="w-full max-w-[585px] p-8"
        style={{
          background: "var(--modal-bg)",
          borderRadius: "var(--radius-2xl)",
          boxShadow: "var(--shadow-surface)",
        }}
      >
        <h1 className="text-center text-2xl font-semibold" style={{ color: "var(--fg-primary)" }}>
          Shared project
        </h1>
        <p className="mt-4 text-center text-sm" style={{ color: "var(--red-500)" }}>
          {message}
        </p>
      </div>
    </main>
  );
}

async function defaultPath(project: {
  id: string;
  mainDocumentId?: string | null;
}): Promise<string | null> {
  const docs = await db
    .select({ id: documents.id, path: documents.path, kind: documents.kind })
    .from(documents)
    .where(eq(documents.projectId, project.id));
  const main = project.mainDocumentId
    ? docs.find((d) => d.id === project.mainDocumentId)
    : undefined;
  return main?.path ?? docs.find((d) => d.kind === "tex")?.path ?? docs[0]?.path ?? null;
}

export default async function SharePage({
  params,
  searchParams,
}: {
  params: Promise<{ token: string }>;
  searchParams: Promise<{ p?: string }>;
}): Promise<ReactElement> {
  const { token } = await params;
  const project = await verifyShareToken(token);
  if (!project) {
    return <ShareError message="This link is no longer valid." />;
  }

  const requestHeaders = await headers();
  const ip =
    requestHeaders.get("x-forwarded-for")?.split(",")[0]?.trim() ??
    requestHeaders.get("x-real-ip") ??
    "unknown";
  const limited = await consume(`link-redeem:${ip}`, BUDGETS.linkRedeem);
  if (!limited.allowed) {
    return <ShareError message="Too many attempts. Please try again later." />;
  }

  const session = await auth.api.getSession({ headers: requestHeaders });
  const userId = session?.user?.id;
  const claims: LinkClaims = {
    projectId: project.id,
    tokenHash: project.shareTokenHash!,
    exp: Math.floor(Date.now() / 1000) + LINK_ACCESS_MAX_AGE_SECONDS,
    ...(userId ? { userId } : {}),
  };
  (await cookies()).set(LINK_ACCESS_COOKIE, signLinkAccess(claims), linkAccessCookieOptions());

  const { p } = await searchParams;
  const path = safeProjectPath(p) ?? (await defaultPath(project)) ?? "main.tex";
  redirect(`/u/${project.id}?p=${encodeURIComponent(path)}`);
}
