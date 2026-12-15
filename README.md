# civic-resolve-api
RESTful API for managing citizen complaints and civic issues with complaint tracking, Cloudinary-backed image uploads, SLA/escalation handling, role-based access control (RBAC), multi-department support, user-scoped notifications, scoped analytics, and secure authentication.

## Run the API

Create a `.env` file in the project root and set `MONGO_URI`, JWT secrets and optionally `PORT`. Copy the Cloudinary variables from `.env.example` to enable photo and resolution-proof uploads:

```env
# Local MongoDB
MONGO_URI=mongodb://127.0.0.1:27017/civic-resolve
PORT=5000
```

Complaint photo uploads return `503` until `CLOUDINARY_CLOUD_NAME`, `CLOUDINARY_API_KEY`, and `CLOUDINARY_API_SECRET` are configured. Never commit real Cloudinary credentials.

For MongoDB Atlas, use the connection string from your Atlas cluster instead:

```env
MONGO_URI=mongodb+srv://<database-user>:<url-encoded-password>@<cluster-host>/civic-resolve?retryWrites=true&w=majority
PORT=5000
```

Keep `.env` out of source control. For Atlas, create a database user with only the required database permissions and allow the API host in the Atlas network access list.

Start the backend from this directory:

```sh
npm install
npm start
```

The server connects to MongoDB before listening. Check `http://localhost:5000/health` for the API and database connection status.

## Authentication

Copy `.env.example` values into `.env`, generate different random access/refresh secrets, and set `CLIENT_ORIGIN` to the React app origin. In production, use HTTPS and `COOKIE_SECURE=true`.

| Method | Endpoint | Purpose |
|---|---|---|
| POST | `/api/auth/signup` | Register a citizen; public role assignment is rejected |
| POST | `/api/auth/login` | Sign in any active account; sets HttpOnly access and refresh cookies |
| POST | `/api/auth/refresh` | Rotate the refresh token and issue a new access token |
| POST | `/api/auth/logout` | Revoke the current token family and clear cookies |
| GET | `/api/auth/me` | Return the authenticated user's safe profile |

Send cookies with browser requests using `credentials: "include"` (or `withCredentials: true` in Axios). Postman stores the returned cookies in its cookie jar; do not copy tokens into localStorage.

Unsafe browser requests must send an `Origin` matching `CLIENT_ORIGIN`; cross-site requests are rejected. For Postman, set `Origin: http://localhost:5173` (or the configured client origin) on POST, PUT, PATCH, and DELETE requests. Login is limited to 10 attempts per IP per 15 minutes.

### Postman authentication test cases

Set `baseUrl` to `http://localhost:5000` and send JSON bodies with `Content-Type: application/json`. Keep Postman's cookie jar enabled; do not add bearer tokens. For unsafe requests, add the configured `Origin` header. Sign-up and login use a unique email per test run.

| # | Request | Setup | Expected result |
|---|---|---|---|
| 1 | `POST {{baseUrl}}/api/auth/signup` with `name`, unique `email`, `phone`, and a password of 12+ characters | Omit `role` | `201`; safe citizen profile returned; no password or token in JSON |
| 2 | Repeat case 1 with the same email | Use the account from case 1 | `409` duplicate email |
| 3 | `POST {{baseUrl}}/api/auth/login` with the valid email and password | Use an active account | `200`; `accessToken` and `refreshToken` are set as HttpOnly cookies |
| 4 | Repeat case 3 with an incorrect password | Use the account from case 1 | `401`; generic invalid-credentials message |
| 5 | Set the test account's `isActive` to `false` in MongoDB, then run case 3 | Restore `isActive` after the test | `401`; no tokens issued |
| 6 | `POST {{baseUrl}}/api/auth/refresh` | First log in; cookie jar sends the refresh cookie | `200`; new cookies set and profile returned |
| 7 | `POST {{baseUrl}}/api/auth/logout` | First log in; cookie jar sends auth cookies | `204`; auth cookies cleared and session revoked |
| 8 | `POST {{baseUrl}}/api/auth/refresh` with an expired refresh cookie | Set `JWT_REFRESH_TTL_SECONDS=1`, log in, save the refresh cookie, wait at least two seconds, then manually resend the saved cookie | `401`; no new cookies issued |
| 9 | Reuse the pre-rotation refresh cookie after a successful case 6 | Save the old refresh cookie before refreshing, then manually send that value as the refresh cookie again | `401` reuse detected; refresh-token family revoked |
| 10 | `GET {{baseUrl}}/api/auth/me` without cookies | Clear the Postman cookie jar | `401` |
| 11 | `GET {{baseUrl}}/api/admin/sla-rules` while logged in as a citizen | Use the citizen account from case 1 | `403`; authorization remains server-side |

