# Frontend and backend integration requirements

## Authentication contract

The Final Phase 3 candidate accepts JSON email and password at direct and browser login. Direct login still returns the bearer token and user object. Registration responds with empty HTTP 202 for new and existing addresses. The frontend guides users to sign in. Production and staging builds route the three browser session operations through their exact Netlify same-origin proxy. Protected expense routes keep direct bearer authorization to the exact configured backend.

The browser session has up to 15-minute access tokens, 30-minute inactivity and seven-day absolute expiry. The backend honors shorter configured access lifetimes. Active renewal uses a path-scoped, Secure, HttpOnly, SameSite=Strict refresh cookie and exact Origin and request-marker validation. Renewal rotates the cookie and detects reuse. The browser uses a consistent random attempt ID for a retry and coalesces concurrent renewal. The backend checks signed session ownership and revocation on protected calls.

Logout clears local state immediately. Browser logout revokes the bound session through the proxy. Direct mode uses the protected bearer logout operation. The UI reports when network conditions prevent server confirmation. Credentialed cross-origin CORS is unnecessary. See the backend's integration contract for the exact routes and transition behavior.

## Sensitive response caching

The frontend requests browser cache bypass through Fetch `cache: 'no-store'` and suppresses the request referrer. The backend and its intermediaries must independently prevent caching of authenticated expense lists, archives, insights, account responses, receipt results, and XLSX exports. Verify `Cache-Control: no-store` on authenticated responses and relevant error responses. Confirm these routes bypass shared caches. Frontend request flags do not enforce the backend's response headers or delete existing browser cache contents. [MDN Cache-Control](https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Cache-Control)

The frontend client currently sends no query parameters. If the frontend later uses the backend's existing optional pagination, allowlist and validate only the public page and size values. Credentials and financial details belong in request headers or bodies as appropriate.

## CORS, API errors and uploads

- The frontend's cross-origin bearer requests require the deployed Netlify origin on the backend CORS allowlist, with `Authorization` and `Content-Type` allowed and support for the applicable HTTP methods and preflight. Live preflights verified these headers for login, registration and protected expense retrieval from the production Netlify origin. Successful end-to-end testing with an authorized account and the release candidate is still required before the final production merge.
- A 401 from a protected endpoint ends the active frontend session. A 401 on login remains an ordinary sign-in failure. The frontend maps status codes to local messages and drops raw error payloads and request metadata before errors reach the UI.
- The client never automatically replays a request. After 429 or 503, a valid `Retry-After` delay or HTTP date blocks early manual requests to the same method and path in the signed-in session or unauthenticated page that received it. A 429 with an unavailable or malformed header uses a five-second fallback. Expose `Retry-After` on cross-origin rate-limit and service-unavailable responses if the backend sends it. Live rate-limited responses and header visibility remain unverified. [MDN Retry-After](https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Retry-After) · [MDN header exposure](https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Access-Control-Expose-Headers)
- The reviewed receipt endpoint accepts one multipart image part named `image` for PNG, JPEG and WebP. Spring Boot configures 5 MiB for the file and for the entire request. The browser caps the file at 5 MiB minus 4 KiB to leave room for multipart headers. It checks extension, MIME, raster headers, decode, and dimensions (8192 pixels per side and 24 million pixels total). The dimension caps are frontend limits. Receipt extraction currently creates the expense. An editable pre-save preview requires a backend extraction-only operation.
- The reviewed backend validates size and declared MIME, then forwards the file bytes to the provider. The backend must independently identify the actual format, verify signatures and contents, bound decoded dimensions and resource use, and enforce authorization before accepting an upload. Verify these controls and the authenticated upload contract before release.
- The existing expense, archive, insight and export routes are recorded in [SECURITY_AUDIT.md](SECURITY_AUDIT.md). Local cleanup alone cannot confirm server-side revocation or dictate server cache retention. Sensitive responses require appropriate backend cache directives.

## Frontend API handling

| Operation | Frontend deadline | Response handling |
| --- | --- | --- |
| Login and registration | 60 seconds | Check the auth response and JWT shape. The longer deadline allows for a Render cold start. |
| Lists, single deletions and category updates | 15 seconds | Validate list data before display. Mutation response bodies are unused. |
| Expense creation, AI insights, bulk archival and XLSX export | 45 seconds | Confirm writes by HTTP status, validate insight text and require a non-empty XLSX Blob for export. |
| Receipt extraction | 75 seconds | Send one multipart image. The backend may perform consecutive extraction and categorization calls. |

Expense and archive lists accept up to 1000 rows, the backend's default page size. The frontend rejects malformed rows and duplicate record IDs before using a snapshot. It accepts finite amounts and legacy decimal strings, and supports missing dates and the legacy expense `date` alias. Record IDs must be safe opaque path segments. The frontend validates the fields it consumes and discards unused archive fields, including the owner and category breakdown.

The dashboard serializes writes within a session and preserves the last validated data if a refresh fails. A confirmed write followed by a failed refresh is reported as a saved change. For manual creation, an ambiguous network or timeout failure preserves the current draft and lets the user explicitly retry with the same Idempotency-Key. The backend must allow the header in CORS and deduplicate by account and key. A dashboard remount, new draft, or deletion of the original record falls outside this retry guarantee. Other ambiguous writes still prompt the user to check the ledger before retrying.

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

## Hosted session verification

The isolated staging pair verified first-party sign-in through the Netlify rewrite, exact browser CORS, Secure and HttpOnly cookie forwarding, no-store, rotation, revocation and expiration. Verify the production deployment configuration during the coordinated release. Roll back matching frontend and backend versions as a pair. Plan for users to sign in again after a rollback.

## Phase 16 compatibility evidence

Render health returned 200 on retry. All 12 browser-style preflights for the Netlify origin returned 200 and allowed the requested methods and headers. An unrelated origin received 403 without an allow-origin header. GET requests to ledger, archive and export routes without credentials returned 401 with `Cache-Control: no-store`. These checks verified rejection and CORS for the public origin. Authenticated success responses, cache behavior and exposure of `Retry-After` on an actual rate-limited response still require verification. Use an existing authorized account and approved candidate origin. Do not send writes or generate live rate limits without separate permission.
