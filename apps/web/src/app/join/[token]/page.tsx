// /join/[token] — email-invite entry point (design §2, decision 11).
// Requires a session, checks the authenticated email against the invite's
// bound address and consumes the invite in one conditional UPDATE.
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { eq } from "drizzle-orm";
import type { ReactElement } from "react";
import { db } from "@spektrum/db";
import { users } from "@spektrum/db/schema";
import { BUDGETS, consume } from "@spektrum/shared/rate-limit";
import { auth } from "@/auth/auth";
import {
  acceptProjectInvite,
  getProjectInviteStatus,
  ProjectInviteError,
  safeProjectPath,
} from "@/lib/share-tokens";

export const dynamic = "force-dynamic";

function JoinError({ message }: { message: string }): ReactElement {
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
          Join project
        </h1>
        <p className="mt-4 text-center text-sm" style={{ color: "var(--red-500)" }}>
          {message}
        </p>
      </div>
    </main>
  );
}

export default async function JoinPage({
  params,
  searchParams,
}: {
  params: Promise<{ token: string }>;
  searchParams: Promise<{ p?: string }>;
}): Promise<ReactElement> {
  const { token } = await params;
  const status = await getProjectInviteStatus(token);
  if (!status.ok) {
    const message =
      status.reason === "revoked"
        ? "This invite has been revoked."
        : status.reason === "used"
          ? "This invite has already been used."
          : status.reason === "expired"
            ? "This invite has expired."
            : "This invite is no longer valid.";
    return <JoinError message={message} />;
  }

  const requestHeaders = await headers();
  const session = await auth.api.getSession({ headers: requestHeaders });
  if (!session?.user?.id) {
    // Only a relative `from` is produced — never a user-supplied URL.
    redirect(`/login?from=${encodeURIComponent(`/join/${token}`)}`);
  }
  const userId = session.user.id;
  const limited = await consume(`join-invite:${userId}`, BUDGETS.linkRedeem);
  if (!limited.allowed) {
    return <JoinError message="Too many attempts. Please try again later." />;
  }
  const [user] = await db
    .select({ email: users.email })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);
  if (!user) {
    return <JoinError message="Your account could not be found." />;
  }

  try {
    const joined = await acceptProjectInvite({ token, userId, email: user.email });
    const { p } = await searchParams;
    const path = safeProjectPath(p) ?? "main.tex";
    redirect(`/u/${joined.projectId}?p=${encodeURIComponent(path)}`);
  } catch (e) {
    if (e instanceof ProjectInviteError) {
      return <JoinError message={e.message} />;
    }
    throw e;
  }
}
