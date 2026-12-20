# Frontend security audit

## Scope and baseline

Phase 1 reviewed the React 19 and Vite 8 single-screen application at frontend commit `c898e2fe58ec21b39b1e3f8ed20a494f877fa651`. The original workspace contains the separate Spring Boot backend. The audit branch is in an independent checkout of the [frontend repository](https://github.com/gitesh2005/AI-Expense-Tracker-Frontend). Backend commit `a1ea584` was read only as a local API reference because `FRONTEND_INTEGRATION_CONTRACT.md` was absent from both checkouts. Local backend source does not prove what is deployed.

- React switches between sign-in/registration and the dashboard in `src/App.jsx`. There is no router dependency or separate protected pathname. The dashboard includes account email, current-month and six-month analytics, category charts, expense creation and deletion, category editing, archives, AI insights, receipt upload, voice capture, and Excel export.
- The app uses Axios for HTTP, Recharts for charts, system and locally available font fallbacks, a same-origin JavaScript module, local CSS and static assets. The CSS includes breakpoints at 900 and 620 pixels. The dashboard and chart library use dynamic style properties. No external script, web font, CDN asset, application telemetry, service worker, IndexedDB, or URL-based financial state was identified in frontend source. Native speech recognition can use browser-managed remote processing and needs a privacy review.
- npm is the package manager. The lockfile contains 232 package entries with resolved packages on the npm registry. The install added 207 packages. The lockfile marks an install hook for fsevents, an optional macOS development dependency, at line 1836. No GitHub Actions, Dependabot configuration, app test suite, or checked-in Netlify header configuration was present.
- The frontend's public settings are `VITE_API_BASE_URL` and `VITE_DEV_API_PROXY_TARGET`. The production build includes the intended Render API fallback. Local development can use Vite's `/api` proxy. Browser-exposed Vite variables are public.
- All five reachable frontend commits were reviewed for file history and scanned using targeted signatures for MongoDB URIs, Groq keys, JWT literals, private keys, common access tokens and selected secret assignments. The path-only scan covered 30 distinct blob/path pairs and five build files, with zero matches and no tracked non-example environment files. This is preliminary coverage and cannot rule out secrets in custom formats or outside reachable history.
- Local production output contained a 619.93 kB JavaScript bundle, one stylesheet, HTML and two SVG files. No source maps were emitted. The build passed with a chunk-size warning. The hosted document may be a different revision.

## Confirmed source findings

Severity reflects frontend impact. The dependency row uses the registry's advisory ratings and has a separate applicability assessment. Source findings are verified by inspection unless a specific check is noted. They are open and no remediation was performed during Phase 1.

| ID | Severity | Finding and source | Root cause and potential impact | Recommended remediation | Status and evidence |
| --- | --- | --- | --- | --- | --- |
| F-01 | High | Account state can diverge across tabs. `src/api/authStorage.js:3–22`, `src/api/axiosConfig.js:12–19,25–30`, `src/App.jsx:198–222,224–236,510–530` | The tab displays an in-memory account while each request reads a shared mutable localStorage session. There is no browser storage-change listener. Other-tab logout can leave records visible, and a request can execute under a different account from the one displayed. | Use one session authority, bind requests to the active session, and synchronize logout or isolate sessions by design. | Open. Confirmed by tracing the UI and interceptor to their separate session sources. Browser regression pending. |
| F-02 | High | Requests outlive the session that started them. `src/App.jsx:214–263,337–350,366–507`, `src/api/axiosConfig.js:24–33` | Late expense and archive responses can repopulate state after logout, late exports can initiate downloads, and an old 401 can clear newer credentials. The existing effect flag guards only outer error and loading updates. | Cancel requests and speech on logout, reset account-scoped state, gate all response side effects by session identity, and test account switching and browser history. | Open. Source shows unconditional state commits, export side effects and token clearing. Timing tests pending. |
| F-03 | Medium | Persistent bearer token and weak restore. `src/api/authStorage.js:3–22`, `src/App.jsx:106–113,198,238–263,510–516` | The complete auth response is stored in localStorage and any truthy token opens the dashboard shell before the server responds. Same-origin scripts can read persisted tokens. Expired or malformed stored values remain until a request fails or the entry is cleared. | Minimize persistence and stored fields, validate token format and expiry for UX, and continue relying on backend verification. Confirm cookie or refresh support before proposing a contract change. | Open. Storage and render conditions confirmed. No token extraction or authentication bypass was tested. |
| F-04 | Medium | API client lacks destination enforcement, deadlines, and status-aware handling. `src/api/axiosConfig.js:5–35`, `src/App.jsx:40–51,392,407,449` | Authorization is attached independently of the resolved origin. There is no finite timeout or central status/Retry-After mapping. API-derived record IDs go directly into request path segments. Raw API and Axios messages can reach the interface. | Bind the client to the approved HTTPS API or development proxy, validate path segments, use finite timeouts and cancellation, and map known statuses to safe messages. Preserve the current lack of automatic mutation retries. | Open. Control gaps confirmed. All current call sites use relative paths and no external credential disclosure was observed. |
| F-05 | Medium | Unvalidated response fields reach rendering and aggregation. `src/App.jsx:40–51,106–113,214–222,286–316,475–500,669–705` | Envelope checks accept any array and item fields are trusted. Object/null fields can break rendering, numeric coercion can misstate sums, and category-derived classes can affect presentation. Export accepts any successful body as a spreadsheet. | Validate endpoint-specific shapes, restrict class modifiers, verify export media type and render external text with React. | Open. Source inspection confirms unchecked access and coercion. No executable HTML sink found in these paths. |
| F-06 | Medium | Incomplete financial input and pending-operation controls. `src/App.jsx:84–125,366–474,644–655,685–708` | Manual expense and auth checks do not consistently match API length and precision limits. Some controls rely on disabled UI alone and several mutations lack pending guards. Single expense deletion has no confirmation. | Validate using the documented API limits and decimal form, lock operations synchronously and preserve user input across failures. Add confirmation for single expense deletion. | Open. Existing amount min/step, password masking and selected confirmations verified in source. |
| F-07 | Medium | Receipt upload saves before review. `src/App.jsx:416–445,653–655`, backend `ExpenseController.java:181–206` | The API extracts and persists in one operation, so an incorrect extracted amount or description can enter financial records before review. Client MIME and size checks omit empty files, extension and dimensions. | Add independent client validation and clear upload disclosure. An editable pre-save preview requires a backend-supported non-mutating extraction flow. | Open. Current upload contract and UI flow verified by source. Preview requires backend cooperation. |
| F-08 | Medium | Production document lacks browser defense-in-depth headers. `index.html:1–13` and repository root | No versioned Netlify policy was found. The live document had no CSP or frame protection, increasing impact if a rendering weakness is introduced and allowing framing unless another control applies. | Add Netlify headers and verify CSP against charts, dynamic styles, authorized API calls, receipt handling and browser speech. | Open. HTTPS HEAD returned 200 from Netlify. CSP, CSP Report-Only, X-Frame-Options, X-Content-Type-Options, Referrer-Policy and Permissions-Policy were absent on that response. HSTS was present at max-age=31536000 with includeSubDomains and preload. HTML Cache-Control was public, max-age=0, must-revalidate. [Production frontend](https://ai-expense-tracker-frontend.netlify.app/) |
| F-09 | Low | Generic environment files are eligible for accidental commits. `.gitignore:10–13`, `.env.example:1–2` | Only the local suffix is covered. Future private values placed in `.env` or `.env.production` could be committed. | Ignore private environment variants while retaining public examples. Scan history and build artifacts in CI. | Open. `git check-ignore` confirmed the gap. No secret exposure observed in the targeted scan. |
| F-10 | Critical advisory | Vulnerable locked dependencies. `package-lock.json:334,1103,1226,1519,1795,2486,2887,3005,3129` | The lockfile contains advisory-affected development and Node packages. Critical cross-spawn exposure applies to certain Windows development or CI process invocations. Runtime-only npm audit reports Node-side redirect handling in Axios's dependency tree. | Upgrade within compatible ranges, trace dependency entry points, rerun audits and regressions. | Open. Full audit identified one critical, five high and three moderate package entries. Runtime-only audit identified one high entry. Browser exploitability and the presence of affected code paths in deployment were unproven. |
| F-11 | Medium | Archive command understates deletion scope. `src/App.jsx:459–466,708`, backend `ExpenseController.java:104–141` | The button names the current month, while the backend aggregates and deletes all records owned by the current user. The confirmation mentions all expenses, creating inconsistent disclosure. | Align the interface with the actual deletion scope. Month-scoped operation would require a contract change. | Open. Confirmed from UI copy and local controller calls. No production delete was attempted. |
| F-12 | Low | No automated test or CI security gate. `package.json:6–11`, repository tree | Frontend lint and build are available locally, with no versioned test suite or workflow. Regressions can reach hosting without these checks enforced by the repository. | Add focused security tests and minimum-permission CI with lockfile install, lint, build, tests and scans. | Open. Lint/build pass and npm reports a missing test script. External CI settings were not inspected. |

## Potential risks and verification gaps

| ID | Severity | Risk | Evidence and planned verification |
| --- | --- | --- | --- |
| R-01 | Unconfirmed | Stored, reflected or DOM-based XSS | App descriptions, insight results, account email, categories, backend error strings and archive labels render through React text or attributes. Source search found no unsafe HTML APIs, dynamic evaluation, Markdown renderer or user-controlled link. The only dynamic navigation target is a browser-generated export blob URL that is revoked. Review Recharts text flows and add harmless rendering regression tests in Phase 2. |
| R-02 | Unconfirmed | Protected page restoration and API cache retention | Authentication is a single-screen state transition. No page restoration hook or app-managed financial cache was found. Verify browser back/forward restoration, logout, storage and API Cache-Control on authenticated responses in a controlled environment. |
| R-03 | Unconfirmed | Voice capture and receipt data processing | Browser SpeechRecognition can use vendor services. Receipt upload goes to the same configured API as other operations and the backend reference relays the image to its AI provider. Confirm user disclosures and processor behavior. |
| R-04 | Unconfirmed | Live API configuration differs from local contract | Netlify and Render configuration were not accessed. A successful document HEAD verifies hosting only. Authenticated API responses, preflight, CORS exposure of Retry-After, production cache headers and JWT settings remain unverified. |

## Read-only API contract reference

All paths below are relative to `/api`. The client uses JSON unless indicated.

| Feature | Frontend request | Local backend contract |
| --- | --- | --- |
| Registration and login | POST `/auth/register` and `/auth/login` | Email and password. Response contains token and user with id and email. No refresh or logout endpoint in the reviewed controllers. Local JWT default expiry is 3600 seconds. |
| Expense list and archives | GET `/expenses`, GET `/expenses/archives` | Account-scoped arrays. Backend defines optional page and size parameters with a default size of 1000. Frontend sends neither. |
| Create expense | POST `/expenses` | Description up to 200 characters, positive amount with up to ten integer and two fractional digits, optional expenseDate. The backend assigns category and defaults the date. |
| Update and delete | PUT `/expenses/{id}/category`, DELETE `/expenses/{id}`, DELETE `/expenses/archives/{id}`, DELETE `/expenses` | Category-only update with a category up to 30 characters. Bulk deletion archives and removes all active account expenses in the local implementation. |
| Insights and receipt | GET `/expenses/insights`, POST `/expenses/from-screenshot` | Insights include suggestion text. Receipt is one multipart image part named image. PNG, JPEG and WebP up to 5 MiB. Current endpoint persists immediately and returns an expense. The reviewed service checks non-empty data, bytes and declared MIME. Independent signature/dimension checks require backend verification. |
| Export | GET `/expenses/export` | XLSX attachment media type. The frontend generates its own filename. Backend source applies spreadsheet text handling before export. |

The backend reference uses bearer authentication and explicit CORS origin configuration under `/api/**`. A future HttpOnly-cookie architecture needs a backend-issued Secure and HttpOnly cookie with an appropriate SameSite policy, CSRF controls, credentialed CORS for explicit origins, plus session rotation and invalidation. A pre-save receipt preview needs an extract-only endpoint. Backend authorization, service-side rate limiting, upload content validation and cache directives remain backend responsibilities.

## Dependency applicability

| Package and locked version | Registry severity | Current assessment |
| --- | --- | --- |
| cross-spawn 7.0.6 | Critical | ESLint tooling, with advisories involving Windows process launching. [Critical advisory](https://github.com/advisories/GHSA-ghv9-86vm-4v8m) |
| vite 8.3.0 | High | Direct development and build dependency. Audit reports development server and editor paths. [High advisory](https://github.com/advisories/GHSA-587h-7wmj-h5pm) |
| follow-redirects 1.16.0 | High | Axios Node HTTP adapter dependency. This static deployment uses browser networking, so runtime applicability of the Node redirect paths was not established. [Redirect advisory](https://github.com/advisories/GHSA-q3jh-wrc6-jgq8) |
| brace-expansion 5.0.9 | High | Transitive ESLint tooling. [High advisory](https://github.com/advisories/GHSA-qhr7-859c-m2p7) |
| source-map-js 1.2.1 | High | Vite/PostCSS build tree. [Advisory](https://github.com/advisories/GHSA-68fv-2mgg-jv7q) |
| zod 4.6.4 | High | React Hooks ESLint plugin tree. [Advisory](https://github.com/advisories/GHSA-mrhx-c7xc-m3w5) |
| minimatch 10.2.6 | Moderate | ESLint glob tooling. [Advisory](https://github.com/advisories/GHSA-g3hv-75wg-m249) |
| eslint 10.10.0, @eslint/config-array 0.23.5 | Moderate each | Registry entries inherit the minimatch advisory. |

## Prioritized remediation and baseline verification

Phase 2 covers safe rendering verification first. Phases 3, 4 and 7 address token exposure and cross-account state. Phase 5 hardens the API and Phase 6 addresses financial correctness and duplicate operations. Phases 8 and 9 address AI and upload behavior. Phases 10–12 address hosting headers, secrets and dependency fixes. Phases 13–16 cover UX regressions, tests, CI and production build verification. Each requires separate user approval.

| Check | Actual result |
| --- | --- |
| `npm.cmd ci` | First attempt failed with EPERM on the default npm cache. Retried with a writable temporary cache using `--cache` and passed. |
| `npm.cmd run lint` | Passed, exit 0. |
| `npm.cmd run build` | Passed, exit 0. Vite compiled 647 modules and warned about the JavaScript chunk size. |
| `npm.cmd run test` | Exited 1 because the repository has no test script. Zero tests executed, passed, failed or skipped by a runner. Functional and mobile regression checks are pending. |
| `npm.cmd audit --json`, `npm.cmd audit --omit=dev --json` | Registry returned nine full-tree findings and one runtime-only finding. No dependency changes during Phase 1. |
| Git history and built asset signature check | Zero matches across five reachable commits and five built files. Broader scanning remains in Phase 11. |
| HTTPS HEAD on Netlify frontend | HTTP 200. Hosting headers recorded in F-08. No production authentication, data access, or mutations were performed. |

## Phase 2 verification

Baseline line references above refer to `c898e2f`. The table below records what changed in Phase 2.

| Finding | Result | Evidence and remaining work |
| --- | --- | --- |
| F-04 | PARTIALLY FIXED | `src/App.jsx` displays frontend-owned login, registration, dashboard and network notices. Mocked 401 and 500 responses containing markup remain absent from the interface. API origin enforcement, path validation, timeouts and Retry-After handling remain open. |
| F-05 | PARTIALLY FIXED | Displayed expense, insight, account and archive text is restricted to strings. A fixed set controls category styling, and a Map keeps category totals independent of object property names. Downloads require a non-empty XLSX Blob and use a locally generated object URL revoked after use. The Chromium suite verified these rendering and export paths. Full API record shape and money validation remain open. |
| R-01 | No executable sink confirmed in inspected paths | Reviewed source for HTML insertion, dynamic evaluation, executable URL handling, Markdown/HTML rendering, attribute interpolation and URL reflection. Recharts 3.10.1 legend and tooltip render names through React elements. Browser tests covered literal description, category legend, account, archive, AI and receipt text, and verified absence of reflected query or fragment markup and backend error details. Tooltip rendering was covered by source review. |

Phase 2 added one development dependency, Playwright Test. A fresh lockfile install, frontend lint, production build and 11 mocked Chromium tests passed. npm audit reported the same nine advisory-affected entries as the Phase 1 baseline. The local backend controller specifies the XLSX media type checked by the frontend. The browser verified a mocked download. Live export, backend behavior and other browsers remain outside the evidence. See [the security test report](SECURITY_TEST_REPORT.md) for commands and scope.

## Phase 3 verification

| Finding | Result | Evidence and remaining work |
| --- | --- | --- |
| F-01 | PARTIALLY FIXED | `src/api/authStorage.js` uses one active session per document rather than re-reading mutable shared localStorage from each request. Independently opened tabs stayed isolated in Chromium. Logout applies to the active tab. Opener and browser history behavior remain for Phase 4. |
| F-02 | PARTIALLY FIXED | `src/App.jsx` unmounts account content and aborts session requests on logout, expiry or a matching API 401. The browser verified clearing drafts and account data and canceling an old request before signing into a new session. Broader route restoration and back/forward cache verification remain for Phase 4. |
| F-03 | FIXED AND VERIFIED | `src/api/authStorage.js` discards legacy localStorage auth and keeps only the access token in sessionStorage. Expired, malformed and missing-expiry tokens do not reach protected requests. Valid sessions survive reload in the tab. Tests cover a storage-denied memory fallback and visible expiry. The bearer token remains readable to scripts in the origin while active. |
| F-04 | PARTIALLY FIXED | `src/api/axiosConfig.js` binds bearer headers to the Render API or development proxy and rejects redirects. Login and registration send no bearer header. Playwright verified headers, cross-origin rejection and no automatic 401 retry. Remaining request deadlines, error status and schema work stay in Phase 5. |

Phase 3 authentication changes passed 26 Chromium tests against mocked responses and matched the reviewed Spring Boot contract. Initial Render health and preflight probes timed out. On retry, live health returned HTTP 200, a credential-free request to the protected expense endpoint returned HTTP 401 with CORS for the production Netlify origin, and login, registration and bearer-request preflights returned HTTP 200 with the expected CORS headers. Successful authenticated live frontend–backend testing is a mandatory requirement before the final production merge and remains pending.

## Phase 4 verification

| Finding | Result | Evidence and remaining work |
| --- | --- | --- |
| F-01 | FIXED AND VERIFIED | Browser tests showed a real opener tab discards the copied token. A simulated clone of tab storage signed out when its source session ended, while an independently signed-in tab stayed active. Cross-tab markers require shared storage. Only the backend can revoke a token. |
| F-02 | FIXED AND VERIFIED | Dashboard mounting requires a successful protected response for the current session. Chromium tests covered account switching, cancellation, no archive request before verification, Back after logout, and revalidation after simulated browser restoration. No authenticated production session was used. |
| R-02 | PARTIALLY FIXED | Private DOM is removed on `pagehide` and a restored document checks and revalidates the current session. Browser-managed snapshots, other browser engines, and live API cache directives remain verification limits. Sensitive caching remains in Phase 7. |

The guard uses the existing protected expense route and skips independent archive loading until it succeeds. A transient error keeps the dashboard closed until the user retries or signs out. The app continues to use its existing single-page view and does not take redirect destinations from URL parameters.

## Phase 5 verification

| Finding | Result | Evidence and remaining work |
| --- | --- | --- |
| F-04 | FIXED AND VERIFIED | The frontend client enforces the approved origin and HTTPS in production, validates record IDs, uses finite deadlines, and strips raw Axios errors before they reach the UI. Tests exercised safe HTTP notices and blocked early retries. Actual cross-origin exposure of `Retry-After` on a live rate-limited response remains a backend verification item. |
| F-05 | FIXED AND VERIFIED | Account, expense, archive, insight and export fields are validated before use. Invalid or duplicate ledger entries and malformed dates and amounts were rejected in Chromium. Financial input precision and rounding improvements remain in Phase 6. |
| F-06 | PARTIALLY FIXED | A synchronous mutation guard serializes expense and archive writes. The browser suite verified duplicate form events produce one request and that an ambiguous network failure preserves the draft. Input bounds and deletion confirmation work remain in their approved phases. |
| R-04 | PARTIALLY FIXED | A credential-free Render retry returned HTTP 200 for health and all 12 route/method CORS preflights for the production Netlify origin. Authenticated acceptance and live rate-limit handling remain unverified. |

Phase 5 preserved the current API routes and added no backend requirements for basic compatibility. Successful authenticated testing against the live backend remains mandatory before the production merge.

## Phase 6 verification

| Finding | Result | Evidence and remaining work |
| --- | --- | --- |
| F-06 | PARTIALLY FIXED | The expense form rejects blank or oversize descriptions and malformed, zero, negative, oversized and overly precise amounts. It preserves text and user-entered amounts after rejected submissions and uses accessible field messages. Category updates require a supported category, and the existing in-flight guard still prevents duplicate writes. Browser tests verified both API boundaries and mobile-width form usability. Single-expense deletion confirmation remains scheduled for Phase 13. |

Dashboard, category and monthly totals sum integer paise. Monetary labels use exact decimal formatting. Legacy negative amounts remain visible, and values with fractional paise are rounded for display only. The backend still supplies archive totals. Current expense entry has no editable date or currency field, search, filters, or pagination controls. Incoming dates still require valid calendar values, and the server still assigns the date for new expenses. Currency remains INR and the request body remains unchanged.

## Phase 7 verification

| Finding | Severity | Result | Evidence and remaining work |
| --- | --- | --- | --- |
| F-13 — API client used the default browser cache and referrer settings | Medium | FIXED AND VERIFIED | Before Phase 7, `src/api/axiosConfig.js` overrode redirect behavior without controlling Fetch cache mode or referrer policy. A cacheable authenticated mock response was reused by an ordinary browser request. The secured API request bypassed that known cached entry and did not replace it. The browser also verified no API referrer. Production authenticated cache exposure was unconfirmed. |
| R-02 — Browser and API cache retention | Medium potential risk | PARTIALLY FIXED | API requests bypass the HTTP cache. Tests covered an account switch, checking both storage and dashboard state, and verified pending export cancellation and object URL cleanup. Authenticated production cache headers, shared cache configuration, and other browsers remain unverified. |
| R-03 — Browser voice and receipt processing | Unconfirmed | PARTIALLY FIXED | The voice control indicates possible online processing. A mocked recognizer stops while hidden and late transcripts are discarded. The browser provider's retention and the receipt processor still require separate review. |

The source and build review found no frontend financial persistence in IndexedDB, service workers, Cache Storage, analytics, or URL state. The export remains an explicit download. Disabled autofill and spellcheck reduce browser-managed exposure in the expense form, while login autocomplete remains available for password managers.

## Phase 8 verification

| Finding ID | Severity | Vulnerability | Previous status | Current status | Evidence |
| --- | --- | --- | --- | --- | --- |
| F-07 | Medium | Receipt processing saved the extracted expense without explicit confirmation or review. | Open | PARTIALLY FIXED | Browser tests verify that choosing or canceling a file sends no request, confirming twice sends one request, valid results render as text, and four malformed success responses produce safe guidance without replaying the call. The existing API extracts and commits in the same request. |
| F-14 | Low | An AI response could display recognizable diagnostics or present stale advice after a ledger change. See the current guards in the API client and dashboard. | Open | FIXED AND VERIFIED | The previous insight path accepted any nonempty bounded string and ignored ledger changes. Tests verify that recognizable role and stack-trace output produces local notices and delayed advice is discarded after a write. Internal text resembling valid advice still requires backend output controls. |
| R-03 | Unconfirmed | Voice and receipt processor handling and retention. | Partially fixed | PARTIALLY FIXED | Receipt confirmation identifies the provider transfer before upload. A voice regression test verifies that a transcript cannot replace a draft without consent. Provider handling and retention remain unverified. |

The backend uses the description for manual expense categorization and aggregate category totals for insights. Receipt extraction sends the image and saves the result. See [backend integration requirements](BACKEND_INTEGRATION_REQUIREMENTS.md) and [OWASP guidance on AI output handling](https://genai.owasp.org/llmrisk/llm052025-improper-output-handling/).

## Phase 9 — Screenshot and file-upload security

| Finding ID | Severity | Vulnerability | Previous Status | Current Status | Evidence |
| --- | --- | --- | --- | --- | --- |
| F-15 | Medium | Receipt checks accepted empty or mislabeled files and placed no bounds on decoded dimensions. | Open | FIXED AND VERIFIED | Prior `src/App.jsx:624` relied on reported MIME and a raw 5 MiB maximum. `src/receipt.js` now checks size, extension, MIME, headers and dimensions before decoding. Chromium tests cover invalid inputs, working multipart uploads and logout cleanup. |
| F-07 | Medium | Receipt extraction can create an inaccurate expense before editable review. | PARTIALLY FIXED | PARTIALLY FIXED | Explicit confirmation, stronger file checks and validated post-save review are verified. An editable pre-save preview still requires backend cooperation. |

The browser uses a raster allowlist and closes the decoded bitmap. File checks are client-side defense in depth. Spring Boot source enforces authentication, upload size, nonempty files and declared MIME. The inspected receipt path forwards bytes to the provider without an independent signature or decoded-dimension check. Add and verify those server-side controls through separately approved backend work. [OWASP File Upload Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/File_Upload_Cheat_Sheet.html)

## Phase 10 — Content Security Policy and browser headers

| Finding ID | Severity | Vulnerability | Previous Status | Current Status | Evidence |
| --- | --- | --- | --- | --- | --- |
| F-08 | Medium | The public HTML response lacked CSP, frame protection, no-sniff, referrer and permissions policies. | Open | PARTIALLY FIXED | `public/_headers` is published in the Vite output and its security policy is exercised against the built app. The observed production deploy still lacks the new headers. Production verification requires an approved deployment. |

Netlify already redirected HTTP to HTTPS and served HSTS on the HTTPS document. The new configuration preserves revalidation for the public HTML shell and limits the app to its local assets and the approved Render API. See [deployment security](DEPLOYMENT_SECURITY.md) for the rollout and rollback.

## Phase 11 — Secrets and environment variables

| Finding ID | Severity | Vulnerability | Previous Status | Current Status | Evidence |
| --- | --- | --- | --- | --- | --- |
| F-09 | Low | General and mode-specific environment files were eligible for accidental staging. | Open | FIXED AND VERIFIED | Git ignores private variants and permits the root public example. The regression test verifies seven ignored paths and one permitted path. |
| F-16 | Medium potential risk | Vite's default prefix exposed unrelated values bearing the public prefix to browser code. | Open | FIXED AND VERIFIED | Automatic prefix exposure is disabled. Only the API base URL is defined for application code. A built test probe excludes the development proxy setting, sibling and prefix-sharing variables, and unprefixed server values. |

The audit found no confirmed private credentials in the accessible frontend Git history, source, configuration, or current production output. No credential values were emitted. CI enforcement is scheduled for Phase 15. [Vite environment guidance](https://vite.dev/guide/env-and-mode)

## Phase 12 — Dependency and third-party security

| Finding ID | Severity | Vulnerability | Previous Status | Current Status | Evidence |
| --- | --- | --- | --- | --- | --- |
| F-10 | Critical advisory | The frontend lockfile contained advisory-affected build, lint and Node HTTP dependencies. | Open | FIXED AND VERIFIED | The full npm audit fell from ten affected package entries to zero. The production-only audit fell from one to zero. A clean Windows install from the final lockfile passed. |

| Package and locked version | Highest advisory severity | Applicability in this frontend | Advisories |
| --- | --- | --- | --- |
| `cross-spawn` 7.0.6 → 7.1.2 | Critical | ESLint's Node process tooling on Windows. The static frontend has no such process path. | [GHSA-ghv9-86vm-4v8m](https://github.com/advisories/GHSA-ghv9-86vm-4v8m), [GHSA-m6qr-m48x-3xhh](https://github.com/advisories/GHSA-m6qr-m48x-3xhh), [GHSA-w3gc-668g-rf8f](https://github.com/advisories/GHSA-w3gc-668g-rf8f) |
| `follow-redirects` 1.16.0 → 1.16.3 | High | Axios's Node HTTP dependency. The app selects the browser Fetch adapter with redirects rejected. No frontend credential exposure was observed. | [GHSA-q3jh-wrc6-jgq8](https://github.com/advisories/GHSA-q3jh-wrc6-jgq8), [GHSA-8r9p-f939-6h3c](https://github.com/advisories/GHSA-8r9p-f939-6h3c), [GHSA-mrwp-f3q8-3g9p](https://github.com/advisories/GHSA-mrwp-f3q8-3g9p) |
| `vite` 8.3.0 → 8.4.4 | High | Local development server and editor tooling. Netlify serves the static production output. | [GHSA-698v-4r3x-3vcv](https://github.com/advisories/GHSA-698v-4r3x-3vcv), [GHSA-r825-w8mm-5pxw](https://github.com/advisories/GHSA-r825-w8mm-5pxw), [GHSA-587h-7wmj-h5pm](https://github.com/advisories/GHSA-587h-7wmj-h5pm), [GHSA-9jrq-w75r-8gcw](https://github.com/advisories/GHSA-9jrq-w75r-8gcw), [GHSA-rq7h-c2jc-7f22](https://github.com/advisories/GHSA-rq7h-c2jc-7f22), [GHSA-vfpm-58rq-9qcg](https://github.com/advisories/GHSA-vfpm-58rq-9qcg) |
| `brace-expansion` 5.0.9 → 5.1.4 | High | Glob parsing in the lint chain. | [GHSA-q2hr-2g5m-vwhr](https://github.com/advisories/GHSA-q2hr-2g5m-vwhr), [GHSA-qhr7-859c-m2p7](https://github.com/advisories/GHSA-qhr7-859c-m2p7), [GHSA-6j4f-fj2g-mc7p](https://github.com/advisories/GHSA-6j4f-fj2g-mc7p) |
| `source-map-js` 1.2.1 → 1.3.0 | High | PostCSS tooling processes source maps during the build. | [GHSA-68fv-2mgg-jv7q](https://github.com/advisories/GHSA-68fv-2mgg-jv7q) |
| `zod` 4.6.4 → 4.6.7 | High | React hooks lint tooling. Application response validation uses its own checks. | [GHSA-mrhx-c7xc-m3w5](https://github.com/advisories/GHSA-mrhx-c7xc-m3w5) |
| `minimatch` 10.2.6 → 11.0.13 | Moderate | ESLint glob evaluation. Updated ESLint 10.10.0 → 10.17.0 and its config array 0.23.5 → 0.23.7 to resolve two inherited audit entries. | [GHSA-g3hv-75wg-m249](https://github.com/advisories/GHSA-g3hv-75wg-m249), [GHSA-c859-jr93-m5j4](https://github.com/advisories/GHSA-c859-jr93-m5j4) |
| `semver` 6.3.1 → 6.3.2 | Moderate | Babel toolchain range parsing. | [GHSA-rfgr-cjwv-66j6](https://github.com/advisories/GHSA-rfgr-cjwv-66j6) |

The update retained the existing direct dependency major versions. The lockfile resolves all dependencies through HTTPS on the public npm registry with integrity hashes. It preserves the optional Linux native bundles needed by the build toolchain. Only the existing optional macOS `fsevents` package has an install script marked in the lockfile. No package registry override or dependency override was added to the project.

React, Axios, Recharts and the UI resources are bundled by Vite. The inspected frontend uses a same-origin favicon and system fonts. It has no externally hosted script, stylesheet, font, Markdown renderer, or analytics SDK. Subresource Integrity for third-party CDN assets is not applicable to the inspected resource set. CI-based dependency checks are scheduled for Phase 15.

## Phase 13 — UI security and user experience

| Finding ID | Severity | Vulnerability | Previous Status | Current Status | Evidence |
| --- | --- | --- | --- | --- | --- |
| F-06 | Medium | Single-expense deletion was immediate, and registration omitted some frontend bounds from the API contract. | PARTIALLY FIXED | FIXED AND VERIFIED | `src/App.jsx` now requires confirmation and checks the registration email and password bounds. Tests cover cancellation, focus, duplicate confirmation, safe rejection, and expiry with a dialog open. Earlier phases verified financial bounds and mutation serialization. |
| F-11 | Medium | Archive wording implied a month-only operation, although the endpoint clears every expense owned by the user. | Open | FIXED AND VERIFIED | The button and dialog disclose all-month scope and explain that the saved summary cannot restore individual entries. Mobile Chromium verified the disclosure and cancellation. The API contract remains unchanged. |

The modal uses a native dialog with Cancel as the initial focus and supports Escape. Success feedback follows a confirmed response and refresh. Failed writes preserve visible account data and display a local message. Passwords are masked initially and remasked after submission, mode change, or when the document becomes hidden. [WAI-ARIA alert dialog guidance](https://www.w3.org/WAI/ARIA/apg/patterns/alertdialog/)

## Phase 14 — Automated frontend security testing

| Finding ID | Severity | Vulnerability | Previous Status | Current Status | Evidence |
| --- | --- | --- | --- | --- | --- |
| F-12 | Low | The repository originally lacked automated checks and CI enforcement. | PARTIALLY FIXED | PARTIALLY FIXED | The existing Chromium suite now covers exact monthly aggregation on mobile, cancellation of receipt processing after account switching, and account-scoped cooldowns. Three focused workflows also run in Firefox. CI enforcement awaits Phase 15. |

The built-app policy tests exercise keyboard cancellation of the bulk archive confirmation under both report-only and enforced CSP. The new workflow tests intercept the API and reject unrelated origins. Authenticated live frontend-backend integration and broader browser testing remain release verification items.

## Phase 15 — Frontend CI/CD security

| Finding ID | Severity | Vulnerability | Previous Status | Current Status | Evidence |
| --- | --- | --- | --- | --- | --- |
| F-12 | Low | The frontend lacked a versioned CI security gate. | PARTIALLY FIXED | PARTIALLY FIXED | The new workflow defines lockfile installation, lint, browser tests, build, and secret and dependency scanning under read-only permissions. Workflow lint and local equivalents passed. A hosted run and required check configuration are pending. |

`.github/workflows/frontend-ci.yml` pins both official actions to verified full commit hashes and verifies the Linux Gitleaks archive by SHA-256 before extraction. Pull requests use the normal `pull_request` event. The workflow has no cloud environment, write token permission, production credential, or publishing step. Dependabot is configured for weekly npm and GitHub Actions pull requests once the file is on the default branch. [GitHub Actions secure use](https://docs.github.com/en/actions/reference/security/secure-use) · [Dependabot version updates](https://docs.github.com/en/code-security/how-tos/secure-your-supply-chain/secure-your-dependencies/configure-version-updates)

## Phase 16 — Final findings and release gates

| Finding ID | Severity | Vulnerability or risk | Previous Status | Current Status | Evidence |
| --- | --- | --- | --- | --- | --- |
| F-01 | High | Account state could diverge across tabs. | Open | FIXED AND VERIFIED | Phase 4 verified tab isolation and copied-session sign-out. |
| F-02 | High | Pending requests could outlive their session and change newer state. | Open | FIXED AND VERIFIED | Phases 4 and 14 verified cancellation and isolation across sign-out, history restoration, and account switching. |
| F-03 | Medium | Persistent bearer storage and weak session restoration. | Open | FIXED AND VERIFIED | Moved the access token to tab storage and verified invalid and expired token handling. Same-origin script access remains a bearer-storage trade-off. |
| F-04 | Medium | Missing API destination, timeout, and safe error controls. | Open | FIXED AND VERIFIED | Origin and header checks, typed errors, deadlines and retry handling passed browser tests. |
| F-05 | Medium | Unvalidated data reached rendering and aggregation. | Open | FIXED AND VERIFIED | Response validators and escaped rendering passed malformed-data and text safety tests. |
| F-06 | Medium | Incomplete financial validation and write guards. | Open | FIXED AND VERIFIED | Boundary, duplicate submission, failure and confirmation tests passed. |
| F-07 | Medium | Receipt endpoint creates an expense before editable review. | Open | PARTIALLY FIXED | Frontend validates the file, asks for confirmation and validates saved details. Editable pre-save extraction and server-side file checks require backend work. |
| F-08 | Medium | Live HTML lacked CSP and related browser headers. | Open | PARTIALLY FIXED | The packaged rules work in the exact candidate tested in Chromium. The live production HTML still lacks the policy. |
| F-09 | Low | Private environment files could be accidentally tracked. | Open | FIXED AND VERIFIED | Git ignore regression passed. The tracked example holds public settings. |
| F-10 | Critical advisory | Multiple dependencies had known security advisories. | Open | FIXED AND VERIFIED | Compatible versions were locked and both final npm audits reported zero findings. |
| F-11 | Medium | Archive wording hid the scope of account-wide deletion. | Open | FIXED AND VERIFIED | The UI and confirmation now disclose all-month scope, verified on mobile-width Chromium. |
| F-12 | Low | Missing automated frontend checks and CI enforcement. | Open | PARTIALLY FIXED | Local checks and the first hosted CI run passed. GitHub reported `main` unprotected, so requiring the check remains a repository setting. |
| F-13 | Medium | Default browser cache and referrer handling. | Open | FIXED AND VERIFIED | Cache bypass and no-referrer behavior passed in-browser. Authenticated response cache policy remains separate. |
| F-14 | Low | Recognizable AI diagnostics and stale suggestions in the UI. | Open | FIXED AND VERIFIED | Tests verified local messages and rejection of stale responses. Backend filtering remains responsible for arbitrary provider diagnostics. |
| F-15 | Medium | Incomplete receipt format and dimension validation. | Open | FIXED AND VERIFIED | Actual PNG, JPEG and WebP decoding and invalid input cases passed. The finding applies to browser controls. |
| F-16 | Medium potential risk | Broad Vite prefix could expose unrelated environment settings. | Open | FIXED AND VERIFIED | Explicit public allowlist and build probes passed. |
| R-01 | Unconfirmed | Executable XSS sink in audited rendering paths. | Unconfirmed | NOT APPLICABLE | No executable sink was confirmed in the inspected paths. Literal rendering and CSP regression tests passed. |
| R-02 | Unconfirmed | Browser or intermediary retention of sensitive records. | Unconfirmed | PARTIALLY FIXED | Browser sign-out, history and cache behavior passed local tests. Live 401 responses included `no-store`. Verify authenticated success responses and shared caches. |
| R-03 | Unconfirmed | AI receipt and speech provider processing or retention. | Unconfirmed | PARTIALLY FIXED | The app displays disclosures and gates receipt transfer on confirmation. Provider retention and live microphone behavior remain unverified. |
| R-04 | Unconfirmed | Environment differences in API contract and CORS. | Unconfirmed | PARTIALLY FIXED | Public CORS and credential-free rejection were verified against Render. Authenticated integration and rate-limit response headers still need verification. |

The release candidate uses the existing Render bearer contract. Public probes verified preflight, reachability, and credential-free rejection. Testing a backend-issued session still requires a designated account and approved scope. That verification is mandatory before the production merge. See [deployment checklist](DEPLOYMENT_SECURITY.md) and [test evidence](SECURITY_TEST_REPORT.md).