Case 5 requires a test account that can be changed directly in the development database.

## Staff management

All `/api/staff` routes require an active authenticated session. Only `WARD_ADMIN` and `SUPER_ADMIN` may use them. Staff responses contain profile fields only; password hashes are never selected or serialized.

| Method | Endpoint | Permission and behavior |
|---|---|---|
| POST | `/api/staff` | Super admin creates `FIELD_OFFICER` or `WARD_ADMIN`; ward admin creates `FIELD_OFFICER` only in their own ward and department. Returns a cryptographically generated `temporaryPassword` once. |
| GET | `/api/staff?page=1&limit=20&search=...&role=...` | Super admin searches all staff; ward admin searches staff in their authorized ward and department. `limit` is capped at 100. |
| GET | `/api/staff/:id` | Returns only staff within the caller's scope; inaccessible and missing IDs return `404`. |
| PATCH | `/api/staff/:id` | Updates name, email, and phone. Super admin may also change ward, department, or the role between field officer and ward admin. |
| PATCH | `/api/staff/:id/status` | Body: `{ "isActive": false }` or `{ "isActive": true }`. Deactivation revokes all active refresh sessions. |

Super-admin creation requires `name`, `email`, `phone`, `role`, `wardId`, and `departmentId`. Ward admins may omit `role`, `wardId`, and `departmentId` to use their own Field Officer role and assignments; any supplied assignment must match their scope. The server generates and hashes the initial password. Deliver the returned temporary password only through a secure channel.

### Postman staff-management test cases

Use separate cookie jars for the super admin, ward admin, citizen, and staff accounts. Set the configured `Origin` header on state-changing requests.

| # | Request | Expected result |
|---|---|---|
| 1 | Super admin: `POST /api/staff` with `role: "WARD_ADMIN"` and valid ward/department IDs | `201`; temporary password returned once; profile has `createdById` |
| 2 | Super admin: `POST /api/staff` with `role: "FIELD_OFFICER"` | `201`; account has valid department and ward |
| 3 | Ward admin: `POST /api/staff` with officer details and no role/assignment overrides | `201`; server assigns the admin's ward and department |
| 4 | Ward admin: `POST /api/staff` with `role: "WARD_ADMIN"` | `403` |
| 5 | Citizen: `POST /api/staff` | `403` |
| 6 | Ward admin: `GET /api/staff/:id` for another ward's staff member | `404` |
| 7 | Authorized admin: `PATCH /api/staff/:id` with `{ "name": "Updated Name" }` | `200`; only permitted profile fields change |
| 8 | Authorized admin: `PATCH /api/staff/:id/status` with `{ "isActive": false }` | `200`; existing refresh sessions are revoked |
| 9 | Deactivated staff: `POST /api/auth/login` with valid credentials | `401`; no tokens issued |

## Role-based authorization

All routes below require the existing HttpOnly access cookie unless stated otherwise. Requests that return a resource outside the caller's ownership or scope return `404` to avoid confirming that the resource exists; role-level denials return `403`.

