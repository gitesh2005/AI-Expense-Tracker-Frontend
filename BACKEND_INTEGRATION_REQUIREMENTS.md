# Frontend and backend integration requirements

## Authentication contract

The reviewed Spring Boot source accepts `POST /api/auth/login` and `POST /api/auth/register` with JSON `email` and `password`. Both respond with a JWT `token` and a `user` object containing `id` and `email`. Registration returns HTTP 201. The reviewed JWT service issues signed tokens containing `sub`, `email`, `iat` and `exp`. The configured lifetime comes from Spring Boot. Its source default is 3600 seconds.

The frontend sends no bearer token on login or registration. Protected calls send `Authorization: Bearer <token>` only to the approved Render origin under `/api/`, or through the same-origin Vite `/api` proxy in development. The frontend rejects redirects and omits cookies on these requests. Production `VITE_API_BASE_URL` may use the approved canonical HTTPS URL with or without a trailing slash. An origin change requires updating the frontend allowlist and the deployment configuration together.

The reviewed controllers expose no refresh, revoke, or logout endpoint. The frontend clears local state on expiry or on a 401 from the active session and prompts for sign-in without replaying the request. The backend must validate signatures and expiry, enforce ownership on each operation, and decide whether to support server-side revocation. If refresh tokens are introduced, implement rotation and reuse detection in the backend and document concurrency, invalidation and retry semantics before adding frontend refresh.

The frontend uses the existing authenticated `GET /api/expenses` response to open the dashboard on sign-in and when restoring a session. It reuses that response for the initial ledger and requests archives only after the check succeeds. This flow uses the existing expense-array response and 401 handling. It requires no new backend route or response field.

## Sensitive response caching

The frontend requests browser cache bypass through Fetch `cache: 'no-store'` and suppresses the request referrer. The backend and its intermediaries must independently prevent caching of authenticated expense lists, archives, insights, account responses, receipt results, and XLSX exports. Verify `Cache-Control: no-store` on authenticated responses and relevant error responses. Confirm these routes bypass shared caches. Frontend request flags do not enforce the backend's response headers or delete existing browser cache contents. [MDN Cache-Control](https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Cache-Control)

The frontend client currently sends no query parameters. If the frontend later uses the backend's existing optional pagination, allowlist and validate only the public page and size values. Credentials and financial details belong in request headers or bodies as appropriate.

## CORS, API errors and uploads

- The frontend's cross-origin bearer requests require the deployed Netlify origin on the backend CORS allowlist, with `Authorization` and `Content-Type` allowed and support for the applicable HTTP methods and preflight. Live preflights verified these headers for login, registration and protected expense retrieval from the production Netlify origin. Successful end-to-end testing with an authorized account and the release candidate is still required before the final production merge.
- A 401 from a protected endpoint ends the active frontend session. A 401 on login remains an ordinary sign-in failure. The frontend maps status codes to local messages and drops raw error payloads and request metadata before errors reach the UI.
- The client never automatically replays a request. After 429 or 503, a valid `Retry-After` delay or HTTP date blocks early manual requests to the same method and path in the signed-in session or unauthenticated page that received it. A 429 with an unavailable or malformed header uses a five-second fallback. Expose `Retry-After` on cross-origin rate-limit and service-unavailable responses if the backend sends it. Live rate-limited responses and header visibility remain unverified. [MDN Retry-After](https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Retry-After) · [MDN header exposure](https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Access-Control-Expose-Headers)
- The reviewed receipt endpoint accepts one multipart image part named `image` for PNG, JPEG and WebP. Spring Boot configures 5 MiB for the file and for the entire request. The browser caps the file at 5 MiB minus 4 KiB to leave room for multipart headers. It checks extension, MIME, raster headers, decode, and dimensions (8192 pixels per side and 24 million pixels total). The dimension caps are frontend limits. Receipt extraction currently creates the expense. An editable pre-save preview requires a backend extraction-only operation.
- The reviewed backend validates size and declared MIME, then forwards the file bytes to the provider. The backend must independently identify the actual format, verify signatures and contents, bound decoded dimensions and resource use, and enforce authorization before accepting an upload. Verify these controls and the authenticated upload contract before release.
- The existing expense, archive, insight and export routes are recorded in [SECURITY_AUDIT.md](SECURITY_AUDIT.md). Browser session cleanup cannot revoke a bearer token or dictate server cache retention. Sensitive responses require appropriate backend cache directives.

## Frontend API handling

