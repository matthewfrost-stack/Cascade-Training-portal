# Cascade Portal – Project Summary

> A concise reference document covering what this application does, how it is structured, and where to find key code. Read this first before diving into any specific area of the codebase.

---

## 1. What Is This App?

**Cascade Portal** is an internal web application for managing staff training compliance across multiple locations. It lets administrators, schedulers, and managers:

- Track which staff members hold which training certifications.
- Monitor upcoming expiry dates and flag staff who are overdue.
- Book and manage training events via a shared calendar.
- Set per-session booking limits and roster messages from the booking roster.
- Display training venues directly on booking calendar event cards.
- Maintain reusable booking checklist templates, including removing obsolete items.
- Sync training records from external systems (Atlas CSV import, Atlas auto-sync cron, iHasco sync).
- Record attendance automatically via Sign In App webhook integration.
- Record attendance manually via the booking roster or the Attendance Board (`/apps/attendance-board`).
- Track NVQ and Diploma qualification leads with timeline events.
- Manage staff accounts, locations, and course definitions.

The application is branded as "Cascade Portal" and is accessed via a tile-based home screen after login.

---

## 2. Tech Stack

| Layer | Technology |
|---|---|
| **Framework** | Next.js 16+ (App Router) |
| **Language** | TypeScript |
| **Styling** | Tailwind CSS (dark/light theme toggle) |
| **Database / Auth** | Supabase (PostgreSQL + Row-Level Security) |
| **Deployment** | Vercel (auto-deploys from `main` branch) |
| **Email** | Custom email utility via `src/lib/email.ts` (exports `escapeHtml`, `formatTime`, send helpers) |

---

## 3. Project Structure

```
training-portal/
├── src/
│   ├── app/                    # All Next.js App Router pages & API routes
│   │   ├── page.tsx            # Landing page (home tile selector)
│   │   ├── layout.tsx          # Root layout (sidebar, update notifier, auth)
│   │   ├── dashboard/          # Training hub – links to all sub-apps
│   │   ├── admin/              # Admin page (People / Setup / Emails / Reports / Data)
│   │   ├── training-matrix/    # Full staff × course compliance matrix
│   │   ├── apps/
│   │   │   ├── booking-calendar/      # Course booking and scheduling
│   │   │   └── training-course-checker/ # Course Breakdown / TNA (opened from Reports)
│   │   ├── analytics/          # Reporting and analytics views
│   │   ├── auth/               # Login, password-change flows
│   │   ├── profile/            # User profile page
│   │   ├── feedback/           # Feedback form for post-training reviews
│   │   ├── components/         # Shared React components (see §5)
│   │   └── api/                # All Next.js API routes (see §6)
│   ├── lib/                    # Shared utilities and hooks
│   │   ├── supabase.ts         # Supabase client singleton
│   │   ├── permissions.ts      # Role-based permission definitions
│   │   ├── useCurrentUserProfile.ts  # Auth + profile hook
│   │   ├── email.ts            # Email sending utility
│   │   ├── apiAuth.ts          # Server-side API auth helper
│   │   └── useAsync.ts         # Generic async state hook
│   ├── middleware.ts            # Route protection middleware
│   └── pages/                  # Legacy Next.js pages dir (minimal use)
├── .agents/skills/             # AI agent customisation rules (see §8)
├── PROJECT_SUMMARY.md          # ← You are here
└── package.json
```

---

## 4. Core Concepts

### Role Tiers
Every user has a `role_tier` stored in the `profiles` Supabase table. There are four tiers, from least to most privileged:

| Role | Typical capabilities |
|---|---|
| `staff` | View roster, view bookings, view own profile |
| `manager` | Above + view courses |
| `scheduler` | Above + create/delete bookings, edit roster |
| `admin` | Full access including staff management, admin tools |

Permissions are declared centrally in `src/lib/permissions.ts` and checked everywhere via `hasPermission(userRole, 'PERMISSION_KEY', 'action')`.

### Theme
The app supports dark and light modes. The active theme is stored as a class on `<html>` (`.dark`). Components listen for a custom `themeChange` DOM event to re-render on toggle. Dark mode is the default.

### Auth & Session Synchronization Across Windows/Tabs
Client auth state and role permissions are managed via `useCurrentUserProfile()` (`src/lib/useCurrentUserProfile.ts`).
- **Session Auto-Refresh**: Tokens approaching expiration are automatically refreshed via `supabase.auth.refreshSession()`.
- **Window/Tab Focus Sync**: Subscribes to `visibilitychange`, `focus`, and `storage` events to ensure user role permissions and access rights remain active when switching between browser windows and tabs without getting reset or lost.
- **Graceful Fallbacks**: If the `/api/profile` endpoint encounters transient network errors, active session state is preserved so permission checks do not crash or flash "Access Denied".

---

## 5. Key Pages

### Home & Training Dashboard (`/` & `/dashboard`)
`src/app/page.tsx`

The root landing page after login is the **Training Dashboard**: the everyday tools, in this order:
1. **Training Matrix** – `/training-matrix`
2. **Reports** – `/reports` (admin, scheduler: Compliance Report, Intelligence Hub, Feedback Results, Course Breakdown (TNA); managers go straight to the Compliance Report)
3. **Booking Calendar** – `/apps/booking-calendar`
4. **Qualifications Tracker** – `/apps/nvq-diploma` (enquiries, Care Certificate, Level 3, Level 5)

The Course Expiry Checker was removed on 2026-12-08: each person's expiry for a course now shows in the Booking Calendar's Add Staff list.

Matrix Sync moved to Admin → Data (2026-11-20).

Navigation (`SlideOutNav.tsx`): an **always-visible side strip** of coloured icon badges with a short label under each (Home, Matrix, Reports, Calendar, Today, Quals, Admin – admins only) and a drawer with the same items plus Admin shortcuts (Manage Staff, Emails & Feedback, Archive – admin only).

---

### Training Matrix (`/training-matrix`)
`src/app/training-matrix/components/MatrixLayout.tsx`

The most complex view. Displays every staff member's training status across all courses and locations.

**Key features:**
- Filterable by location, course, and staff name.
- Colour-coded compliance cells (green = valid, amber = expiring, red = expired).
- Summary metric cards at the top showing counts (expiring, expired, action required, allocated) — **hovering a card shows a popover** listing exactly who is in that category with dates, and **clicking opens a drill-down modal**.
- Inline date editing, override notes, and bulk update tools.
- State is managed via `MatrixContext` (`src/app/training-matrix/context/`).

---

### Course Breakdown / TNA (`/apps/training-course-checker`)
`src/app/components/TrainingCourseChecker.tsx` — opened from the Reports page; admin + scheduler only (`COURSE_BREAKDOWN.canView`).

The Training Needs Analysis (TNA) tool. Aggregates training records across the whole organisation.

**Key features:**
- Summary stats (expiring soon, already expired, etc.) — **hovering shows a popover** with names and dates; **clicking expands a full detail modal**.
- Course-level breakdown and location filters.
- Data is fetched from `/api/courses/expiring` and related endpoints, then mapped into a normalised structure using `ensureCourse` / `ensureLocation` helpers.

---

### Booking Calendar (`/apps/booking-calendar`)
`src/app/apps/booking-calendar/CalendarPage.tsx`

A calendar interface for creating and managing training events.

**Key features:**
- Monthly / weekly calendar view.
- Event cards show course, training venue, date/time, and current capacity.
- Create bookings with course, location, date, time, and max capacity.
- Attach staff members to bookings (booking modal with roster).
- Admins and schedulers can use roster Settings to set a date-specific booking limit and a message shown at the top of the roster.
- Booking limits reuse `course_event_overrides`; roster messages reuse `training_events.notes`.
- Email notifications on booking confirmation or cancellation.
- Attendance, absence, lateness, staff removal, and CSV export.
- Both the Add Staff and Roster tabs group staff by location with collapsible sticky headers that stay visible while scrolling.

---

### Admin (`/admin`)
`src/app/admin/page.tsx`