| Route | Allowed roles | Resource scope |
|---|---|---|
| `GET /api/complaints` | All four roles | Citizen: own reports; field officer: assigned reports; ward admin: own ward; super admin: city-wide |
| `POST /api/complaints` | `CITIZEN` | Reporter ID and initial status are assigned by the server |
| `GET /api/complaints/:id` and `GET /api/complaints/:id/history` | All four roles | Enforced by reporter, assigned-officer, or ward ID |
| `PATCH /api/complaints/:id/assign` | `WARD_ADMIN`, `SUPER_ADMIN` | Target officer must be active and assigned to the complaint's ward and department |
| `PATCH /api/complaints/:id/status` | `FIELD_OFFICER`, `WARD_ADMIN`, `SUPER_ADMIN` | Same complaint scope; field officers may set `in_progress` or `resolved` |
| `POST /api/complaints/:id/proof` | Assigned `FIELD_OFFICER` | Multipart image upload (`proof`) and optional `note`; uploaded to Cloudinary |
| `POST /api/complaints/:id/rating` | `CITIZEN` | Own resolved complaint; one rating per complaint |
| `GET /api/complaints/track/:trackingId` | Public, rate-limited | Returns tracking ID, status and safe status history only |
| `GET /api/departments` and `GET /api/departments/:id` | All four roles | Active departments for non-super-admins |
| `POST /api/departments`, `PATCH /api/departments/:id` | `SUPER_ADMIN` | Includes department escalation-chain configuration |
| `/api/notifications` | All four roles | Notification list, unread count, read updates, and deletion are scoped to the authenticated user |
| `/api/analytics/*` | All four roles | Dashboard aggregates use citizen ownership, officer assignment, ward scope, or city-wide scope based on the authenticated role |
| `/api/admin/users` and `/api/admin/users/:id` | `WARD_ADMIN`, `SUPER_ADMIN` | Ward admins manage field officers only in their ward; super admins manage administrative accounts |
| `/api/admin/sla-rules` and `/api/admin/sla-rules/:id` | `SUPER_ADMIN` | Configure SLA and escalation timing |

## Analytics and dashboards

Every analytics endpoint requires an authenticated user and applies the same server-side complaint scope as the complaint list: citizens see only `reportedBy` records, field officers only `assignedOfficer` records, ward admins only their assigned `wardId`, and super admins receive city-wide results. Optional `from` and `to` query parameters (also accepted as `startDate` and `endDate`) use an ISO date (`YYYY-MM-DD`) or ISO date-time with a timezone. Date-only bounds include the full UTC day. Invalid, reversed, conflicting, or unsupported query parameters return `400`.

| Method | Endpoint | Response |
|---|---|---|
| GET | `/api/analytics/overview?from=2026-01-01&to=2026-03-31` | Counts total, pending, resolved/closed, rejected, and in-progress complaints. |
| GET | `/api/analytics/monthly-trends?from=2026-01-01&to=2026-03-31` | Month buckets with `complaintCount` grouped by creation month and `resolvedComplaintCount` grouped by resolution month (UTC). Resolution uses `resolvedAt`, falling back to complaint status history. |
| GET | `/api/analytics/department-wise?from=2026-01-01` | Department totals and status counts, without user details. |
| GET | `/api/analytics/ward-wise?to=2026-03-31` | Ward totals and status counts, without user details. |
| GET | `/api/analytics/sla-performance` | SLA-eligible totals, on-time and late resolutions, currently overdue complaints, and compliance percentage. |
| GET | `/api/analytics/summary` | Existing summary endpoint retained for compatibility. |

New endpoint responses share `{ "success": true, "scope": "SUPER_ADMIN", "dateRange": { "from": null, "to": null }, "data": ... }`. A sample overview `data` value:

```json
{
  "totalComplaints": 120,
  "pendingComplaints": 18,
  "resolvedComplaints": 72,
  "rejectedComplaints": 5,
  "inProgressComplaints": 25
}
```

SLA compliance is `onTimeResolvedComplaints / (onTimeResolvedComplaints + lateResolvedComplaints) * 100`; currently overdue excludes resolved, closed, and rejected complaints. Date filters on overview, department, ward, and SLA performance use complaint creation time. Monthly trends apply the date range to creation dates for new complaints and resolution dates for completed complaints. These are MongoDB aggregation queries and do not return individual complaint or user records.

### Postman analytics test cases

Use the authenticated cookie jar for each role. Set date filters as query parameters; state-changing `Origin` headers are not needed for these GET requests.

