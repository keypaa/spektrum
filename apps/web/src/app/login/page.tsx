// /login — server wrapper (spec §10.8 / plan Task 9): decides which providers
// are enabled from env and hands the client form its props. force-dynamic so
// the Google button reflects runtime env, not build-time env. When `from`
// points at a valid /join/<token>, the invitee keeps a Create-account link
// even while public signup is closed.
import { joinTokenFromPath } from "@/lib/join-path";
import { getProjectInviteStatus } from "@/lib/share-tokens";
import LoginForm from "./login-form";

export const dynamic = "force-dynamic";

export default async function LoginPage({
  searchParams,
}: {
  searchParams: Promise<{ from?: string }>;
}) {
  const { from } = await searchParams;
  const googleEnabled = Boolean(
    process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET,
  );
  const githubEnabled = Boolean(
    process.env.GITHUB_CLIENT_ID && process.env.GITHUB_CLIENT_SECRET,
  );
  const publicSignupEnabled = process.env.ALLOW_PUBLIC_SIGNUP === "true";
  const inviteToken = joinTokenFromPath(from);
  const invite = inviteToken ? await getProjectInviteStatus(inviteToken) : null;
  const inviteValid = invite?.ok === true;
  return (
    <LoginForm
      publicSignupEnabled={publicSignupEnabled}
      inviteValid={inviteValid}
      signupHref={
        inviteValid
          ? `/signup?invite=${encodeURIComponent(inviteToken!)}`
          : "/signup"
      }
      googleEnabled={googleEnabled}
      githubEnabled={githubEnabled}
    />
  );
}