One admin page (2026-11-20: the old "Training Control Centre" and the separate Admin Tools page `/admin-tools` were merged; `/admin-tools?open=…` forwards here). Admins only (schedulers are sent to `/reports`). Reached from ⚙️ Admin in the side menu (the Booking Calendar's own Admin button was removed as a duplicate). Sections:
- **People** (admin): Manage Staff (`AddStaffModal`), Archive & Restore (`/admin/archive`), Clean Duplicates (`DuplicateRemovalModal`).
- **Setup** (admin): Manage Venues, Course Catalog, Checklist Template.
- **Emails** (admin): link to **Emails & Feedback** (`/automation-control`).
- **Reports**: a link to the Reports page.
- **Data** (admin): Matrix Sync (`MatrixSyncModal`).

**Emails & Feedback** (`/automation-control`, admin): a panel at the top lists every automatic email with its state (feedback email, booking reminders, monthly manager email – shown "paused" while `MANAGER_DIGEST_SCHEDULE_ON` in `src/lib/emailSwitches.ts` is false, test mode). Tabs (`?tab=`): Feedback questions, Feedback & reminder emails, Send feedback now, **Manager emails** (`ManagerDigestModal inline`), **Test mode & sent emails** (`EmailTestAndLog.tsx`, moved from the old Notifications pop-up).

Older notes on the individual tools:
- **Location Manager** – create and manage training locations, including each home's managers' email (Google Group) for the monthly training-due email and who regulates it (CQC or Ofsted).
- **Manager Emails** – see each home's expired / expiring / allocated counts, send yourself a preview, or send this month's emails on demand (`ManagerDigestModal`).
- **Course Catalogue** – define courses and set default capacity. Date-specific limits are managed from the booking roster.
- **Checklist Template** – add, edit, reorder, activate/deactivate, configure invoice inputs, and remove checklist items.
- **Automation Control** – configure scheduled jobs (e.g. feedback email triggers).

---

## 6. Shared Components (`src/app/components/`)

| Component | Purpose |
|---|---|
| `FixedHeader.tsx` | Top header with theme toggle and profile dropdown |
| `TrainingCourseChecker.tsx` | TNA summary + drill-down (see §5) |
| `RecordHoverPopoverModal.tsx` | Reusable hover popover + click-to-expand modal for record lists |
| `AddStaffModal.tsx` | Multi-step modal for creating a new staff member |
| `BookingModal.tsx` | Booking form, roster, attendance, export, roster settings; both tabs have collapsible sticky location headers |
| `RosterSettingsModal.tsx` | Edit per-session booking limits and roster messages |
| `ChecklistTemplateModal.tsx` | Manage reusable checklist items, including removal |
| `AttendanceReasonsModal.tsx` | Admin → Setup → Attendance Reasons: add, rename, reorder, remove (hide) lateness and absence reasons |
| `EmailTestAndLog.tsx` | Email test mode and sent-email log (Emails & Feedback page) |
| `UpdateNotification.tsx` | Polls `/api/version` and shows a toast when a new deploy is detected |
| `MatrixSyncModal.tsx` | Import options: Atlas upload or location CSV |
| `ManagerDigestModal.tsx` | Admin view of the monthly manager email: per-home counts, preview to self, send now |
| `LocationManagerModal.tsx` | CRUD for locations |
| `CourseManagerModal.tsx` | CRUD for course definitions |
| `DuplicateRemovalModal.tsx` | Detect and merge duplicate staff records |
| `SlideOutNav.tsx` | Mobile-friendly slide-out navigation |
| `SessionTimeout.tsx` | Inactivity auto-logout with 60-second countdown warning modal |
| `ThemeToggle.tsx` | Dark/light mode switcher |

---

## 7. API Routes (`src/app/api/`)

All routes are Next.js Route Handlers (server-side). Authentication is checked server-side using `src/lib/apiAuth.ts`.

| Route | Auth | Purpose |
|---|---|---|
| `/api/add-staff` | admin | Create a new staff member (auth user + profile + matrix init with retry) |
| `/api/delete-staff` | admin | Delete a staff member |
| `/api/profile` | session | Get/update the current user's profile (rollback-safe email sync) |
| `/api/admin/reset-user-password` | admin | Admin sets a user's password directly |
| `/api/auth/sign-out` | none | Revoke token and clear auth cookies |
| `/api/auth/change-password` | session | User changes own password |
| `/api/auth/complete-password-change` | session | Clear the `password_needs_change` flag after forced password change |
| `/api/auth/forgot-password` | **public** | Self-service reset: always replies the same, sends the email after the response (`after()`); max 3 per address per hour (from `email_logs`) plus a soft per-IP limit |
| `/api/courses/expiring` | all roles | Get certifications expiring within N days |
| `/api/courses/expired` | all roles | Get expired certifications |
| `/api/courses/allocated-training` | all roles | Get allocated training records |
| `/api/update-course` | admin | Update a training record (completion date, expiry, override) |
| `/api/bulk-update-training` | admin+ | Batch update multiple training records |
| `/api/training-matrix` | all roles | Fetch the full matrix data (location-scoped) |
| `/api/training-matrix/bootstrap` | all roles | Bootstrap matrix data for a location |
| `/api/training-matrix/import-csv` | admin | Import training matrix from CSV |
| `/api/reports/compliance` | admin/scheduler/manager | Compliance overview (all scoped homes) or one home (`?locationId=`), hours for `from`/`to` |
| `/api/reports/compliance/snapshot` | admin/scheduler | `POST { locationId, note? }`: take a check snapshot of one home (kept; never overwritten) |
| `/api/training-matrix/history/restore` | admin/scheduler | Put a matrix cell back to its values before one history entry |
| `/api/training-matrix/history` | admin/scheduler/manager | History of one matrix cell (person + course incl. Careskills copy + home), newest first, location-scoped |
| `/api/training-matrix/staff-group` | admin+ | Manage staff groups in the matrix |
| `/api/book-staff` | admin/scheduler/manager | Add staff to a booking (manager location-scoped) |
| `/api/booking-calendar` | all roles | Fetch booking calendar events |
| `/api/booking-calendar/summary` | all roles | Fetch calendar summary view |
| `/api/booking-calendar/attendance` | admin, scheduler | Save present / minutes late / late reason / absence reason on a booking (Roster, Attendance Board, Intelligence Hub) |
| `/api/booking-calendar/checklist` | admin, scheduler | Session checklist: load + sync with template (GET), tick / untick / invoice number (POST) |
| `/api/booking-calendar/cancel-event` | admin, scheduler | ❌ Cancel Event: removes the session + bookings (copy kept in deleted_items), then emails those booked |
| `/api/booking-calendar/roster-settings` | all (GET) / admin, scheduler (PUT) | Roster ⚙ Settings: booking limit for the day, roster message, breaks, session times |
| `/api/booking-calendar/schedule` | admin/scheduler | Schedule Session: course + room lists (GET), create session with room clash check (POST) |
| `/api/booking-calendar/course-status` | admin, scheduler, manager | Each person's matrix status for a session's course (Add Staff labels), role-scoped |
| `/api/courses/matrix-links` | admin | GET/PUT which matrix column(s) each calendar course counts for |
| `/api/roster/export` | admin/scheduler | Export scoped roster data as CSV |
| `/api/admin/checklist-template` | admin | Manage reusable checklist templates |
| `/api/send-booking-confirmation` | admin/scheduler | Send a confirmation email for a booking |
| `/api/send-booking-cancellation` | admin/scheduler | Send a cancellation email |
| `/api/email/send` | admin/scheduler | Send an arbitrary email (generic error response, no SMTP leak) |
| `/api/email-logs` | admin/scheduler | Retrieve email send history |
| `/api/atlas/import` | admin | Parse and import an Atlas Excel export (schema-aware) |
| `/api/atlas/sync` | cron/admin | Auto-sync training records from Atlas |
| `/api/integrations/sign-in-app/webhook` | HMAC | Receive Sign In App webhooks, mark all daily bookings as attended |
| `/api/automations/feedback-emails` | cron/admin | Send feedback/reminder emails (duplicate-safe) |
| `/api/automations/roster-no-shows` | cron/admin | Send no-show notifications to admins |
| `/api/automations/manager-digest` | cron/admin | Monthly training-due email to each home's managers (GET+cron = send; POST `{action: status\|preview\|send}` for admins) |
| `/api/qualifications` | admin/manager/scheduler | List and create NVQ/Diploma qualification leads (location-scoped) |
| `/api/qualifications/[id]` | admin/manager/scheduler | Update or delete a qualification lead (location-scoped) |
| `/api/qualifications/[id]/timeline` | admin/manager/scheduler | Add timeline events to a qualification lead |
| `/api/locations/user-locations` | all roles | Get locations the user has access to |
| `/api/remove-staff-from-location` | admin/scheduler | Remove a staff member from a location |
| `/api/archive` | admin | Archive old or inactive records |
| `/api/archive/delete-booking` | admin/scheduler | Delete an archived booking |
| `/api/archive/remove-location-course` | admin/scheduler | Remove a course from a location |
| `/api/test-email` | admin/scheduler | Send a test email to verify SMTP configuration |
| `/api/version` | none | Returns current build timestamp (used by UpdateNotification) |

---

## 8. Authentication & Middleware

`src/proxy.ts` (Next.js 16's replacement for `middleware.ts`) intercepts page requests. Unauthenticated users are redirected to `/login`. The proxy reads the Supabase session cookie server-side.

**The proxy skips `/api/*`** (see its `matcher`), so every API route must authenticate itself — `requireRole()` for App Router routes, a session check for the one Pages Router route (`src/pages/api/matrix-headers.ts`), `isAuthorizedCronHeader()` for cron, HMAC for the Sign In App webhook.

User profile data (including `role_tier`) is fetched client-side using the `useCurrentUserProfile` hook, which caches the profile for the session.

Session timeout: after 5 minutes of inactivity a warning modal appears with a 60-second countdown. Users can extend the session or log out immediately. If the countdown reaches zero, the user is signed out and redirected to `/login`. The timeout is shared across tabs via `localStorage`.

Password change enforcement: if `profile.password_needs_change === true`, the user is redirected to `/auth/change-password-required` on every page load until they set a new password.

**Password emails** (`src/lib/passwordLinks.ts`, `sendPasswordResetEmail()` in `src/lib/email.ts`): admin resets, new-staff welcome emails and the login page's "Forgotten your password?" all send a one-time Supabase *recovery* link to `/auth/confirm?token_hash=…`. That page only uses the token when the person presses **Set my password** (so Outlook Safe Links can't use it up), then sends them to `/auth/set-password`. Both password pages use `src/app/auth/SetPasswordForm.tsx`. The link's base URL comes from env vars (`VERCEL_BRANCH_URL` on previews, then `NEXT_PUBLIC_APP_URL`, then `VERCEL_PROJECT_PRODUCTION_URL`), never the request Host header. Old-style links that reach `/auth/callback` without a code are sent to `/auth/forgot-password?expired=1`.

---

## 9. Data Flow – Training Records

```
Supabase DB
  └── training_records table
        (staff_id, course_id, location_id, completion_date, expiry_date, override_note)
              │
              ├── /api/training-matrix  →  MatrixLayout.tsx  (grid: all staff × all courses)
              └── /api/courses/expiring →  TrainingCourseChecker.tsx  (Course Breakdown / TNA)
```

External data can be imported via:
- **Atlas CSV** – `/api/atlas/import` parses the CSV and upserts records.
- **Atlas Auto-Sync** – `/api/atlas/sync` runs on a cron schedule to pull the latest completions.
- **iHasco Sync** – syncs iHasco training completions into the matrix.
- **Location CSV** – via `MatrixSyncModal`, uploads per-location training exports.

### Attendance Flow

Attendance can be recorded three ways:
1. **Sign In App** (automatic) – Staff sign in at a physical device. The webhook (`/api/integrations/sign-in-app/webhook`) matches the visitor to a profile and marks all their bookings for that day as attended.
2. **Attendance Board** (admin/scheduler) – `/apps/attendance-board` (the roster's "Attendance Board" button opens it on that session's day) to mark attendance on every session. Replaced the kiosk register on 2026-12-07.
3. **Manual** – Via the booking roster in the calendar.

---

## 10. Agent Configuration (`.agents/`)

Three categories of AI agent configuration live here:

### Skills (`.agents/skills/`)
Tell the agent *how* to behave for specific categories of work.

| Skill | When to use |
|---|---|
| `additive-development` | Adding any new feature – never break existing code |
| `training-ui-patterns` | Building UI components for training/progress screens |
| `training-data-standards` | Modifying user progress, course state, or backend endpoints |
| `feature-verifier` | After implementing a feature – verify build passes |

### Workflows (`.agents/workflows/`)
Give the agent a precise, step-by-step checklist for repeatable tasks.

| Workflow | Purpose |
|---|---|
| `new-training-component.md` | 4-step process: inspect types → draft isolated component → wire import → verify build |

Usage: *"Run the new-training-component workflow for a QuizCard element."*

### Rules (`.agents/rules/`)
Always-on workspace constraints that apply to every agent invocation.

| Rule file | Effect |
|---|---|
| `mandatory-planning.md` | Forces an Implementation Plan before any code changes; limits task scope to ≤3 files; requires `PROJECT_SUMMARY.md` to be updated after every feature addition |

---

## 11. Current Development Status

### Schedule Session lists empty for schedulers (2026-12-15)

- Schedulers saw empty **Course** and **Room** lists in Schedule Session. The pop-up read `courses`/`venues` with the browser client; when the browser's Supabase token is missing or stale, RLS returns no rows and no error (same cause as the matrix, see `/api/training-matrix`).
- NEW `/api/booking-calendar/schedule` (admin, scheduler; service client): **GET** returns the course and room lists, **POST** creates the session with the same checks as before (finish after start, breaks fit, room clash on every day, Team Teach Level 2 also books the next day). `ScheduleModal.tsx` now uses it and shows a red message instead of empty lists if loading fails. Schedulers still cannot add courses or rooms (user's decision). No SQL.

### Attendance and session checklist save through the server (2026-12-15)

- NEW `/api/booking-calendar/attendance` (PATCH, admin + scheduler = `ATTENDANCE.canMark`): `{ bookingId, updates }`, only `attended_at`, `minutes_late` (0-1440), `late_reason`, `absence_reason`; confirms the booking was updated. NEW `src/lib/saveAttendance.ts` (`saveAttendance()` → null or the error message) used by the booking pop-up's Roster (`BookingModal.updateBooking`), the Attendance Board and the Intelligence Hub reason pop-ups (`analytics/page.tsx saveReason`). Same instant on-screen update and undo-on-failure as before; the alert now says why it failed.
- NEW `/api/booking-calendar/checklist` (admin, scheduler): **GET** `?sessionId=` creates/syncs the session's checklist with Admin's template (adds missing items, matches order) and returns items, ticks and invoice item names; **POST** `{ sessionId, itemId, action: complete|uncomplete|invoice, value? }` (item must belong to the session; who ticked it is the signed-in user, looked up on the server). `BookingChecklistModal.tsx` uses it; its `userName`/`userId` props are now unused (optional).
- Reason: browser-client writes with a stale sign-in token are blocked by RLS without an error. No SQL. Went straight to main at the user's request (built with `npm run build`, not tested on dev first).

### Cancel Event through the server, emails only after it's gone (2026-12-15)

- NEW `/api/booking-calendar/cancel-event` (POST, admin, scheduler). Order: load the session + bookings (with each person's email) → keep a best-effort copy in `deleted_items` (`entity_type 'training_event'`, snapshot of the event and its bookings, for putting back by hand) → delete bookings → delete the session and confirm it was removed → only then send the "booking cancelled" emails (same `sendBookingCancellationEmail`, test-mode headers passed through). Returns `emailed` / `notEmailed`.
- `BookingModal.handleCancelEvent` calls it instead of emailing first then deleting from the browser (a stale sign-in could block the delete silently: people were emailed while the session stayed). If anyone couldn't be emailed, the user is told to let them know. Only `booking_checklists` reference `training_events` (ON DELETE CASCADE). No SQL.

### Roster Settings load and save through the server (2026-12-15)

- NEW `/api/booking-calendar/roster-settings`: **GET** `?eventId=` (all roles that open the booking pop-up) returns the day's booking limit (`course_event_overrides`, course + date), roster message, breaks and times; **PUT** (admin, scheduler) saves them with the same checks as before (limit ≥ 1 or blank, breaks 0-1440 and fit the session, finish after start, room clash when times change) and confirms the session row was really updated.
- `RosterSettingsModal.tsx` and `BookingModal.fetchRosterSettings` use it instead of browser-client reads/writes, which a stale sign-in token made fail silently (looked saved, nothing changed). The modal's `courseId`/`venue` props were removed (the server reads them from the session). No SQL.

### Pop-ups scroll when zoomed in (2026-12-15)

- Reported on a zoomed-in Chromebook: a pop-up taller than the screen had its top (and close button) pushed off the top edge with no way to scroll up. Cause: every overlay was `fixed inset-0 flex items-center` with no scrolling.
- Fix on all 27 overlays (18 files): `items-center` → `items-center-safe` (CSS `align-items: safe center`: centred when it fits, starts at the top when it doesn't) plus `overflow-y-auto` on the overlay. **New pop-ups should use the same two classes.** Side menu drawer and Attendance Board TV mode already scrolled; unchanged.

### Unused code removed (2026-12-15)

- Nothing imported or called these, so they were deleted (no change to what anyone sees). **Components:** `ChangePasswordModal`, `ProfileDropdown` (old header menu, replaced by `FixedHeader`), `CourseOverrideModal`, `ExportRosterButton`, `HomeButton`, `RosterModal`, `SendEmailModal`, `TroubleshootingChecklist`. **API routes:** `/api/debug-profiles`, `/api/debug-email-config`, `/api/force-delete-profile`, `/api/cleanup-orphaned-profiles`, `/api/send-password-reset` (Admin reset uses `/api/admin/reset-user-password`), `/api/send-course-notification`, `/api/staff/by-location`, `/api/courses/by-location`, `/api/courses/locations`, `/api/training-matrix/records` (matrix loading moved to `/api/training-matrix` in 8a30552).
- Kept on purpose: `/api/integrations/sign-in-app/webhook` (called by Sign In App from outside) and `/api/matrix-headers` (Course Breakdown). Old docs in `docs/archive/` still mention some removed routes; they are history only.

### Change your own password on My Profile (2026-12-15)

- **My Profile** (`/profile`, every role) has a **Change password** section under the details form, with its own button: current password, new password, confirm. At least 8 characters, must match, must differ from the current one. Green message on success; you stay signed in.
- `/api/auth/change-password` now **checks the current password** first (it didn't before): it looks up the login email (`auth.admin.getUserById`) and calls `signInWithPassword` on a throwaway client that keeps no session (it is never signed out: a global sign-out would end the user's real sessions). Wrong password → "Your current password is incorrect."; Supabase rate limit → "Too many attempts". Auth uses `requireRole`, so a stale browser token falls back to cookies.
- No SQL, no emails. `ChangePasswordModal.tsx` / `ProfileDropdown.tsx` are old and unused (not imported anywhere). Live and dev share logins: changing a password on dev changes it on live.

### Edit session times after booking (2026-12-15)

- **Roster → ⚙ Settings** (admin, scheduler) now has **Session times** (Start / Finish) above the booking limit. Saves `training_events.start_time/end_time` (RLS already lets schedulers/admins write; no SQL). Checks: both times needed, finish after start, breaks fit in the new length, and the same room clash check as Schedule (same date + venue, this session left out) — a clash blocks the save.
- The booking pop-up header, paid time and the 10 s roster refresh read the times from the event (`rosterSettings.startTime/endTime`), so they update straight away; training hours / Intelligence Hub use the event times already.
- No email to booked people (staff emails not on yet): an amber note tells the user to let them know, and that sign-ins already recorded keep their minutes late against the old start. Files: `RosterSettingsModal.tsx`, `BookingModal.tsx`.

### Expiry in the booking list; Expiry Checker removed (2026-12-08)
- **Add Staff labels:** in `BookingModal` → Add Staff, each person shows where they are on the session's course, from `/api/booking-calendar/course-status?eventId=` (NEW, service client because of RLS; managers/schedulers only get people linked to their homes). Calendar events use `courses`, the matrix uses `training_courses`, so they are matched by name ("X" = "X (Careskills)", `canonicalCourseName`). Latest completion across all homes wins. Colours follow the matrix: green in date / One-Off, amber expires within 2 months, red expired or no expiry date; a small "Allocated" line if also allocated. No date → the matrix's words: Allocated (+ Exp date if any), Not Yet Due, N/A, or Missing (no record). If the course is on no matrix, no labels and a one-line note.
- **Urgency order:** within each home, red → amber → Missing → Allocated → Not Yet Due → green → N/A, then soonest expiry, then name. Search box unchanged.
- **Removed:** `/apps/expiry-checker` and `CourseExpiryChecker.tsx`, its dashboard tile and side-strip/drawer links. The `/api/courses/expiring|expired|allocated-training` routes stay (Course Breakdown uses them).
- **Course → matrix links** (NEW table `course_matrix_links`, migration `20261208120000_course_matrix_links.sql`, both schemas, RLS: logged-in read, admins write): calendar `courses` and matrix `training_courses` names often differ (only 8 of 18 live calendar courses matched by name), so each calendar course is linked to one or more matrix columns in **Admin → Setup → Courses** ("Matrix:" line + **Change** picker; closest names first; shows how many homes have each column; a new course opens the picker straight after it's added; "⚠ Not linked to the matrix" when nothing links or matches). Loaded/saved by `/api/courses/matrix-links` (NEW, admin; GET/PUT). No links → falls back to the same-name column. Pre-filled 8 Dec: STAR→Manager and Lead Keyworker Star; Team Teach Level 2→TT Positive Behaviour Training Level 2 + TT Intermediate Level 2 (Felix); Team Teach Refresher→the same two (refresher renews Level 2 if done before expiry, else the full course is needed); Team Teach Advanced→TT Positive Behaviour Training Advanced Modules + Advanced Module Ground Holds + Weapons (Felix); Norfolk Steps - Up & Advanced→Norfolk Steps - Up + Advance; Essential Autism→Accredited Essential Autism; Fire Marshal→Fire Marshall (Group only); Safeguarding Adults (typo "Safeguaring" fixed)→Safeguarding Adults Awareness; Medication Management→Medication Classroom; Advance Medication and Audits→Advanced Medicines & Audit + Advanced Medicines & Audits; Oral Health→Oral Hygiene.
- **Refresher sessions** (calendar course name contains "Refresher"): a refresher only renews a course that is still in date, so red (expired / no expiry date) and Missing lines add **"Needs full course"**.
- **Per home:** each person is judged only on the linked columns their home's matrix has (`location_training_courses`), one line per column (named only when they have more than one); none → grey "Not on their matrix" (sorted last). Urgency = their most urgent line.
- **Course Breakdown (TNA)** now has a tile on Reports (new `COURSE_BREAKDOWN` permission: admin, scheduler; page blocks other roles; back goes to /reports; heading renamed from "Training Course Checker"). No SQL.

### Roster live refresh + Attendance Board (2026-12-07)
- **Booking roster refreshes itself:** while the Roster tab of `BookingModal` is open it re-reads `/api/booking-calendar` every 10 s and when the browser tab regains focus, so Sign In App and Attendance Board changes appear without closing the pop-up. It skips a refresh while a save is in flight or the cursor is in a roster box (`data-roster-list`), and a failed background refresh never clears the list.
- **Attendance Board** `/apps/attendance-board` (NEW, `ATTENDANCE_BOARD.canView`: admin, scheduler, manager; dashboard tile + side-strip "Today"): every session on a day (today by default; ◀ ▶ / date picker). Each session lists everyone booked (home, then name, like the roster) with a status pill: Present / Late (present + minutes late) / Absent (absence reason given) / Booked (not signed in yet), plus counts for each status per session and for the day, a progress bar, sign-in time, minutes late + reason and absence reason. Auto-refreshes every 10 s (same skip rules). Admins/schedulers (`ATTENDANCE.canMark`) can mark present, minutes late, late reason and absence reason, saving the same `bookings` fields as the roster. **Full screen** = display-only big text for a TV (falls back to a page-filling view where the Fullscreen API is blocked). `?date=YYYY-MM-DD` opens a given day. Each row says how the person was marked: "Signed in HH:MM via Sign In App" (attendance_source sign_in_app and attended_at = attendance_marked_at, as the webhook saves them), "Marked present HH:MM on the kiosk" (old kiosk rows) or "Marked present HH:MM by hand" (anything else, incl. a hand re-mark after a Sign In App sign-in). Late shows "Nm late · <reason>" or "reason not given yet" for the automatic "Sign In App"/"Kiosk register" labels (`isAutoLateLabel` in `src/lib/attendanceReasons.ts`), and the late-reason dropdown shows those as blank. Data is role-scoped by the existing calendar route; no SQL.
- **Kiosk register removed:** `/apps/booking-calendar/kiosk` and `/api/attendance/kiosk` deleted; the roster's "Kiosk Register" button is now "Attendance Board" (opens the board on that session's day). Past bookings marked by the kiosk keep `attendance_source = 'kiosk'` and the "Kiosk register" late label, which the Intelligence Hub still groups as "Not specified".

### Archive: search + restore unlocks the login (2026-11-19)
- `/admin/archive` has a **search box** (name, type, home, email). While searching, every matching day group is open and a "N of M match" count shows.
- **Restoring a deleted person now unlocks their login** (`unlockLogin` in `src/app/api/archive/route.ts`): deleting staff swaps the login email for `deleted-…@system.local`, sets a random password and bans sign-in; restore puts the saved email back and lifts the ban. The password stays random, so use Reset Password afterwards; the page shows a message saying so. Logins are shared by live and dev.

### Level 5: "add person" picker leaves out head office and schools (2026-11-25)
- `buildLevel5` only offers staff linked to at least one location with `care_cert_required` (so With Group / head office and the schools are left out once unticked in Manage Venues). People already on the Level 5 list are unaffected.

### Compliance report: "Never done" removed (2026-12-01)
- `/reports/compliance` no longer shows the never-completed count: removed from the all-homes table, the Expired tiles, "Since the last check", check history, the By course table and the Excel export. Never-completed cells still count against the compliance % (unchanged), and the by-person list (screen + PDF) still shows "Never completed" so managers know who to book. Snapshots still save the `missing` number; it just isn't shown.

### Level 3: probation labels (2026-12-03)
- The `not_started` band now reads ⚪ **"In probation – ends <date>"** and `not_enrolled` reads **"Probation ended – not enrolled"** (stronger amber, so it stands out; orange stays "due soon"). Probation = `ENROL_WITHIN_MONTHS` (3) from the **company start date** (`probationEnds()` in `src/lib/diploma.ts`; `DiplomaRecord.companyStartDate`), not the children's-home date, so staff who moved from another site aren't put back on probation. Level 3 (children's) only; Level 5 and Care Certificate unchanged. No migration.
- Compliance report: people **In probation** no longer count as "needs action" and aren't in the action list (grey count only); from the day probation ends they're listed as "Probation ended – not enrolled".

### Level 3: "Not started" no longer shows as "On track" (2026-12-01)
- New band `not_started` in `src/lib/diploma.ts` (grey ⚪ "Not started"). Someone marked Not started is never green: they show "Not started" for their first 3 months (`ENROL_WITHIN_MONTHS`), then 🟡 "Not enrolled yet", then 🟠 due soon / 🔴 overdue as before. Only Enrolled / In progress people can be "On track". In the filter, Excel export and the compliance report (counts as needing action). No migration.
- Starting the course late does not move the deadline: it stays 2 years from starting a care role (reg 32(5)); only a reg 32(6) deferral changes it.

### Attendance reasons managed by admins; edit reasons from the Intelligence Hub (2026-11-25)
- New table `attendance_reasons` (kind `late`/`absence`, label, sort_order, is_active; migration `20261125120000_attendance_reasons.sql`, seeded with the old fixed lists). Read: any logged-in user; write: admins only (RLS). Managed in Admin → Setup → **Attendance Reasons** (`AttendanceReasonsModal.tsx`). Removing a reason only hides it; bookings keep the text they were saved with. Shared helpers in `src/lib/attendanceReasons.ts` (`useAttendanceReasons` falls back to the built-in lists if the table isn't there; `reasonOptions` keeps a booking's current value in the dropdown).
- Booking window (`BookingModal.tsx`) lateness and absence dropdowns use the list (unchanged otherwise).
- Intelligence Hub (`/analytics`): in the "Late Arrivals / Absences – reason" pop-ups and the per-group Absences pop-up, admins and schedulers (`ATTENDANCE.canMark`) get a reason dropdown per person that saves straight to `bookings.late_reason` / `absence_reason` and regroups the charts at once. Sign In App / kiosk automatic labels show as "Not specified".

### Level 3: deferred deadline (2026-11-25)
- Children's Homes Regulations 2015 reg 32(6): the 2-year deadline can be deferred for part-time staff or after a long break from a care role. The Level 3 edit panel has "Deadline deferred" (new deadline + reason, required; must be after start + 2 years), stored in the existing `staff_qualifications.extended_to` / `extension_reason` (no migration). Shown under the deadline in the table, in the Excel export, and as "(extended)" in the compliance report. Only while not started / enrolled / in progress. `diplomaDue()` in `src/lib/diploma.ts`.
- Checked against the regs 25 Nov: L3 = 2 years from starting a care role in a home (reg 32(5)) ✔. L5 for RMs is 3 years from starting to manage a home (reg 28(3)); the tracker's in-house 2 years from enrolment stays (user: RMs arrive already holding it). Care Certificate stays at children's homes as company policy (not an Ofsted requirement).

### Care Certificate: schools left out (2026-11-25)
- New `locations.care_cert_required` (default true; migration `20261125100000_care_cert_required.sql` sets it false for any location named "…school…"). Ticked per home in Manage Venues ("Care Certificate required"); the venue card shows "🩺 Care Certificate not required" when off.
- The Care Certificate tab, the compliance report's Care Certificate counts (schools show "–") and `canManagePerson` for CARE_CERTIFICATE only include homes with it ticked (`careCertHomeIds` in `src/lib/careCertificateTracker.ts`; before the migration runs, every home is included). Saved records for school staff are kept and reappear if the school is ticked again.

### Level 3: staff who moved from another site; Manage Venues warning (2026-11-20)
- New optional `staff_qualifications.home_start_date` (migration `20261120120000_level3_home_start.sql`). In the Level 3 edit panel, "Moved from another site" + "started at a children's home" date: the 2-year clock (and the 3-month enrol prompt) runs from that date instead of the company start date (`clockStart` in `src/lib/diploma.ts`). The company start date and the Care Certificate are unchanged. Shown as "Moved in: …" in the table, a column in the Excel, and used by the compliance report's Level 3 counts.
- Manage Venues (`LocationManagerModal.tsx`): before saving, asks to confirm if an Ofsted home whose name has no "school" is left without the Level 3 tick, or if the save would take a home off the Level 3 tracker (e.g. regulator changed or tick removed). Applies to adding and editing.

### Navigation tidy-up (2026-11-20)
- **Icons**: the emoji on the dashboard, Reports page, Admin page and side menu were replaced with matching Lucide line icons on coloured badges, defined once in `src/lib/appIcons.tsx` (`<AppIcon name=… size=… />`; `TileButton` takes `icon`). Each area keeps one icon and colour everywhere: Matrix purple grid, Reports green chart, Calendar blue, Qualifications amber cap, Expiry rose calendar-clock, Admin grey cog. Qualifications Tracker tabs: Enquiries (inbox), Care Certificate (book with tick), Level 3 (award), Level 5 (medal). The unused `AdminToolsPanel.tsx` was removed.
- **Reports page** (`/reports`, `src/app/reports/page.tsx`): Compliance Report, Intelligence Hub and Feedback Results in one place, for admins and schedulers (new permissions `INTELLIGENCE_HUB`, `FEEDBACK_RESULTS` in `permissions.ts`). Managers, who can only see the compliance report, go straight to it. Schedulers can now read feedback results (`GET /api/feedback/results` allows scheduler); deleting a response stays admin-only. Admin is now admin-only in the menu and on the Booking Calendar. Back from the three reports goes to `/reports`.
- One **Admin** page (`/admin`) with People / Setup / Emails / Reports / Data sections; `/admin-tools` forwards to it. Side menu ⚙️ Admin for admins and schedulers (schedulers previously only reached it via the Booking Calendar's "Training Dashboard" button, now "⚙️ Admin").
- **Emails & Feedback** (`/automation-control`): every automatic email with on/off at the top; Manager emails and Test mode & sent emails moved in as tabs.
- Dashboard: Matrix Sync moved to Admin → Data; tiles reordered; "NVQ & Diploma Tracker" renamed **Qualifications Tracker** (same URL). Compliance Report added to the side menu. Unused `AppSidebar.tsx` removed.

### Level 5 Diploma tracker (2026-11-20)
- **"🏅 Level 5 Diploma – RMs & Deputies"** tab on `/apps/nvq-diploma` (`?tab=level5`, `src/app/components/Level5Tracker.tsx`). Level 5 Diploma in Leadership & Management for **Registered Managers and Deputies at every home**. People are added by hand ("+ Add person": staff member, role) and can be removed (deletes the record and certificate). Visibility as the other tabs: admins all; managers/schedulers people linked to their homes.
- In-house rule (`src/lib/level5.ts`): deadline = **enrolment date + 2 years** (or an agreed extension with reason, after the normal deadline). No time limit on enrolling (unlike Level 3 / Care Certificate, there's no start-date clock). Bands: overdue / enrolment date needed (marked enrolled with no date) / due within 6 months / on track / not enrolled yet (no deadline) / qualified / not required. Completed/equivalent need a date and certificate; not required needs a note. Filters: home, role, band, name; Excel download.
- `GET|POST|PUT|DELETE /api/level5`; server assembly `src/lib/level5Tracker.ts`. Records: `staff_qualifications` with `qualification = 'L5_LEADERSHIP'`, new `role` column (`registered_manager` / `deputy`). Certificates via `/api/qualification-certificates` (`L5_LEADERSHIP` added to `qualificationAccess.ts`; an upload can't add someone to the list).
- Migration `20261120100000_level5_tracker.sql`. Not in the compliance report yet (by choice).

### Compliance report: Level 3 Diploma and Care Certificate (2026-11-19)
- `/reports/compliance` now shows the two qualification trackers **separately from the training compliance %** (no percentage; status counts only). Overview table: "Level 3 Diploma" (children's homes with `diploma_required`; "–" elsewhere) and "Care Certificate" (every home) columns = number overdue plus "N others to check" (start date needed, due soon, not enrolled). Each home's page: a **Qualifications** section with a count per status and the list of people needing action with their deadline (extensions marked); included in the PDF and as a **Qualifications** sheet in the Excel download.
- Built in `src/lib/complianceReport.ts` (`QualSummary`, `qualificationsByHome`) from `buildDiplomaHomes` / `buildCareCertHomes`, so the rules are exactly the tracker tabs'. If the tracker tables are missing the report still loads without them. Not saved in check snapshots (possible later).
- Agreed rule: every person with a start date is counted (no cut-off date); long-serving staff who did the Care Certificate elsewhere or hold an equivalent are marked in the tracker (equivalent / not required).
- Data: staff start dates bulk-filled on 19 Nov from the user's "Start Dates" sheet (SQL, blanks only).

### Care Certificate tracker (2026-11-18)
- **"📘 Care Certificate – all homes"** tab on `/apps/nvq-diploma` (`?tab=care`, `src/app/components/CareCertificateTracker.tsx`). Everyone at every home the user can see (admins all; managers/schedulers their homes). Deadline = `profiles.start_date` + 12 weeks (`src/lib/careCertificate.ts`), or an agreed **extension** (`extended_to` + required `extension_reason`, must be after the normal deadline). Bands: overdue / start date needed / due within 2 weeks / within 12 weeks / completed / not required.
- Completion is read from the Training Matrix: any course named "Care Certificate…" except the assessor tutorial (`careCertCourses`). Manual statuses: **completed** elsewhere (date + certificate; also **written to the matrix** at each of the person's homes in the user's scope whose matrix has the course, never replacing a later date, history source `qualification_tracker`), **equivalent** (what + date + certificate), **not required** (note).
- `GET|PUT /api/care-certificate`; server assembly `src/lib/careCertificateTracker.ts`. Excel download.

### Qualification evidence – certificates (2026-11-18)
- Marking someone **Completed** or **Holds an equivalent** needs the date (completed on / achieved on) **and an uploaded certificate**; **Not required** needs a note. Enforced in the UI and `PUT /api/diploma`.
- Certificates live in the **private** Storage bucket `qualification-certificates` (`<schema>/<profileId>/<qualification>/…`, PDF/images, 10 MB). `/api/qualification-certificates`: POST → one-time signed upload URL (browser uploads direct; Vercel caps bodies ~4.5 MB), PATCH → records it on `staff_qualifications` (replaces and deletes the old file), GET → 2-minute signed link. Access via `canManagePerson` (`src/lib/qualificationAccess.ts`): admins all; others only people at their homes (children's homes for Level 3). Client helper `src/lib/certificateUpload.ts`.
- `staff_qualifications` + `achieved_on`, `certificate_path`, `certificate_name`, `extended_to`, `extension_reason` (extensions used by the Care Certificate next). Migration `20261118210000_qualification_evidence.sql`.
- **Care Certificate never expires** on every matrix (`20261118200000_care_certificate_never_expires.sql`: same as the header's "Never expires": never_expires, expiry_months 9999, expiry dates cleared). Matrix history label `qualification_tracker` added for tracker writes.

### Level 3 Diploma moved into the NVQ & Diploma Tracker (2026-11-18)
- The tracker is now the **"🎓 Level 3 Diploma – children's homes"** tab on `/apps/nvq-diploma` (component `src/app/components/Level3DiplomaTracker.tsx`; `?tab=level3`). Its own dashboard tile and the `DIPLOMA_TRACKER` permission were removed; `/reports/diploma` redirects to the tab. Access is unchanged and matches the enquiries tab: admins see every home, managers/schedulers only the homes assigned to or managed by them (`getScopedLocations`). Qualifications on entry will come from another system later (free-text field for now).

### Staff start date + qualifications on entry (2026-11-18)
- `profiles.start_date` and `profiles.qualifications_on_entry` — one start date per person drives every "within X of starting" rule (Level 3 Diploma 2 years at children's homes; Care Certificate 12 weeks, next). Entered in Add/Edit Staff (`AddStaffModal`, `/api/add-staff`), the trackers (saved to the profile) and, later, a spreadsheet upload. Level 3 tracker now reads the profile date (falls back to `staff_qualifications.start_date`).
- `staff_qualifications.qualification` also allows `CARE_CERTIFICATE` (for "already holds an equivalent" / "not required"; completion comes from the Training Matrix).
- Migration `20261118190000_staff_start_date.sql` (copies dates already typed into the Level 3 tracker).

### Level 3 Diploma tracker – part 2: tracker page (2026-11-18)
- `/reports/diploma` (dashboard tile "Level 3 Diploma"; `DIPLOMA_TRACKER` permission: admin, scheduler, manager; managers see their own homes). Headline tiles (qualified %, overdue, due within 6 months, start date needed), filters (home, where they stand, name), one table per children's home with an inline edit panel (start date, status, provider, enrolled/completed dates, equivalent, notes; shows the resulting band before saving), Excel download.
- `GET|PUT /api/diploma` — people per home come from `staff_locations` (same as the compliance report); saving checks the person is at a children's home in the caller's scope. Server assembly in `src/lib/diplomaTracker.ts`.

### Level 3 Diploma tracker – part 1: data and rules (2026-11-18)
- Scope: **Level 3 Diploma in Residential Childcare** at Ofsted **children's homes** (Reg 32: within 2 years of starting). Schools and CQC homes are excluded; Level 5 (registered managers) later — the table already allows it.
- `locations.diploma_required` — "Children's home – Level 3 Diploma required" tick box in Manage Venues (only shown for Ofsted). Pre-ticked once by the migration for Ofsted sites whose name has no "school".
- `staff_qualifications` (one row per person per qualification; `start_date` = start of the 2-year clock; status not_started/enrolled/in_progress/completed/equivalent/not_required; enrolled_on, provider, completed_on, equivalent, notes). Server-only.
- Rules in **`src/lib/diploma.ts`**: due = start + 2 years; bands overdue / start date needed / due within 6 months / not enrolled yet (3 months after start, an internal nudge) / on track / qualified / not required; `diplomaSummary` for homes.
- Migration `20261118170000_level3_diploma_tracker.sql` (public + dev). Next: part 2 tracker page + CSV upload, part 3 compliance report.

### Feedback forms – Phase 4, part 4: admin screen (2026-11-18)
- `/automation-control` is now the **Feedback & Emails** page (admin card renamed; replaces `FeedbackManagerModal`, removed). Tabs: **Questions** (edit/reorder/add/remove, answer types, 1/10 meanings, options, min picks, positive words; live preview using `FeedbackQuestionFields`; "Standard questions" reset), **Emails** (feedback email and booking reminders, each with its own switch, timings and texts; confirm before switching on), **Send now** (sessions of the last 14 days with signed-in counts; test mode on by default, to the logged-in admin; live send needs confirmation).
- `GET|PUT /api/feedback/settings` (admin): saves questions to `feedback_settings.default_form` (cleaned with `normaliseQuestions`), email settings to `feedback_automation_settings` (old texts' literal `\n` shown as line breaks). Email sends also fixed: bookings→profiles embed named (`profiles:profile_id`) — the unnamed one was ambiguous and every send returned 500.

### Feedback forms – Phase 4, part 3: emails (2026-11-18)
- `/api/automations/feedback-emails` (cron every 10 min via `cron.yml`, or admin): **two switches** on `feedback_automation_settings`: `is_enabled` = feedback email only (to people signed in on the register, link `/feedback?event=<id>`), new `reminders_enabled` = booking reminders (staff N days before + list to each home's manager Google Group from `locations.manager_email`; homes without one are skipped; the guessed `{home}managers@` addresses are no longer used). Both OFF.
- Emails are due from their target time for up to 12 h (was a ±5 min window that a late GitHub run would miss). Test-mode sends go to one address, send one sample of each kind and do **not** mark the session as sent (they used to, which would have blocked the real email). Sending for one session (`POST { eventId }`) always needs an admin.
- Removed the unused `/api/schedule-feedback-emails` (wrong time zone). `isTestSend()` added to `src/lib/email.ts`. Migration `20261118150000_feedback_reminders_switch.sql`.

### Feedback forms – Phase 4, part 2: results (2026-11-18)
- `/feedback/results` rebuilt: reads/deletes via **`GET|DELETE /api/feedback/results`** (admin only; was the browser client, and delete silently failed because there was no DELETE policy). Filters: period (by session date) + course. Each current question is summarised automatically (`summariseQuestion` in `src/lib/feedbackForm.ts`: before→after averages, 1–10 average, option/word counts with positive/negative colours, comments). Anonymous responses show as "Anonymous". Response rate = feedback_submissions ÷ bookings signed in (`attended_at`), per course and overall. Excel: Responses + Response rates sheets. Deleting a named response also clears its `feedback_submissions` row so the person can answer again. Older rows are read via `answersFromRow` (original columns).
- `/feedback` without a link: admins/schedulers get recent sessions (last 60 days) with Open form / Copy link; "📝 Open the form" on Feedback Results.

### Feedback forms – Phase 4, part 1: the form (2026-11-18)
- Staff can now open `/feedback` (proxy allowed list); before, they were redirected to the booking calendar. Logged-out visitors are sent to `/login?next=…` and returned to the link after signing in (`src/proxy.ts`, `src/app/login/page.tsx`; only same-site paths).
- One form for every course. Questions come from `feedback_settings` key `default_form` (`config.fields`, what the builder edits) via `normaliseQuestions` in **`src/lib/feedbackForm.ts`** (also reads the older builder types; falls back to `DEFAULT_QUESTIONS`). Types: before_after, scale (1–10 buttons), choice, words, text. `feedback_form_config` is no longer used.
- `GET|POST /api/feedback` (any logged-in role): course/date from the session, never the link; validation shared with the page (`validateAnswers`). Name optional: anonymous responses store no name or id. `feedback_submissions` (event, person; unique; server-only) records who has responded, unlinked from the answers, so nobody answers twice. Answers in `course_feedback.responses`; standard answers are also copied to the old columns.
- Shared question renderer `src/app/components/FeedbackQuestionFields.tsx` (for the admin preview later).
- Migration `20261118120000_feedback_form_v2.sql`: `is_anonymous`, `respondent_id`, old NOT NULLs dropped, `feedback_submissions`, and **security**: `course_feedback` was readable by any logged-in user (`USING true`) → admins only; browser inserts removed.

### Compliance check snapshots (2026-11-18)
- Snapshots are now taken **per home by the compliance team** (admins + schedulers, homes in their scope) with "📸 Take snapshot" on a home's report page, plus an optional note. Every snapshot is kept (several a month is fine), with who took it (`taken_by`, `taken_by_name`) and `note`.
- A home's page shows **Since the last check** (then vs now vs change for compliance, expired, never completed, expiring, allocated, Oliver McGowan), a **Compliance at each check** chart and a **Check history** table (change from the previous check). The overview's "▲/▼ since last check" uses each home's latest snapshot. Excel Summary lists the checks.
- The automatic monthly snapshot (`.github/workflows/monthly-compliance-snapshot.yml`) and the overview's "Save this month's snapshot" button were **removed** at the user's request. `saveSnapshots` → `saveCheckSnapshot` in `src/lib/complianceReport.ts`.
- Migration: `supabase/migrations/20261118090000_compliance_snapshots_per_check.sql` (run after `20261117180000_…`; drops the one-per-month unique rule, adds the columns and an index; public + dev).

### Compliance report – Phase 3 (2026-11-17)
- `/reports/compliance` (dashboard tile "Compliance Report"; `COMPLIANCE_REPORT` permission: admin, scheduler, manager; managers see their own homes). Overview of every home (lowest compliance first, CQC/Ofsted filter, change since last snapshot) → click a home for: headline tiles, Oliver McGowan (learning disability & autism) %, hours delivered/lost for the chosen period, monthly trend, by-course and by-person tables with "Booked" dates. **Download PDF** = print view (forces light theme, adds generated-by/date header); **Download Excel** = 3 tabs via `write-excel-file` (browser build, loaded on demand).
- Compliance % = in date (incl. expiring) ÷ cells that apply; N/A and Not yet due excluded. Cell rules live in **`src/lib/compliance.ts` (`evaluateHomes`)**, shared by the report, snapshots and the manager email (`managerDigest.ts` now builds on it). Report assembly: `src/lib/complianceReport.ts`. Hours per home match people by `profiles.location` (as the Intelligence Hub does).
- Monthly snapshots: `compliance_snapshots` (one row per home per month, re-saving replaces). Saved 06:00 UTC on the 1st by `.github/workflows/monthly-compliance-snapshot.yml` (no emails) or by admins ("Save this month's snapshot"). Routes: `GET /api/reports/compliance`, `GET|POST /api/reports/compliance/snapshot`. Migration: `20261117180000_add_compliance_snapshots.sql`.

### Training matrix history – Phase 2 (2026-11-17)
- A trigger on `staff_training_matrix` (public + dev) writes every change to completion date, expiry, status, course or home into `staff_training_matrix_history` (who, when, old → new, source). Identical rewrites aren't logged; history is append-only (no write policies).
- Source: browser edits = `manual` + signed-in user. Server routes pass `createServiceClient({ source, userId })` (`src/lib/apiAuth.ts`), which sends `x-change-source` / `x-changed-by` headers; the trigger trusts them only for service-key requests. Sources: new_starter, bulk_edit, csv_import, atlas_import, atlas_sync, restored, removed_from_home, course_removed; anything else = `system`. **Any new code that writes to the matrix from the server should pass a change tag.**
- UI: "🕘 History" in the matrix cell edit box (`MatrixCellHistory.tsx`), last 20 entries, each with **From** / **To** values. Admins and schedulers get "↩ Change back" on updated/removed entries, which restores the old status, completion and expiry dates via `POST /api/training-matrix/history/restore` (location-scoped; re-adds a removed record). The change back is itself logged with source `history_restore`. Migrations: `20261117150000_add_training_matrix_history.sql` + fix `20261117160000_fix_training_matrix_history_id_types.sql` (matrix ids are bigint; history stores all ids as text).

### Compliance report groundwork – Phase 1 (2026-11-17)
- `locations.regulator` ('CQC' / 'Ofsted', optional) set in Admin → Manage Venues.
- Training hours are worked out from booked sessions, not stored: session hours = end time − start time (no lunch deduction). Attended = session − minutes late; lost = whole session for absences + minutes late. Shown on the Intelligence Hub. Helper: `src/lib/trainingHours.ts`.
- Migration: `supabase/migrations/20261117120000_add_location_regulator.sql` (public + dev). Next: Phase 2 matrix history, Phase 3 compliance report.

### Monthly manager training email (2026-11-17)
- **Status: the automatic monthly send is PAUSED** until the portal goes fully live (schedule commented out in `.github/workflows/monthly-manager-digest.yml`). Previews still work. To switch on, uncomment the `schedule` lines.
- When switched on: on the 1st of each month at 07:00 UTC, each home gets one email listing, grouped by person: **expired**, **never completed**, **expiring in the next 60 days**, and **allocated but not completed**. A green "Booked <date>" tag shows when the person is already on an upcoming session for that course (matched by course name).
- Recipient is `locations.manager_email` (the home's managers' Google Group, set in Admin → Manage Venues). If it's empty, the email goes to the training inbox with a note to add it. **Each Google Group must allow posts from the training inbox address.**
- Each person linked to the home is checked against each course on the home's matrix, using the same rules as the matrix cell colours in `MatrixLayout.tsx`: N/A and Not yet due are left out; Allocated wins; no completion date = never completed (the matrix's red "Missing"); completed with no expiry date, or expiring today or earlier = expired. "X" and "X (Careskills)" are one course (latest expiry wins), and the expiry rule (one-off or not) comes from the course on the home's matrix, not the copy the record was saved under.
- `manager_digest_log` (unique per home + month) stops repeat sends. Test mode sends are not logged.
- Code: `src/lib/managerDigest.ts` (data + email layout), `src/app/api/automations/manager-digest/route.ts`, `ManagerDigestModal.tsx`, Location Manager field. Migration: `supabase/migrations/20261117090000_add_location_manager_email_and_digest_log.sql` (public + dev).

### Password reset journey (2026-11-16)
- Previously the emailed "Reset Your Password" link was an implicit-flow magic link that the PKCE browser client and `/auth/callback` couldn't handle, so it ended on a 404 and never showed a password form.
- New: formal email template ("Reset your Cascade Portal password" / "Set up your Cascade Portal account"), `/auth/confirm`, `/auth/set-password`, `/auth/forgot-password`, `/api/auth/forgot-password`, and a "Forgotten your password?" link on `/login`. Sender is unchanged (Training Team, training inbox).
- 7 new Playwright tests in `tests/e2e/smoke.spec.ts`.

### Security hardening (2026-11-16)

1. **Database RLS lockdown** – Removed always-true policies that let the public (anon) key read and edit `courses` and `location_courses`, and read `training_courses`, `location_training_courses` and `staff_training_locations`, without logging in. `course_feedback` inserts now need a login; `sheet_sync_configs` is admin-only; `handle_new_user()` is no longer callable directly. Applied to both `public` and `dev`. Migrations: `supabase/migrations/20261116120000_*` and `20261116130000_*`. Rollback: `migrations/rollback-20261116-tighten-open-rls.sql`.
2. **RLS health check** – `migrations/verify-rls-lockdown.sql`. Expected result: only the `current_user_role_tier` / `current_user_location_ids` helper functions.
3. **API auth** – `/api/matrix-headers` now requires a session (it was missed by the 2026-11-03 audit because it lives in the Pages Router). Cron secrets are compared in constant time.
4. **Headers** – Added HSTS, Cross-Origin-Opener-Policy and an enforced Content-Security-Policy (`buildContentSecurityPolicy()` in `next.config.ts`). The app loads no third-party resources; add an origin there if a new feature needs one.
9. **Performance** – React Compiler enabled (`reactCompiler: true`) for automatic memoisation; dependencies updated in range (React 19.3, Tailwind 4.3).
10. **Tests** – `tests/e2e/smoke.spec.ts` now checks security headers, CSP violations on `/login`, `/api/matrix-headers` auth and cron secret rejection (17 tests).
5. **Dependencies** – nodemailer 10.6 (address-parser advisories), Next.js 16.4.6, supabase-js 2.119.
6. **Build** – `npm run build` now uses Turbopack (~2× faster). `npm run build:webpack` is kept as a fallback.
7. **Feedback email links** – Fallback base URL changed from the retired `training-portal.vercel.app` to `cascade-training.vercel.app`. Set `NEXT_PUBLIC_APP_URL` in Vercel as well.
8. **Docs** – Old one-off reports moved to `docs/archive/`.

### Recent changes (2026-11-12)

1. **Sticky collapsible location headers in BookingModal** – Both the Add Staff tab and the Roster tab now group staff by location under collapsible headers that stick to the top of the scroll area (`sticky top-0 z-10`). The Roster tab previously showed a flat sorted list; it now uses the same grouped pattern as the Add Staff tab. Each tab has independent expand/collapse state.
2. **Session timeout warning modal** – `SessionTimeout.tsx` now shows a countdown warning modal 60 seconds before auto-logout. Users can click "Stay Logged In" to reset the inactivity timer or "Log Out Now" to sign out immediately. Previously the logout happened silently.

### Previous fixes (2026-11-12)

1. **Email system refactor** – Full audit and fix of all email-sending routes:
   - `schedule-feedback-emails`: Fixed `profiles(email, name)` → `profiles(email, full_name)` so staff names appear correctly instead of always falling back to "Staff Member". Added `escapeHtml` to template values before HTML insertion.
   - `send-course-notification`: Removed duplicate `escapeHtml` function, now imports from `email.ts`. Times now display in 12-hour format (e.g. "2:30 PM") via `formatTime()`. Added proper `TrainingEventWithCourse` type.
   - `add-staff`: `sendPasswordResetEmail()` now receives `emailOptions` so test mode headers are respected for staff invite emails.
   - `send-booking-cancellation`: Added step-by-step logging matching the confirmation route pattern.
   - `BookingModal`: Event cancellation emails now send in parallel via `Promise.allSettled()` instead of a serial loop.
   - `email.ts`: Exported `escapeHtml()` and `formatTime()` for reuse across routes.
   - `automations/feedback-emails`: Deduplicated local `escapeHtml`, now imports from `email.ts`.

### Previous fixes (2026-11-05)

1. **Atlas Excel import schema bug** – The import route created its own raw Supabase client defaulting to the `public` schema, causing dev/preview deployments to read/write the wrong schema. Switched to the schema-aware `authz.service` client used by every other route. Also removed ~30 verbose `console.log` statements left from development and deleted the unused `AtlasImportModal` component.

### Previous fixes (2026-11-03)

1. **Sign In App webhook** – Fixed ambiguous booking handling. When a staff member has multiple bookings on the same day, the webhook now marks all of them as attended instead of rejecting the sign-in.
2. **Feedback email duplication** – The cron automation now marks the event as sent when at least one email succeeds, preventing re-sending to all staff on the next run.
3. **Staff matrix initialization** – Added automatic retry on failure and surfaced warnings to admins so they know when to manually add training courses.
4. **Profile email desync** – Profile table is now updated before Supabase Auth with rollback on auth failure, keeping the two in sync.
5. **SMTP error leak** – Email send errors now return a generic message instead of raw nodemailer output that could expose server details.

### Auth audit (2026-11-03)

All 51 API routes audited. 47 use `requireRole()`, 2 use webhook/cron auth, 2 are intentionally public (`/api/version`, `/api/auth/sign-out`). Location scoping is applied on all routes that access location-specific data. No unprotected routes found.

## 12. Common Development Tasks

### Run locally
```bash
npm run dev
```

### Type-check without building
```bash
npx tsc --noEmit
```

### Deploy
Push to `main` — Vercel auto-deploys.

### Add a new API endpoint
1. Create `src/app/api/<name>/route.ts`
2. Import `apiAuth` from `src/lib/apiAuth.ts` to validate the session server-side
3. Add it to the API table in §7 above

### Add a new staff role permission
Edit `src/lib/permissions.ts` — all permission gates read from here.

---

---

## 13. Project Root Config Files

| File | Purpose |
|---|---|
| `.agentignore` | Blocks AI agents from scanning `node_modules/`, `.next/`, `dist/`, secrets, logs, and media files |
| `PROJECT_SUMMARY.md` | This file – must be kept current after every feature addition |
| `src/proxy.ts` | Supabase session guard for pages (skips `/api/*`) |
| `next.config.ts` | Next.js config and security headers |
| `postcss.config.mjs` | Tailwind CSS v4 (configured via CSS, no `tailwind.config.ts`) |
| `docs/archive/` | Historical one-off reports, kept for reference |
| `tsconfig.json` | TypeScript compiler options |

---

*Last updated: 2026-12-15*
