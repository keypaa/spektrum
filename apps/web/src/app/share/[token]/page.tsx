// /share/[token] — link-mode entry point (design §2, decision 10).
// Validates the token server-side, issues a signed link-access cookie and
// redirects to a relative editor URL. No project_members row is created.
import { redirect } from "next/navigation";
import type { ReactElement } from "react";
import { verifyShareToken } from "@/lib/share-tokens";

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

  const { p } = await searchParams;
  const query = new URLSearchParams({ token });
  if (p) query.set("p", p);
  redirect(`/api/share/redeem?${query.toString()}`);
}