| # | Session and request | Expected result |
|---|---|---|
| 1 | No cookies: `GET /api/analytics/overview` | `401` |
| 2 | Citizen: `GET /api/analytics/overview` | Counts include only the citizen's complaints |
| 3 | Field Officer: `GET /api/analytics/monthly-trends` | Trends include only complaints assigned to that officer |
| 4 | Ward Admin: `GET /api/analytics/ward-wise` | Results are limited to the admin's authorized ward |
| 5 | Super Admin: `GET /api/analytics/department-wise` | City-wide department status totals are returned |
| 6 | Each role: `GET /api/analytics/sla-performance?from=2026-01-01&to=2026-03-31` | Scope is preserved; SLA counts and percentage are returned |
| 7 | `GET /api/analytics/overview?from=bad-date` | `400`; invalid date is rejected |
| 8 | `GET /api/analytics/overview?from=2026-03-01&to=2026-02-01` | `400`; reversed range is rejected |
| 9 | `GET /api/analytics/overview?unknown=value` | `400`; unsupported filter is rejected |
| 10 | Ward Admin without a valid trusted `wardId` calls a dashboard endpoint | `403`; no unscoped ward data is returned |

### Postman RBAC cases

Set `baseUrl` to `http://localhost:5000`. Create fixture accounts and complaints in a development database for each role; set `CLIENT_ORIGIN` as the `Origin` header on unsafe requests, and keep the Postman cookie jar enabled. Store `ownComplaintId`, `otherCitizenComplaintId`, `assignedComplaintId`, `otherOfficerComplaintId`, `wardComplaintId`, and `otherWardComplaintId` as environment variables.

| # | Session and request | Expected result |
|---|---|---|
| 1 | Clear cookies, then `GET {{baseUrl}}/api/complaints` | `401` |
| 2 | Citizen session: `GET {{baseUrl}}/api/complaints/{{ownComplaintId}}` | `200`; own complaint returned |
| 3 | Same citizen: `GET {{baseUrl}}/api/complaints/{{otherCitizenComplaintId}}` | `404`; no other citizen's data |
| 4 | Same citizen: `GET {{baseUrl}}/api/admin/sla-rules` | `403` |
| 5 | Field-officer session: `GET {{baseUrl}}/api/complaints/{{assignedComplaintId}}` | `200`; assigned complaint returned |
| 6 | Same officer: `GET {{baseUrl}}/api/complaints/{{otherOfficerComplaintId}}` | `404` |
| 7 | Ward-admin session: `GET {{baseUrl}}/api/complaints/{{wardComplaintId}}` | `200`; complaint in authorized ward returned |
| 8 | Same ward admin: `GET {{baseUrl}}/api/complaints/{{otherWardComplaintId}}` | `404` |
| 9 | Super-admin session: `GET {{baseUrl}}/api/admin/sla-rules` | `200`; city-wide administrative resource returned |

## Complaint management

Complaint routes use the existing authentication cookies and controller-level ownership checks. Citizen submissions are assigned a tracking ID, `pending` status, `medium` priority, a matching active department, and any configured SLA deadline. The current schema uses lowercase statuses; the API does not introduce a separate `SUBMITTED` status.

| Method | Endpoint | Request and behavior |
|---|---|---|
| POST | `/api/complaints` | Citizen only. JSON fields: `title`, `description`, `category`, `wardId`, and `location: { address, latitude, longitude }`. Alternatively use multipart fields and up to five `images` files. Category must match an active department serving the ward. |
| GET | `/api/complaints?page=1&limit=20&search=CIV-...&status=pending&priority=medium&category=roads&dateFrom=...&dateTo=...&sort=desc` | Role-scoped, paginated list; `sort` is `asc` or `desc`, page size is capped at 100. |
| GET | `/api/complaints/:id` | Returns a complaint only within the authenticated user's ownership/assignment/ward scope. |
| GET | `/api/complaints/:id/history` | Returns complaint history only after the same resource-scope check. |
| PATCH | `/api/complaints/:id/assign` | Ward admin or super admin. JSON: `{ "assignedOfficerId": "..." }`. Officer must be active and match the complaint ward and department. |
| PATCH | `/api/complaints/:id/status` | Field officer, ward admin, or super admin. JSON: `{ "status": "in_progress", "remarks": "..." }`. A resolution requires remarks. |
| POST | `/api/complaints/:id/proof` | Assigned field officer only. Multipart `proof` image plus optional `note`; JPEG, PNG, or WebP, up to 5 MB. |
| POST | `/api/complaints/:id/rating` | Complaint owner, only when status is `resolved`. JSON: `{ "score": 1, "feedback": "..." }`; score is 1–5 and cannot be submitted twice. |
| GET | `/api/complaints/track/:trackingId` | Public, limited to 30 requests per IP per 15 minutes. Returns no reporter, contact, description, or location details. |