| Operation | Frontend deadline | Response handling |
| --- | --- | --- |
| Login and registration | 60 seconds | Check the auth response and JWT shape. The longer deadline allows for a Render cold start. |
| Lists, single deletions and category updates | 15 seconds | Validate list data before display. Mutation response bodies are unused. |
| Expense creation, AI insights, bulk archival and XLSX export | 45 seconds | Confirm writes by HTTP status, validate insight text and require a non-empty XLSX Blob for export. |
| Receipt extraction | 75 seconds | Send one multipart image. The backend may perform consecutive extraction and categorization calls. |

Expense and archive lists accept up to 1000 rows, the backend's default page size. The frontend rejects malformed rows and duplicate record IDs before using a snapshot. It accepts finite amounts and legacy decimal strings, and supports missing dates and the legacy expense `date` alias. Record IDs must be safe opaque path segments. The frontend validates the fields it consumes and discards unused archive fields, including the owner and category breakdown.

The dashboard serializes writes within a session and preserves the last validated data if a refresh fails. A confirmed write followed by a failed refresh is reported as a saved change. An ambiguous network or timeout failure prompts the user to check the ledger before retrying. Cross-tab and server-side idempotency would require a documented backend contract.

## Destructive action scope

The bulk archive operation uses `DELETE /api/expenses`. It stores a totals and category summary labeled with the server's current month and deletes all expenses for the signed-in user, regardless of expense date. The summary does not retain individual rows. Month-limited archiving or restoration of individual expenses requires backend support. The browser requires confirmation before bulk archiving or deleting an expense or archive.

## Financial field validation

Manual expense creation sends a trimmed description of at most 200 characters and a positive JSON number from ₹0.01 through ₹9,999,999,999.99, with at most two fractional digits. The frontend accepts a decimal point and omits group separators, signs and exponents in manual entry. The form leaves `expenseDate` unset so the backend assigns its date. When received, a calendar date must match the ISO date shape. Category updates use the existing seven values from the backend allowlist. The current UI has no user-controlled search, filter, pagination, or currency parameters.

The dashboard sums the currently loaded expense list in integer paise and formats archive totals from the API. Historical signed values remain visible. Older sub-paisa values are rounded to the nearest paisa for display and aggregation. This frontend calculation does not change stored records or the backend export. Spring Boot remains responsible for write validation and authoritative financial calculations.

## AI processing contract

- Manual expense creation sends the entered description and amount to the existing endpoint. Spring Boot uses the description for AI categorization and constrains the resulting category. The browser preserves the entered amount and description. There is no standalone AI drafting route in the reviewed contract.
- `GET /api/expenses/insights` requests advice using aggregate category totals. The response field is `suggestion`. The browser shows validated text, maps the known service fallback to a local error, and discards late results after a ledger change. The backend must keep provider diagnostics and internal instructions out of successful responses and document its provider retention policy.
- `POST /api/expenses/from-screenshot` sends one multipart `image` after confirmation. The backend sends the image to its AI provider, assigns a date and category, and creates the expense in the same request. The frontend validates the saved response and refreshes the ledger. A 2xx with unusable review data prompts the user to check the ledger before sending again.
- An editable preview before saving requires a separately approved non-mutating extraction operation with authorization, rate limits, file validation, and data-handling controls. The user can then confirm or correct the draft before using the existing create endpoint. The category is editable today after saving. Correcting the saved amount or description uses deletion and manual re-entry.

## Future HttpOnly-cookie option

This option requires an approved backend change. The server would issue and invalidate a Secure, HttpOnly cookie with narrow scope and a SameSite policy appropriate to the frontend and API domains. With cross-site Netlify and Render domains, a directly shared browser flow may require `SameSite=None; Secure` and is subject to browser third-party cookie restrictions. A deliberately designed same-site deployment could support stronger SameSite settings.

Use CSRF controls for authenticated state-changing requests, such as trusted Origin checks and a CSRF token. Configure credentialed CORS for explicit frontend origins and have the frontend opt in to sending credentials. Define session revocation or refresh rotation before enabling concurrent browser sessions. [MDN CORS and credentials](https://developer.mozilla.org/en-US/docs/Web/HTTP/Guides/CORS#requests_with_credentials)

## Phase 16 compatibility evidence

Render health returned 200 on retry. All 12 browser-style preflights for the Netlify origin returned 200 and allowed the requested methods and headers. An unrelated origin received 403 without an allow-origin header. GET requests to ledger, archive and export routes without credentials returned 401 with `Cache-Control: no-store`. These checks verified rejection and CORS for the public origin. Authenticated success responses, cache behavior and exposure of `Retry-After` on an actual rate-limited response still require verification. Use an existing authorized account and approved candidate origin. Do not send writes or generate live rate limits without separate permission.
