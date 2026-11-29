"use client";

// Prism-style Share dialog (spec §9.5; decisions 2/10/11/23). All sharing
// state comes from the Task 4 API at open time; mutations update that local
// snapshot and the next open re-reads the server. The decrypted link is
// owner-only — a non-owner response has no `link`, so their Copy link falls
// back to the plain in-project URL.
import { useCallback, useEffect, useState } from "react";
import { IconClose, IconLink } from "@spektrum/ui/icons";
import { AccessMenu } from "./access-menu";

export type AccessRole = "editor" | "viewer";
type MemberRole = "owner" | AccessRole;
type InviteRole = AccessRole;
type GeneralAccess = "invited" | "link";

type Person = { userId: string; name: string; email: string; role: MemberRole };
type Invite = {
  id: string;
  email: string;
  role: InviteRole;
  expiresAt: string;
  createdAt: string;
};

type SharingState = {
  people: Person[];
  invites: Invite[];
  generalAccess: GeneralAccess;
  canManage: boolean;
  link?: string | null;
};

export type ShareParticipant = { name: string; colour: string };

export interface ShareDialogProps {
  open: boolean;
  projectId: string;
  projectName: string;
  canManage: boolean;
  onClose: () => void;
  /** Live awareness presence from the collaboration hook. */
  participants?: ShareParticipant[];
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function ShareDialog({
  open,
  projectId,
  projectName,
  canManage,
  onClose,
  participants = [],
}: ShareDialogProps): React.ReactElement | null {
  const [state, setState] = useState<SharingState | null>(null);
  const [email, setEmail] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [copyFailed, setCopyFailed] = useState(false);
  const [inviteLinks, setInviteLinks] = useState<Record<string, string>>({});

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setState(null);
    setError(null);
    setNotice(null);
    setCopied(false);
    setCopyFailed(false);
    void fetch(`/api/projects/${projectId}/sharing`, { cache: "no-store" })
      .then(async (response) => {
        if (!response.ok) {
          throw new Error(
            response.status === 403
              ? "Sharing is only available to project members."
              : "Could not load sharing settings.",
          );
        }
        return (await response.json()) as SharingState;
      })
      .then((next) => {
        if (!cancelled) setState(next);
      })
      .catch((e: unknown) => {
        if (!cancelled) {
          setError(e instanceof Error ? e.message : "Could not load sharing settings.");
        }
      });
    return () => {
      cancelled = true;
    };
  }, [open, projectId]);

  useEffect(() => {
    if (!copied && !copyFailed) return;
    const timer = setTimeout(() => {
      setCopied(false);
      setCopyFailed(false);
    }, 2000);
    return () => clearTimeout(timer);
  }, [copied, copyFailed]);

  const manager = state?.canManage ?? canManage;
  const access = state?.generalAccess ?? "invited";
  const validEmail = EMAIL_RE.test(email.trim());
  const canInvite = manager && validEmail && !busy;

  const submitInvite = useCallback(async () => {
    if (!canInvite) return;
    setBusy(true);
    setNotice(null);
    try {
      const response = await fetch(`/api/projects/${projectId}/invites`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        // The invite schema has no client-side default: always send a role.
        body: JSON.stringify({ email: email.trim(), role: "editor" as InviteRole }),
      });
      if (!response.ok) throw new Error("Could not send the invitation.");
      const body = (await response.json()) as { invite: Invite; url: string };
      setState((prev) =>
        prev
          ? {
              ...prev,
              invites: [
                body.invite,
                ...(prev.invites ?? []).filter((entry) => entry.id !== body.invite.id),
              ],
            }
          : prev,
      );
      setInviteLinks((prev) => ({ ...prev, [body.invite.id]: body.url }));
      setEmail("");
      setNotice(`Invitation sent to ${body.invite.email}. Copy the invite link below and send it to them.`);
    } catch (e) {
      setNotice(e instanceof Error ? e.message : "Could not send the invitation.");
    } finally {
      setBusy(false);
    }
  }, [canInvite, email, projectId]);

  const changeAccess = useCallback(
    async (next: GeneralAccess) => {
      setBusy(true);
      try {
        const response = await fetch(`/api/projects/${projectId}/sharing`, {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ generalAccess: next }),
        });
        if (!response.ok) throw new Error("Could not change general access.");
        const body = (await response.json()) as {
          generalAccess: GeneralAccess;
          link: string | null;
        };
        setState((prev) => ({
          people: prev?.people ?? [],
          invites: prev?.invites ?? [],
          canManage: prev?.canManage ?? manager,
          ...body,
        }));
      } catch (e) {
        setNotice(e instanceof Error ? e.message : "Could not change general access.");
      } finally {
        setBusy(false);
      }
    },
    [manager, projectId],
  );

  const setPersonRole = useCallback(
    async (userId: string, role: AccessRole) => {
      setBusy(true);
      try {
        const response = await fetch(
          `/api/projects/${projectId}/collaborators/${encodeURIComponent(userId)}`,
          {
            method: "PATCH",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ role }),
          },
        );
        if (!response.ok) throw new Error("Could not change access.");
        setState((prev) =>
          prev
            ? {
                ...prev,
                people: prev.people.map((p) => (p.userId === userId ? { ...p, role } : p)),
              }
            : prev,
        );
      } catch (e) {
        setNotice(e instanceof Error ? e.message : "Could not change access.");
      } finally {
        setBusy(false);
      }
    },
    [projectId],
  );

  const removePerson = useCallback(
    async (userId: string) => {
      setBusy(true);
      try {
        const response = await fetch(
          `/api/projects/${projectId}/collaborators/${encodeURIComponent(userId)}`,
          { method: "DELETE" },
        );
        if (!response.ok) throw new Error("Could not remove the person.");
        setState((prev) =>
          prev ? { ...prev, people: prev.people.filter((p) => p.userId !== userId) } : prev,
        );
      } catch (e) {
        setNotice(e instanceof Error ? e.message : "Could not remove the person.");
      } finally {
        setBusy(false);
      }
    },
    [projectId],
  );

  const setInviteRole = useCallback(
    async (inviteId: string, role: AccessRole) => {
      setBusy(true);
      try {
        const response = await fetch(
          `/api/projects/${projectId}/invites/${encodeURIComponent(inviteId)}`,
          {
            method: "PATCH",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ role }),
          },
        );
        if (!response.ok) throw new Error("Could not change the invitation.");
        setState((prev) =>
          prev
            ? {
                ...prev,
                invites: prev.invites.map((i) => (i.id === inviteId ? { ...i, role } : i)),
              }
            : prev,
        );
      } catch (e) {
        setNotice(e instanceof Error ? e.message : "Could not change the invitation.");
      } finally {
        setBusy(false);
      }
    },
    [projectId],
  );

  const removeInvite = useCallback(
    async (inviteId: string) => {
      setBusy(true);
      try {
        const response = await fetch(
          `/api/projects/${projectId}/invites/${encodeURIComponent(inviteId)}`,
          { method: "DELETE" },
        );
        if (!response.ok) throw new Error("Could not remove the invitation.");
        setState((prev) =>
          prev ? { ...prev, invites: prev.invites.filter((i) => i.id !== inviteId) } : prev,
        );
        setInviteLinks((prev) => {
          const next = { ...prev };
          delete next[inviteId];
          return next;
        });
      } catch (e) {
        setNotice(e instanceof Error ? e.message : "Could not remove the invitation.");
      } finally {
        setBusy(false);
      }
    },
    [projectId],
  );

  const copyInviteLink = useCallback(async (path: string) => {
    try {
      if (!navigator.clipboard) throw new Error("clipboard unavailable");
      const origin = typeof window === "undefined" ? "" : window.location.origin;
      await navigator.clipboard.writeText(`${origin}${path}`);
      setCopyFailed(false);
      setCopied(true);
    } catch {
      setCopied(false);
      setCopyFailed(true);
    }
  }, []);

  const copyLink = useCallback(async () => {
    // Only the owner ever receives a decrypted `/share/<token>` link. Every
    // other caller copies the ordinary in-project URL, never a token it
    // cannot see (and never a stale /u/ URL when link mode is on and the
    // owner-provided link is available).
    const path = access === "link" && state?.link ? state.link : `/u/${projectId}`;
    const origin = typeof window === "undefined" ? "" : window.location.origin;
    try {
      if (!navigator.clipboard) throw new Error("clipboard unavailable");
      await navigator.clipboard.writeText(`${origin}${path}`);
      setCopyFailed(false);
      setCopied(true);
    } catch {
      setCopied(false);
      setCopyFailed(true);
    }
  }, [access, projectId, state?.link]);

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
      <div
        role="dialog"
        aria-label={`Share "${projectName}"`}
        className="w-[480px] rounded-2xl bg-modal-bg p-6"
      >
        <div className="flex items-center justify-between">
          <h2 className="text-lg">Share &quot;{projectName}&quot;</h2>
          <button type="button" aria-label="Close" onClick={onClose}>
            <IconClose size={16} />
          </button>
        </div>

        <div className="mt-4 flex gap-2">
          <input
            aria-label="Email"
            type="email"
            placeholder="Email"
            value={email}
            disabled={!manager || busy}
            onChange={(event) => setEmail(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") void submitInvite();
            }}
            className="h-9 flex-1 rounded-md border border-[color:var(--border-log)] bg-transparent px-2 text-sm"
          />
          <button
            type="button"
            disabled={!canInvite}
            aria-disabled={!canInvite}
            onClick={() => void submitInvite()}
            className="h-9 rounded-full bg-button-primary-bg px-4 text-sm text-button-primary-text disabled:cursor-not-allowed disabled:opacity-50"
          >
            Invite
          </button>
        </div>
        {notice ? (
          <p role="status" className="mt-1 text-xs text-fg-tertiary">
            {notice}
          </p>
        ) : null}

        {participants.length > 0 ? (
          <div data-testid="presence-avatars" className="mt-4 flex items-center gap-2 text-xs text-fg-tertiary">
            <span>Here now</span>
            <div className="flex -space-x-2">
              {participants.slice(0, 3).map((person, index) => (
                <span
                  key={`${person.name}-${index}`}
                  data-testid="presence-avatar"
                  title={person.name}
                  aria-label={person.name}
                  className="flex h-6 w-6 items-center justify-center rounded-full text-[10px] font-medium text-white ring-2 ring-bg-modal"
                  style={{ backgroundColor: person.colour }}
                >
                  {person.name.charAt(0).toUpperCase()}
                </span>
              ))}
              {participants.length > 3 ? (
                <span className="flex h-6 w-6 items-center justify-center rounded-full bg-bg-tertiary text-[10px] ring-2 ring-bg-modal">
                  +{participants.length - 3}
                </span>
              ) : null}
            </div>
          </div>
        ) : null}

        <h3 className="mt-4 text-sm font-medium">People with access</h3>
        {error ? (
          <p role="alert" className="mt-2 text-sm text-fg-error">
            {error}
          </p>
        ) : null}
        <div className="mt-2 flex flex-col gap-1 text-sm">
          {(state?.people ?? []).map((person) => (
            <div key={person.userId} data-testid="person-row" className="flex items-center gap-2">
              <span className="flex h-6 w-6 flex-none items-center justify-center rounded-full bg-button-secondary-bg text-[10px] text-button-secondary-text">
                {person.name.charAt(0).toUpperCase()}
              </span>
              <span className="min-w-0 flex-1 truncate">{person.email}</span>
              {person.role === "owner" ? (
                <span className="text-xs text-fg-tertiary">Owner</span>
              ) : (
                <AccessMenu
                  role={person.role}
                  label={`Manage access for ${person.email}`}
                  disabled={!manager || busy}
                  onRole={(role) => void setPersonRole(person.userId, role)}
                  onRemove={() => void removePerson(person.userId)}
                />
              )}
            </div>
          ))}
          {(state?.invites ?? []).map((invite) => (
            <div key={invite.id} data-testid="invite-row" className="flex items-center gap-2">
              <span className="flex h-6 w-6 flex-none items-center justify-center rounded-full bg-button-secondary-bg text-[10px] text-button-secondary-text">
                @
              </span>
              <span className="min-w-0 flex-1 truncate">{invite.email}</span>
              {inviteLinks[invite.id] ? (
                <button
                  type="button"
                  aria-label={`Copy invite link for ${invite.email}`}
                  onClick={() => void copyInviteLink(inviteLinks[invite.id]!)}
                  className="text-xs text-text-editor-primary underline underline-offset-2"
                >
                  Copy invite link
                </button>
              ) : null}
              <AccessMenu
                role={invite.role}
                label={`Manage invitation for ${invite.email}`}
                disabled={!manager || busy}
                onRole={(role) => void setInviteRole(invite.id, role)}
                onRemove={() => void removeInvite(invite.id)}
              />
              <span className="text-xs text-fg-tertiary">Pending</span>
            </div>
          ))}
          {state && (state.people ?? []).length === 0 && (state.invites ?? []).length === 0 ? (
            <span className="text-fg-tertiary">No people yet</span>
          ) : null}
        </div>

        <div className="mt-4 flex items-center justify-between text-sm">
          <span>General access</span>
          <select
            aria-label="General access"
            disabled={!manager || busy}
            value={access}
            onChange={(event) => void changeAccess(event.target.value as GeneralAccess)}
            className="h-8 rounded-md border border-[color:var(--border-log)] bg-transparent px-2 text-sm"
          >
            <option value="invited">Only invited users</option>
            <option value="link">Anyone with the link</option>
          </select>
        </div>

        <div className="mt-6 flex justify-end gap-2">
          <button
            type="button"
            onClick={() => void copyLink()}
            className="flex h-9 items-center gap-2 rounded-full border border-[color:var(--border-log)] px-3 text-sm"
          >
            <IconLink size={14} />
            Copy link
          </button>
          <button
            type="button"
            onClick={onClose}
            className="h-9 rounded-full bg-button-primary-bg px-4 text-sm text-button-primary-text"
          >
            Done
          </button>
        </div>
      </div>
      {copied ? (
        <div
          role="status"
          data-testid="copy-toast"
          className="fixed bottom-8 left-1/2 -translate-x-1/2 rounded-full bg-button-primary-bg px-4 py-2 text-sm text-button-primary-text"
        >
          Copied!
        </div>
      ) : null}
      {copyFailed ? (
        <div
          role="alert"
          data-testid="copy-error"
          className="fixed bottom-8 left-1/2 -translate-x-1/2 rounded-full bg-button-primary-bg px-4 py-2 text-sm text-button-primary-text"
        >
          Could not copy link
        </div>
      ) : null}
    </div>
  );
}