Supported status transitions are `pending → assigned|rejected`, `assigned → pending|in_progress|rejected`, `in_progress → assigned|resolved|rejected`, `resolved → closed`, and `rejected → pending`. Field officers may only transition `assigned → in_progress` and `in_progress → resolved`; assignment to an officer is a separate administrative action. Notifications are persisted after the complaint update, and notification or escalation errors are logged without undoing a successful update. The existing SLA rules determine deadlines; the escalation worker runs on server startup and every five minutes, sending reminders before deadlines and escalating overdue complaints through the configured department chain.

Photo uploads are checked for allowed MIME type, file signature, and size before being sent to Cloudinary. Complaint records store Cloudinary URLs; resolution proof also stores its Cloudinary public ID, format, byte count, uploader, and upload time. Existing complaint records without tracking IDs remain valid because the new tracking index is sparse. MongoDB must create the unique sparse `trackingId` index before relying on duplicate prevention; the application creates it automatically when Mongoose auto-indexing is enabled. For production deployments with auto-indexing disabled, apply `db.complaints.createIndex({ trackingId: 1 }, { unique: true, sparse: true })` before deploying. No backfill is required for legacy records.

### Postman complaint-management cases

Keep the Postman cookie jar enabled for authenticated requests. Send the configured `Origin` header on POST/PATCH requests. Set `citizenComplaintId`, `otherCitizenComplaintId`, `assignedComplaintId`, `otherOfficerComplaintId`, `wardId`, `otherWardId`, `fieldOfficerId`, and `trackingId` from test fixtures.

| # | Request | Expected result |
|---|---|---|
| 1 | Citizen: `POST /api/complaints` with valid fields and optionally a multipart `images` file | `201`; response includes a generated `CIV-...` tracking ID and `pending` status |
| 2 | Attempt to submit a complaint with an existing tracking ID in the request body | `400`; tracking IDs are server-generated and cannot be supplied; database uniqueness is enforced by the index above |
| 3 | Citizen: `GET /api/complaints` | `200`; only their complaints are returned |
| 4 | Citizen: `GET /api/complaints/{{otherCitizenComplaintId}}` | `404`; another citizen's complaint is hidden |
| 5 | Ward admin: `PATCH /api/complaints/{{citizenComplaintId}}/assign` with `{ "assignedOfficerId": "{{fieldOfficerId}}" }` for a matching ward and department | `200`; assignment history and notifications are created |
| 6 | Ward admin: assign an officer from another ward or department | `403`; cross-scope assignment is rejected |
| 7 | Field officer: `GET /api/complaints/{{assignedComplaintId}}` | `200`; assigned complaint is returned |
| 8 | Field officer: `GET /api/complaints/{{otherOfficerComplaintId}}` | `404` |
| 9 | Assigned field officer: `PATCH /api/complaints/{{assignedComplaintId}}/status` with `{ "status": "in_progress" }` | `200`; status history and citizen notification are recorded |
| 10 | Field officer tries `PATCH .../status` from `assigned` directly to `resolved`, or resolves without remarks | `409` for invalid transition or `400` for missing resolution remarks |
| 11 | Assigned field officer: `POST /api/complaints/{{assignedComplaintId}}/proof` as multipart with `proof` file and optional `note` | `201`; requires Cloudinary configuration; the citizen is notified |
| 12 | Citizen rates their resolved complaint with `POST /api/complaints/{{citizenComplaintId}}/rating`, body `{ "score": 5 }` | `201`; one rating is stored |
| 13 | Citizen tries to rate a complaint that is not `resolved`, or submits another rating | `409` |
| 14 | `GET /api/complaints/track/{{trackingId}}` without cookies | `200`; only safe tracking status is returned; repeated requests over the limit receive `429` |

## SLA management and escalation

SLA timestamps are stored as UTC instants in MongoDB and returned as ISO-8601 dates. New complaints use the active rule matching their category and priority; without a matching active rule, `slaDeadline` is `null` and the complaint is not processed by the SLA worker. Updating resolution/reminder settings recalculates deadlines for unresolved complaints from their original `createdAt`. Deactivated rules continue to govern complaints already using them, but are not applied to new complaints. Existing resolved complaints without `resolvedAt` are measured from their recorded `statusHistory` resolution event.

