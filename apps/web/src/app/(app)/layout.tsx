import { headers } from "next/headers";
import { redirect } from "next/navigation";
import type { ReactNode } from "react";
import { resolvePrincipal, isGuestPrincipal } from "@/lib/access";
import { getPreferences } from "@/lib/preferences";
import { PreferencesProvider } from "@/components/preferences-provider";
import { SettingsModalHost } from "@/components/settings/settings-modal-host";
import { DEFAULT_PREFERENCES } from "@spektrum/shared/preferences";

// Every signed-in screen (dashboard, editor) reads the user's preferences here
// and gets the provider and the settings modal host around it. Guests have no
// preference row: they use shared defaults and no DB-backed settings host, but
// EditorClient still needs the provider context.
export default async function AppLayout({ children }: { children: ReactNode }) {
  const principal = await resolvePrincipal(await headers());
  if (!principal) redirect("/login");

  if (isGuestPrincipal(principal)) {
    return (
      <PreferencesProvider initial={DEFAULT_PREFERENCES} persist={false}>
        {children}
      </PreferencesProvider>
    );
  }

  const preferences = await getPreferences(principal.id);
  return (
    <PreferencesProvider initial={preferences}>
      <SettingsModalHost>{children}</SettingsModalHost>
    </PreferencesProvider>
  );
}
