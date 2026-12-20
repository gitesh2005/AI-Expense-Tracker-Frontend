# Frontend security

## Authentication and browser storage

Spring Boot issues the bearer access token and verifies its signature, expiry and permissions. The frontend checks token shape and expiration before restoring a session or sending an authenticated request. Decoded claims are used for expiry and account display only. Hosted browser login sends credentials in the JSON request body through the first-party auth proxy. Registration and direct-mode login use the approved API.

The frontend keeps one active session in memory. It stores the access token and an opaque session-group ID in `sessionStorage` to preserve reloads in the same tab. It removes the old persistent `localStorage` entry without restoring its contents. This requires a fresh sign-in for users with only a legacy session. When tab storage is unavailable, sign-in works in memory until reload.

| Approach | Trade-off |
| --- | --- |
| `localStorage` | Persists across browser restarts and shares values among same-origin tabs. Scripts in the origin can read it. The app no longer uses it for authentication. |
| `sessionStorage` | Preserves reloads and typically isolates independently opened tabs. Same-origin scripts can read it, and a child tab with an opener can initially receive a copy. Browser session restoration can also retain the tab and its storage. [MDN sessionStorage](https://developer.mozilla.org/en-US/docs/Web/API/Window/sessionStorage) |
| Memory | Minimizes storage lifetime and signs the user out on a full reload. Code executing within the origin can still use an active session. |
| HttpOnly cookie | Prevents scripts from reading the cookie value. It requires a backend session contract and CSRF protection. Code executing within the origin can still perform actions through the browser session. [OWASP storage guidance](https://cheatsheetseries.owasp.org/cheatsheets/HTML5_Security_Cheat_Sheet.html#local-storage) |

The frontend removes its tab token when the session expires, the API rejects the current bearer token, or the user signs out. Ending a session cancels its pending requests and unmounts its dashboard, including expense lists, archives, AI suggestions, draft inputs and microphone state. A new document with an opener discards credentials copied from that opener and clears its opener reference. Copies of a tab session share a random group ID. A sign-out marker keyed by that ID lets copies discard the session when shared storage is available. The marker contains an expiration timestamp, and the app removes expired markers at startup. Independent sign-ins use different groups. Hosted sessions renew with a server-issued Secure, HttpOnly, path-scoped SameSite cookie. Sign-out asks the server to revoke the bound session and reports when confirmation is unavailable. The access token remains tab-scoped. See the integration requirements for the hosted verification gates.

## Protected view and browser history

The React app switches between sign-in, session verification and the dashboard within the same page. It mounts the dashboard only after the existing protected expense-list request succeeds for the current session. Archives load after that check. Failed verification keeps the dashboard closed and lets the user retry or sign out.

On `pagehide`, the app aborts in-flight requests and removes private UI. On restoration it checks tab storage, sign-out markers and expiry before revalidating with the backend. Chromium tests exercise real Back navigation and simulated back/forward-cache events. On an authenticated restore, unsaved drafts are cleared and account data reloads. Browser snapshots, managed response caches and server-side authorization remain outside the frontend's control. [MDN pagehide](https://developer.mozilla.org/en-US/docs/Web/API/Window/pagehide_event) · [MDN pageshow](https://developer.mozilla.org/en-US/docs/Web/API/Window/pageshow_event)

## Financial data and downloads

The dashboard keeps financial records, receipt files, draft descriptions, and insights in memory for the active view. The app has no analytics SDK, service worker, IndexedDB, or application-managed Cache Storage. The expense form disables autofill and browser spellchecking for the expense description. The browser can still manage downloads and its own profile data.

API requests use Fetch `cache: 'no-store'` and `referrerPolicy: 'no-referrer'`, and the client rejects query strings. Current app endpoints use JSON or multipart bodies and require no query parameters. The cache mode keeps app API requests from reading or updating the browser's HTTP cache. Browser JavaScript cannot delete existing managed HTTP cache entries or set the server's response policy. [MDN Fetch cache modes](https://developer.mozilla.org/en-US/docs/Web/API/Request/cache)

Excel exports are user-initiated. The client checks that the session is still current before creating a temporary download URL and revokes it after the click. Logout cancels pending exports. Files already saved to disk remain available to anyone who can access them.

Voice capture requires an explicit microphone action, stops when the document becomes hidden, and discards late results after capture ends or the session changes. The app warns that the browser may process audio online. Browser speech providers handle their own processing and retention.

## AI and voice features

The browser sends receipts only to the approved backend after the user confirms the AI provider transfer and the immediate save. Keep files and review details in component memory. Receipt selection checks size, type, extension, raster headers and dimensions before confirmation. The browser releases the decoded bitmap as soon as validation ends. Server-side authorization and upload validation remain required. Treat the extraction response as untrusted data and review the saved ledger entry. Browser voice recognition can fill an empty description. Replacing a draft requires a separate user action.

Render insights and extracted fields as escaped text. Show a local message for known service fallbacks and recognizable role and diagnostic output. The backend controls what the provider receives and what outputs reach the browser. Private AI credentials belong in backend secret storage.

## Rendering and secrets

- Render descriptions, profile values, receipt results, summaries and other external text as React text. Keep URLs and CSS class names under application control.
- Use the centralized API client for approved endpoints and validate response fields before using them. Show local error messages and avoid exposing response bodies, request metadata or auth headers through logs or the UI.
- Keep passwords, tokens and financial records out of routes, query parameters, console output, analytics, persistent browser storage and shared test fixtures. Use mock credentials in tests.
- The Vite build defines only `VITE_API_BASE_URL` in browser code. The local development proxy setting stays in the Vite process. All data placed in browser code is public. Keep signing keys, database credentials and AI provider keys in backend secret storage.
- Commit only the documented public `.env.example`. Keep private environment files local. Secret scans should report paths, lines and commit references with credential values redacted. If a real secret is exposed, coordinate rotation and any history changes with the maintainer.

## Hosting security

Netlify response policies are versioned in public/_headers. The production build uses same-origin scripts and styles and connects to the approved Render backend. See [deployment security](DEPLOYMENT_SECURITY.md) for verification and rollback.

## Frontend CI

The frontend workflow runs on pull requests and pushes for the main and security branches. Its token has read-only repository access. Checkout does not persist credentials, and the workflow never injects production secrets into builds. GitHub-hosted runners install from the npm lockfile with package lifecycle scripts disabled, audit dependencies, run lint and both browser suites, and scan Git history and build output with checksum-verified Gitleaks. The workflow has no deployment job. [GitHub Actions secure use](https://docs.github.com/en/actions/reference/security/secure-use)

## Reporting a vulnerability

Report security issues privately to the repository maintainer. Use GitHub's private vulnerability reporting feature if enabled. Provide affected versions and impact, and remove credentials, private records and tokens from supporting material.