| Method | Endpoint | Access and behavior |
|---|---|---|
| POST | `/api/sla/rules` | `SUPER_ADMIN` only. Body: `{ "category": "roads", "priority": "high", "resolutionHours": 24, "escalationIntervalHours": 6, "reminderBeforeHours": 4 }`. Hours must be integers; resolution/escalation are 1–8760 and reminder is 0–resolution hours. Category/priority pairs are unique. |
| GET | `/api/sla/rules` | Super admins see all rules. Ward admins see active rules for categories handled by their assigned department. |
| GET | `/api/sla/rules/:id` | Same visibility and ward/category scope as the list endpoint; inaccessible rules return `404`. |
| PATCH | `/api/sla/rules/:id` | `SUPER_ADMIN` only. Updates supported rule fields; timing changes recalculate unresolved complaint deadlines. Category/priority cannot change while complaints use the current pair. |
| DELETE | `/api/sla/rules/:id` | `SUPER_ADMIN` only. Soft-deactivates the rule so existing complaints and audit history remain intact. |
| GET | `/api/sla/analytics` | Super admins receive city-wide metrics; ward admins receive metrics limited to their assigned ward. Includes totals, resolved within/after SLA, currently overdue complaints, compliance percentage, and escalation counts by department and ward. |

`GET /api/complaints` and `GET /api/complaints/:id` continue to expose the deadline only for complaints within the caller's existing ownership/assignment/ward scope. SLA reminder history is stored in `slaReminders`; escalation events are stored in `escalationHistory` and complaint status history. The worker reminds active assigned officers and ward administrators before deadlines. It escalates overdue unresolved complaints through the department's configured escalation chain, falling back to active administrators when a configured officer is missing or inactive. Escalations are atomically recorded before notifications, so concurrent job runs do not repeat the same level. Resolved, closed, and rejected complaints are never automatically resolved or escalated.

The existing `node-cron` dependency is used through `src/config/cron.js`. The SLA queue runs once at startup and every five minutes in UTC; overlapping runs are skipped. SIGINT/SIGTERM stops scheduled jobs, waits for an active run, closes the HTTP server, and disconnects MongoDB. Existing `/api/admin/sla-rules` endpoints remain available for compatibility.

The new reminder, resolution, and escalation history fields are additive; existing complaint documents remain readable without a backfill. When Mongoose auto-indexing is disabled, deploy the SLA queue/analytics indexes with `db.complaints.createIndex({ status: 1, slaDeadline: 1 })` and `db.complaints.createIndex({ wardId: 1, assignedDepartment: 1, status: 1 })`.

### Postman SLA test cases

Use the existing authenticated cookie jar and send the configured `Origin` header on POST/PATCH/DELETE requests. Prepare a department escalation chain, active ward administrator, assigned field officer, and a development complaint fixture for the overdue/reminder cases. Set `slaRuleId` and `slaComplaintId` as environment variables.

| # | Request/setup | Expected result |
|---|---|---|
| 1 | Super admin: `POST /api/sla/rules` with a valid category, priority, and hour thresholds | `201`; rule created |
| 2 | Super admin: `PATCH /api/sla/rules/{{slaRuleId}}` with `{ "resolutionHours": 36, "reminderBeforeHours": 6 }` | `200`; unresolved matching complaints receive recalculated UTC deadlines |
| 3 | Citizen submits a complaint matching an active rule | `201`; complaint has an SLA deadline; if no matching rule exists it has `null` |
| 4 | Compare the stored `createdAt` and `slaDeadline` for a rule with a known `resolutionHours` | Deadline equals creation time plus configured hours in UTC |
| 5 | Seed an unresolved complaint with an elapsed `slaDeadline`, then wait for the worker run | `slaStatus` becomes `breached`; escalation history and notifications are recorded |
| 6 | Seed an unresolved complaint within `reminderBeforeHours` of its deadline and wait for the worker | One reminder timestamp/history entry and notifications to active assigned officer/ward admins |
| 7 | Let a complaint pass the configured escalation interval with an active department chain | The next configured level is recorded and administrators are notified |
| 8 | Let the worker process the same fixture repeatedly | No duplicate reminder for the same deadline or duplicate escalation at the same level |
| 9 | Resolve a complaint before the worker run, then let its deadline pass | It is not escalated; analytics classify it by `resolvedAt` versus its deadline |
| 10 | Citizen attempts `POST /api/sla/rules`; Ward Admin requests rules outside their department; Field Officer requests SLA analytics | `403`; Ward Admin can only see relevant active rules and ward-scoped analytics |

