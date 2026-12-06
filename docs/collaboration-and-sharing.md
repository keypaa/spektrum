# Collaboration, sharing and feedback

## Roles and access

| Role | Comes from | Can |
|---|---|---|
| **Owner** | `projects.owner_id` | everything, including sharing settings |
| **Editor** | project membership or a share link | edit files, read (commenting needs an account) |
| **Viewer** | project membership | read the project |

Every project request resolves access server-side
(`apps/web/src/lib/access.ts`): a Better Auth session identifies the user, and
a signed link cookie can grant a role on exactly one project. A missing or
deleted project answers **404**; an existing project without enough role
answers **403**. The project page marks viewers read-only, so they can watch
but not mutate.

## The Share dialog

**Share** in the project menu (and the Invite button) opens the dialog for
registered owners and members. It lists people with access and pending email
invitations.

- The **owner** can invite by email, change or remove a collaborator, change or
  revoke a pending invitation, and switch **General access** between **Only
  invited users** and **Anyone with the link**.
- A **member** can open the dialog and see who has access, but cannot change it.
- A **link holder** can open it, but the dialog reports that sharing is only
  available to project members and shows no settings.

## Email invitations

- An invitation is bound to one email address, single-use, and expires after
  **7 days**.
- The link is `/join/<token>`. The recipient signs in, and the invite is
  consumed only if the signed-in account's email matches the invitation.
- A pending project invitation also satisfies the closed-signup gate, so an
  invitee without an account can sign up and then redeem it.
- Accepting adds a project membership with the invited role (**editor** or
  **viewer**); accepting as the project owner is a no-op.
- Accepting is rate-limited to **10 attempts per 15 minutes per signed-in user**.

## Share links

Choosing **Anyone with the link** mints a fresh random token. Opening
`/share/<token>` validates it, sets a signed, HttpOnly link cookie valid for
**7 days**, and redirects to the editor.

- Anyone with the cookie gets **editor** access to that one project:
  registered visitors with no membership row, and anonymous guests alike.
- Turning the option off clears the token hash, so every outstanding link
  cookie stops working on its next request. Turning it back on mints a new link.
- Only the owner receives the decrypted `/share/<token>` URL. Everyone else's
  **Copy link** copies the ordinary `/u/<projectId>` URL.
- Anonymous visitors appear as **Guest XXXX** with a stable colour. They can
  edit the project, but comments and team chat need a registered account (see
  below).

## Comments

The **Comment** action in the inline AI menu anchors a comment to a file, a
line range and the selected quote. Comments live with the project, so every
collaborator sees them in the **Comments** panel (newest first, with the filter
and search controls).

Reading comments needs editor access. Posting needs a registered account:
anonymous link guests can read comments but not create them.

## Contributor chat

The **Chats** tab of the sidebar shows the project's contributor chat when the
project has **at least two contributors** (owner plus members).

- Registered owners and members can read and post. Messages show the author's
  name and a stable colour; the newest page is 50 messages by default (maximum
  100), and the client polls every 15 seconds.
- Message bodies are capped at 4000 characters.
- Link holders cannot read or post: the API denies them with 403.

## Feedback

**Give feedback** in the account menu opens a short dialog: **Helpful** or
**Needs work**, plus an optional comment. It posts to the public
`/api/feedback` endpoint, which stores the rating in Postgres. Submissions
are capped at **3 per hour per IP**; a signed-in user is recorded with the row,
but a session is never required.

## Rate limits

| Action | Limit |
|---|---|
| Creating invitations | 10 per 15 minutes per user |
| Redeeming a share link | 10 per 15 minutes per IP |
| Accepting an invite | 10 per 15 minutes per user |
| Feedback submissions | 3 per hour per IP |
