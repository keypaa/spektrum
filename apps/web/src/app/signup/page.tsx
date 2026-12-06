// /signup — server wrapper: the public-signup flag and provider availability
// are read from runtime env (force-dynamic), never from the client bundle.
import SignupForm from "./signup-form";

export const dynamic = "force-dynamic";

export default function SignupPage() {
  const publicSignupEnabled = process.env.ALLOW_PUBLIC_SIGNUP === "true";
  const googleEnabled = Boolean(
    process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET,
  );
  const githubEnabled = Boolean(
    process.env.GITHUB_CLIENT_ID && process.env.GITHUB_CLIENT_SECRET,
  );
  return (
    <SignupForm
      publicSignupEnabled={publicSignupEnabled}
      googleEnabled={googleEnabled}
      githubEnabled={githubEnabled}
    />
  );
}
