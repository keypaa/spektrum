// /signup — server wrapper: the public-signup flag and provider availability
// are read from runtime env (force-dynamic), never from the client bundle.
// A valid pending project invite also opens the form so an invitee arriving
// from /join/[token] can create the account the auth hook would admit.
import { joinTokenFromPath } from "@/lib/join-path";
import { getProjectInviteStatus } from "@/lib/share-tokens";
import SignupForm from "./signup-form";

export const dynamic = "force-dynamic";

export default async function SignupPage({
  searchParams,
}: {
  searchParams: Promise<{ invite?: string; from?: string }>;
}) {
  const params = await searchParams;
  const publicSignupEnabled = process.env.ALLOW_PUBLIC_SIGNUP === "true";
  const inviteToken = params.invite ?? joinTokenFromPath(params.from) ?? undefined;
  const invite = inviteToken ? await getProjectInviteStatus(inviteToken) : null;
  const inviteValid = invite?.ok === true;
  const googleEnabled = Boolean(
    process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET,
  );
  const githubEnabled = Boolean(
    process.env.GITHUB_CLIENT_ID && process.env.GITHUB_CLIENT_SECRET,
  );
  return (
    <SignupForm
      publicSignupEnabled={publicSignupEnabled}
      inviteValid={inviteValid}
      inviteToken={inviteValid ? inviteToken : undefined}
      googleEnabled={googleEnabled}
      githubEnabled={githubEnabled}
    />
  );
}
