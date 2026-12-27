# Routes

Remix v2 flat routes: dots in a filename become `/` in the URL, and a file nests inside the layout route that shares its prefix.

## Public and account routes

- `_index.tsx` - Home page (`/`)
- `login.tsx` - Log in (`/login`)
- `logout.tsx` - Log out action (`/logout`)
- `join.tsx` - Sign up (`/join`)
- `verify-email.tsx` - Layout; redirects people who are already logged in
- `verify-email._index.tsx` - Request a new verification link (`/verify-email`)
- `verify-email.$token.tsx` - Confirm an account with its password, or set a new one, then log in (`/verify-email/:token`)
- `forgot-password.tsx` - Request a password reset link (`/forgot-password`)
- `reset-password.$token.tsx` - Choose a new password (`/reset-password/:token`)
- `invite.$token.tsx` - Accept a community invite (`/invite/:token`)
- `guidelines.tsx` - Community guidelines (`/guidelines`)
- `healthcheck.tsx` - Health check endpoint (`/healthcheck`)

## Communities

- `communities.tsx` - Layout with the list of your communities
- `communities._index.tsx` - Opens your first community, or a welcome page (`/communities`)
- `communities.browse.tsx` - Discover listed communities and request to join (`/communities/browse`)
- `communities.new.tsx` - Create a community (`/communities/new`)
- `communities.$communityId.tsx` - Community layout; creates invite links
- `communities.$communityId._index.tsx` - Community home with its items (`/communities/:id`)
- `communities.$communityId.manage.tsx` - Owner tools (`/communities/:id/manage`)
- `communities.$communityId.items.tsx` - Layout for the item routes below
- `communities.$communityId.items._index.tsx` - Search and filter items (`/communities/:id/items`)
- `communities.$communityId.items.new.tsx` - Add an item (`/communities/:id/items/new`)
- `communities.$communityId.items.$itemId.tsx` - Layout for one item
- `communities.$communityId.items.$itemId._index.tsx` - Item as other members see it (`/communities/:id/items/:itemId`)
- `communities.$communityId.items.$itemId.request.tsx` - Request to borrow (`/communities/:id/items/:itemId/request`)
- `communities.$communityId.items.$itemId.requests.tsx` - Requests for an item, for its owner (`/communities/:id/items/:itemId/requests`)

## Your items

- `items.tsx` - Layout and list of your items (`/items`)
- `items.new.tsx` - Quick add (`/items/new`)
- `items.$itemId.tsx` - Layout for one item
- `items.$itemId._index.tsx` - Item as its owner sees it (`/items/:id`)
- `items.$itemId.edit.tsx` - Edit an item (`/items/:id/edit`)
- `items.$itemId.photo.tsx` - Serves the uploaded photo (`/items/:id/photo`)

## Finding things

- `search.tsx` - Search items across your communities (`/search`)
- `tags.tsx` - Layout
- `tags._index.tsx` - Popular tags (`/tags`)
- `tags.$tagSlug.tsx` - Items with a tag (`/tags/:slug`)
- `tags.suggest.tsx` - JSON tag suggestions for the tag input (`/tags/suggest`)
- `lookup.book.ts` - JSON book lookup by ISBN or title (`/lookup/book`)
- `lookup.movie.ts` - JSON movie lookup by title (`/lookup/movie`)

## Everything else

- `lending.tsx` - Lending dashboard (`/lending`)
- `notifications.tsx` - Notifications (`/notifications`)
- `profile.tsx` - Your profile (`/profile`)
- `report.tsx` - Report a member, a community or something else (`/report`). `?userId=` or `?communityId=` preselects the target.
- `report.success.tsx` - Confirmation (`/report/success`), rendered inside `report.tsx`

## Admin

All of these require the `ADMIN` or `SUPER_ADMIN` role.

- `admin.tsx` - Layout and access check
- `admin._index.tsx` - Dashboard (`/admin`)
- `admin.reports.tsx` - Reports (`/admin/reports`)
- `admin.users.tsx` - Users and roles (`/admin/users`)
- `admin.communities.tsx` - Communities (`/admin/communities`)
- `admin.communities_.$communityId.tsx` - One community; archive or restore it (`/admin/communities/:id`). The trailing `_` keeps it from nesting inside the list page.
- `admin.users_.$userId.tsx` - One user; suspend or reinstate, history (`/admin/users/:id`)
- `admin.audit.tsx` - Log of admin actions (`/admin/audit`)
- `admin.stats.tsx` - Analytics (`/admin/stats`)
- `items.sync.ts` - JSON endpoint that uploads items saved offline (`/items/sync`)
- `push.subscribe.ts` - Push subscription for this device: subscribe, unsubscribe, public key (`/push/subscribe`)