For analytics, call `GET /api/sla/analytics` as a Super Admin and Ward Admin and compare the totals against seeded complaints. A Ward Admin response must contain only their ward's metrics. `DELETE /api/sla/rules/:id` returns `200` with `deactivated: true`; the rule is never physically removed.

## Notifications

Notification routes require an active authenticated session. The API derives the recipient from the authenticated account; clients cannot choose a recipient. Responses expose notification text, type, complaint ID, read state, and timestamps, but not the recipient's account details or authentication data. Older notifications without a stored title use a type-based title when returned.

| Method | Endpoint | Behavior |
|---|---|---|
| GET | `/api/notifications?page=1&limit=20&unread=true&sort=desc` | Lists only the caller's notifications. `page` starts at 1, `limit` is capped at 100, `unread` or `isRead` accepts `true`/`false`, and `sort` accepts `asc` or `desc` (default `desc`). |
| GET | `/api/notifications/unread-count` | Returns `{ "success": true, "unreadCount": 3 }` for the caller's unread notifications. |
| PATCH | `/api/notifications/:id/read` | Marks the caller's notification read; inaccessible and nonexistent IDs return `404`. |
| PATCH | `/api/notifications/read-all` | Marks all of the caller's unread notifications read and returns `modifiedCount`. |
| DELETE | `/api/notifications/:id` | Deletes only the caller's notification and returns `204`; inaccessible and nonexistent IDs return `404`. |

Notifications are created through the shared notification service for complaint submission, assignment, status changes, resolution, SLA warnings/escalations, and staff account creation. Event keys make retries idempotent; notification write failures are logged and do not roll back a completed complaint or staff update. Staff-created notifications do not include temporary credentials. The project does not include Socket.IO; clients can poll the authenticated list and unread-count endpoints without adding a real-time dependency.

Notification titles and event keys are additive schema fields; legacy documents remain readable and need no data backfill. When Mongoose auto-indexing is disabled, deploy the new notification indexes before enabling idempotent event writes:

```js
db.notifications.createIndex({ user: 1, createdAt: -1 })
db.notifications.createIndex(
  { eventKey: 1 },
  { unique: true, partialFilterExpression: { eventKey: { $type: "string" } } }
)
```

### Postman notification test cases

Keep the Postman cookie jar enabled for authenticated requests. Use separate cookie jars for two users to test notification ownership. Send the configured `Origin` header on PATCH and DELETE requests.

| # | Request/setup | Expected result |
|---|---|---|
| 1 | `GET /api/notifications?page=1&limit=20&sort=desc` | `200`; only the signed-in user's notifications are returned, newest first |
| 2 | `GET /api/notifications/unread-count` | `200`; returns the caller's unread count |
| 3 | `PATCH /api/notifications/{{ownNotificationId}}/read` | `200`; `read` and `isRead` are `true`, with `readAt` set |
| 4 | `PATCH /api/notifications/read-all` | `200`; only the caller's unread notifications are updated |
| 5 | `DELETE /api/notifications/{{ownNotificationId}}` | `204`; the caller's notification is removed |
| 6 | As user A, read or delete user B's notification ID | `404`; no notification belonging to user B is disclosed or changed |
| 7 | Submit a complaint as a Citizen, then list notifications as that Citizen | `200`; a complaint-submitted notification is present |
| 8 | Assign the complaint to a Field Officer, then list notifications as the officer and Citizen | Both receive one assignment notification |
| 9 | Update the complaint status or resolve it, then list notifications as the Citizen | A status-updated or complaint-resolved notification is present |
| 10 | Trigger the SLA reminder/escalation worker for a fixture complaint | Appropriate administrators receive one warning/escalation notification per event; repeated worker runs do not duplicate it |

Staff creation also notifies the newly created staff account without including its temporary password. Clear cookies and retry the list, unread-count, read, read-all, and delete endpoints to confirm unauthenticated requests return `401`.
