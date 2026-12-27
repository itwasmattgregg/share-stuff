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
| `ADMIN`       | Everything in the admin dashboard except role changes |
| `SUPER_ADMIN` | Everything `ADMIN` can, plus change other people's roles |

Nobody can change their own role, and the last super admin can't be demoted.

## What admins can do

- **Reports** (`/admin/reports`): read reports, see which member or community each one is about, and mark them under review, resolved or dismissed. Changing the status doesn't notify anyone or take any other action.
- **Users** (`/admin/users`): see every account with its email, role and activity counts. Super admins can promote and demote people here.
- **Communities** (`/admin/communities`): see every community with its owner, members and item count without being a member, and archive or restore it. The owner can also restore a community that an admin archived. A restored community stays unlisted until its owner lists it again.
- **Analytics** (`/admin/stats`): usage and lending figures.

Admins can't suspend or delete accounts, and there is no audit log of admin actions.

## Troubleshooting

- **"User with email … not found"**: the person has to sign up first. Check that `DATABASE_URL` points at the right database.
- **"Unauthorized - Admin access required"**: the logged-in account isn't an admin. Roles are read from the database on every request, so there is no need to log in again after a change.
- To inspect roles directly, run `npx prisma studio` and look at `User.role`.
