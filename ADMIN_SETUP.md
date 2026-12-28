# Admin Setup

How to create the first administrator, and what administrators can do.

## Create the first admin

1. Install and set up the app (`npm install`, copy `.env.example` to `.env`, `npm run setup`), then start it with `npm run dev`.
2. Sign up at `http://localhost:3000/join` and follow the verification link. Without email configured, the link is printed in the terminal.
3. Make that account a super admin. The first admin needs `--super`, because only super admins can change roles in the app:

   ```bash
   npx ts-node scripts/make-admin.ts you@example.com --super
   ```

4. Open the user menu at the top right and choose **Admin Dashboard** (on a phone, it is in the main menu).

In production, run the plain JavaScript version on the machine:

```bash
fly ssh console -C "node /myapp/scripts/make-admin.js you@example.com --super"
```

Without `--super`, both scripts grant `ADMIN`. They never downgrade an existing super admin.

## Roles

| Role          | Can do                                             |
| ------------- | -------------------------------------------------- |
| `USER`        | Use the app (default)                              |
| `ADMIN`       | Everything in the admin dashboard except changing roles and suspending other admins |
| `SUPER_ADMIN` | Everything `ADMIN` can, plus change other people's roles and suspend or reinstate an `ADMIN` |

Nobody can change their own role or suspend themselves, and the last super admin can't be demoted. A super admin can't be suspended; another super admin has to demote them first. A suspended account can't be promoted until it is reinstated.

## What admins can do

- **Reports** (`/admin/reports`): read reports, open the member or community each one is about, and mark them under review, resolved or dismissed. Changing the status doesn't notify anyone, suspend anyone or archive anything; do that from the member's or community's page.
- **Users** (`/admin/users`): see every account with its email, role and activity counts. Super admins can promote and demote people here. Open a person to see their communities, item count, open reports and admin history, and to suspend or reinstate them.
- **Communities** (`/admin/communities`): see every community with its owner, members and item count without being a member, and archive or restore it. Open a community for its admin history. A restored community stays unlisted until its owner lists it again.
- **Analytics** (`/admin/stats`): usage and lending figures.
- **Audit log** (`/admin/audit`): what admins have done, newest first.

Admins can't delete accounts.

### Suspending an account

Suspending requires a reason, which only admins can see. From the person's next request they are signed out, and logging in shows "This account has been suspended." Reinstating lets them log in again with the same password, communities and items.

Suspension doesn't archive communities the person owns, cancel their loans or requests, or notify anyone. Archive their communities separately if needed.

### Archiving a community

- When an **admin** archives a community, only an admin can restore it. The owner sees an explanation instead of the Restore button.
- When the **owner** archives their own community, they can restore it themselves. To prevent that, choose **Block owner restore** on the community in the admin pages.

### Audit log

These actions are recorded with the admin's email, the target and the time: role changes, suspensions (with the reason) and reinstatements, communities archived or restored from the admin pages, and report status changes. Entries can't be edited or removed in the app, and they stay after the admin or the target is deleted. Not recorded: an owner archiving or restoring their own community, and roles granted with the `make-admin` scripts.

## Troubleshooting

- **"User with email … not found"**: the person has to sign up first. Check that `DATABASE_URL` points at the right database.
- **"Unauthorized - Admin access required"**: the logged-in account isn't an admin. Roles are read from the database on every request, so there is no need to log in again after a change.
- To inspect roles directly, run `npx prisma studio` and look at `User.role`.
