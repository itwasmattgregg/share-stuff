# ShareStuff — Community Sharing Platform

A platform for sharing items within trusted, closed communities. Members can lend and borrow belongings and track requests — all within private groups they own or belong to.

Built with Remix v2, Prisma, SQLite, and Tailwind CSS.

## What It Does

ShareStuff lets people create and join private communities where they share their belongings with neighbours and friends. Think of it as a neighbourhood library for tools, books, games, kitchen gear, and more.

## Features

### Communities

- Create a community with a name, description, and rules
- Share an invite link (valid for 5 days) that lets people in directly, or list the community so others can find it and request to join
- Owners approve or reject join requests, and are notified when one arrives
- Owners can edit the details, remove members, transfer ownership, and archive the community; members can leave
- Only approved members can see a community's items and member list

### Items

- Quick-add items with name only; optional details stay collapsed until needed
- ISBN lookup for books (Open Library) and movie title search for DVD/Blu-ray (TMDB)
- Add & another keeps you on the form for fast consecutive adds
- Optional photo per item (client-side compression, stored in Cloudflare R2)
- Items belong to you, not to a community: they are visible in every community you belong to
- Tag items, and search or filter by tag
- Take an item off the shelf with "Not lending this right now"; it stays that way until you switch it back
- Add items while offline in the installed app; they upload when you're back online
- Manually check an item out to a free-text name (for people who aren't users)
- Edit or delete your items at any time

### Lending

- Request to borrow an item with an optional note and suggested return date
- Several people can request the same item. The queue is first come, first served: only the first request in line can be approved, and an owner skips someone by declining them. The next person waiting is notified when the item frees up
- Status lifecycle: `PENDING → APPROVED → BORROWED → RETURNED`. A request can also end as `REJECTED` (declined by the owner) or `CANCELLED` (cancelled by the borrower, or approval withdrawn by the owner)
- Only the owner can see who has an item; other members see that it is out
- Manual checkout for out-of-band lending to non-users
- Lending dashboard tracks your borrows and incoming requests, and flags overdue loans

### Notifications

- Shown in the app, and also sent by email (can be turned off in the profile)
- Sent as push notifications to devices that enable them, once VAPID keys are configured (see [DEPLOYMENT.md](./DEPLOYMENT.md))
- Sent for join requests, membership decisions, and borrow request updates
- Mark individual notifications as read or delete them
- Unread count badge in the navigation

### Admin

- Review reports about members and communities
- View every community, and archive or restore it
- View users and suspend or reinstate accounts; super admins can change roles
- Archive a community so that its owner cannot restore it
- Audit log of admin actions
- Platform statistics

See [ADMIN_SETUP.md](./ADMIN_SETUP.md) to create the first admin.

### Installable app (PWA)

- Can be installed to a phone or desktop home screen
- Items can be added offline; they are kept on the device and upload when you're back online. Everything else needs a connection
- Only static assets are cached. Pages are sent with `no-store`, so private pages are not kept on a shared device

## How the data fits together

The full schema is in [`prisma/schema.prisma`](./prisma/schema.prisma); the main models are:

- **User** — owns items and communities; has a role (`USER`, `ADMIN`, `SUPER_ADMIN`)
- **Community** — has an owner; can be listed/unlisted and archived
- **CommunityMembership** — links a user to a community as `PENDING`, `APPROVED`, or `REJECTED`
- **CommunityInvite** — an expiring invite link
- **Item** — belongs to a user and has no community of its own; carries tags, a photo, availability, and manual checkout details
- **LendingRequest** — one person's request for one item, with its status, notes, suggested return date, and borrow/return times
- **Report** — about a member, a community, or something else
- **Notification** — an in-app message to one user

Every page is listed in [`app/routes/README.md`](./app/routes/README.md).

## Tech Stack

- [Remix v2](https://remix.run) — full-stack React framework
- [Prisma](https://prisma.io) — database ORM
- [SQLite](https://sqlite.org) — database
- [Tailwind CSS](https://tailwindcss.com) — utility-first styling
- [TypeScript](https://typescriptlang.org) — type safety
- [Fly.io](https://fly.io) — deployment with Docker
- [GitHub Actions](https://github.com/features/actions) — CI/CD
- [Vitest](https://vitest.dev) — unit and integration testing
- [Cypress](https://cypress.io) — optional end-to-end smoke tests

## Development

Requires Node.js 20 or newer. Initial setup:

```sh
npm install
cp .env.example .env
npm run setup
```

Start the dev server:

```sh
npm run dev
```

This starts the app in development mode, rebuilding assets on file changes.

The database seed script creates a user you can use to get started:

- Email: `rachel@remix.run`
- Password: `racheliscool`

### Key files

- User auth — [`app/models/user.server.ts`](./app/models/user.server.ts)
- Session management — [`app/session.server.ts`](./app/session.server.ts)
- Communities — [`app/models/community.server.ts`](./app/models/community.server.ts)
- Items — [`app/models/item.server.ts`](./app/models/item.server.ts)
- Notifications — [`app/models/notification.server.ts`](./app/models/notification.server.ts)
- Database schema — [`prisma/schema.prisma`](./prisma/schema.prisma)

## Deployment

This app deploys to [Fly.io](https://fly.io). See [DEPLOYMENT.md](./DEPLOYMENT.md) for full instructions.

GitHub Actions automatically deploy:

- `main` branch → production
- `dev` branch → staging

### Connecting to your database

The SQLite database lives at `/data/sqlite.db` in the deployed app. Connect to it with:

```sh
fly ssh console -C database-cli
```

## Testing

The test suite has three layers. Day-to-day development relies on **Vitest** — unit tests for models/utilities and **integration tests** for user flows.

### Run tests

```sh
npm test              # watch mode
npm run test:run      # single run (unit + integration)
npm run test:integration  # integration flows only
```

### Integration tests (page-level flows)

Integration tests live in [`test/integration/`](./test/integration/). They call real Remix loaders and actions against isolated SQLite databases (one `prisma/test*.db` per test file, because files run in parallel), then render pages with the returned data to verify UI output (including formatted dates).

Helpers in [`test/integration/test-db.ts`](./test/integration/test-db.ts) reset the DB between tests, create users/communities, and build authenticated requests.

Current flows covered:

- Add an item and load the owner detail page
- View another member's item in a community (and block outsiders)
- Full lending lifecycle: request → approve → borrow → return
- Login blocks unverified users; verified login creates a session
- Signup via invite link joins the community before email verification
- Browse a listed community → request to join → owner approves
- Reject a lending request (with notification and borrower dashboard)
- Queue a second borrower while an item is out, then approve after return
- Submit a report (and validation when fields are missing)
- Admin role changes, community archiving, and report targets
- Signup with a taken email, password reset, login and email rate limits

### Unit tests

Unit tests live next to the code they cover (`app/**/*.test.ts(x)`). Models and utilities use mocked Prisma; route components use mocked loader/action data.

### Cypress (optional smoke tests)

A small Cypress suite exists for browser smoke checks. It is not required for local development.

```sh
npm run test:e2e:dev   # interactive
npm run test:e2e:run   # headless (builds app, runs against mocks on port 8811)
```

`cy.login()` creates a user and logs in as them. `cy.cleanupUser()` removes users created during a test.

### Other checks

```sh
npm run typecheck
npm run lint
npm run format
```

`npm run validate` runs unit/integration tests, lint, typecheck, and Cypress smoke tests together.

