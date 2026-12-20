# Frontend security test report

## Phase 2 — Cross-site scripting prevention

Verification ran on Windows with Node 26.13.1, npm 12.2.2, Playwright 1.66.0 and its Chromium headless shell. The browser ran against the local Vite app. Test routes block external requests and the local test server rejects API requests without mocks. No production records, credentials, or endpoints were used by these tests.

| Command | Outcome |
| --- | --- |
| `npm.cmd ci --cache <temporary-cache>` | Passed. Installed 210 packages from the lockfile. |
| `npm.cmd exec -- playwright install chromium --only-shell` | Passed using a writable `PLAYWRIGHT_BROWSERS_PATH`. |
| `npm.cmd test` | Final clean-install run exited 0. 11 executed, 11 passed, 0 failed, 0 skipped. |
| `npm.cmd run lint` | Passed, exit 0. |
| `npm.cmd run build` | Passed, exit 0. Vite compiled 647 modules. The 620.41 kB JavaScript chunk triggered the existing size warning. |
| `npm.cmd audit --cache <temporary-cache> --json` | Nine advisory-affected entries, matching Phase 1. The new Playwright packages did not appear in the report. |
| `git diff --check` | Passed. |

### Browser coverage

- Expense descriptions, account details and archive labels display markup-like content literally.
- Login ignores query and fragment text.
- Category badges and chart legend labels render as text. Category strings cannot supply CSS classes or collide with object properties in the totals.
- AI insights display as literal text without opening navigation or creating markup. Non-string insights produce a local notice.
- Manual expense entry preserves punctuation and Unicode across submission and display.
- A mocked receipt upload returns an extracted description displayed as literal text.
- Login and dashboard notices omit backend-supplied messages and field details.
- A URL-like export body does not navigate or download. An XLSX media-type fixture starts a local blob download with the expected filename.

The first run finished with 8 passed and 1 failed. The dashboard error assertion reused the marker from a legitimate expense and therefore found expected expense text. The fixture was corrected, and all 10 tests then passed. The final clean-install run also included the URL reflection case. The test server runs in the runner process with explicit teardown after Windows left the initial spawned Vite process running.

### Verification limits

The export check uses mock bytes with the expected media type and does not open a real workbook. The receipt test uses mocked extraction and persistence. The browser suite ran in desktop Chromium. Cross-browser, mobile, session isolation, production CORS, backend authorization and live feature verification are pending. The sink review and browser cases verify the covered paths and do not establish absence of all XSS vulnerabilities.

## Phase 3 — JWT and browser token security

| Command or check | Result |
| --- | --- |
| `npm.cmd test` | 26 executed, 26 passed, 0 failed, 0 skipped. The 11 Phase 2 regressions and 15 session cases ran against the local Vite app with mocked API responses. |
| `npm.cmd run lint` | Passed, exit 0. |
| `npm.cmd run build` | Passed, exit 0. Vite compiled 647 modules. The 623.13 kB JavaScript chunk triggered the existing size warning. The bundle contains the approved Render API URL. |
| Render DNS and TLS | DNS resolved and TLS 1.3 connected with certificate validation. |
| Initial credential-free Render HTTP probes | Public health GET and CORS OPTIONS for login and bearer API requests timed out without an HTTP response. The immediate retry with the Node HTTPS client also timed out. |
| Follow-up Render health and protected endpoint | Public health returned HTTP 200. A credential-free GET of `/api/expenses` returned HTTP 401 and `Access-Control-Allow-Origin: https://ai-expense-tracker-frontend.netlify.app`. |
| Follow-up Render preflight | Login and registration OPTIONS returned HTTP 200 and allowed `content-type`. Expense OPTIONS returned HTTP 200 and allowed `authorization`. All three allowed the production Netlify origin and reported `GET,POST,PUT,DELETE,OPTIONS`. These checks used no live credentials and made no changes to production. |
| `git diff --check` | Passed. |

The session cases covered login, registration, bearer request headers, reload, independent tabs, legacy storage cleanup, expired and malformed tokens, storage fallback, authenticated 401 without retries, logout state cleanup, pending request cancellation and blocked external destinations and redirects. Browser tests used synthetic JWT-shaped fixtures to exercise local parsing and request behavior. Live authenticated login, registration and protected browser flows remain unverified. Successful live frontend–backend integration testing is mandatory before the final production merge. Browser back/forward cache and cross-browser verification remain open.

## Phase 4 — Protected routes and session handling

| Command | Result |
| --- | --- |
| `npm.cmd test` | 35 executed, 35 passed, 0 failed, 0 skipped. The 26 existing tests and nine new cases ran in desktop Chromium with mocked API responses. |
| `npm.cmd run lint` | Passed, exit 0. |
| `npm.cmd run build` | Passed, exit 0. The 626.34 kB JavaScript bundle retained the existing chunk-size warning. |
| `git diff --check` | Passed. |

The new cases cover signed-out navigation with a redirect-like parameter, delayed session verification, retry after a verification error, a real opener tab, cloned-tab storage and independent sign-ins, actual Back navigation after logout, DOM removal before simulated cache restoration, rejection of a changed session on restore, and pending sign-in cancellation. The browser-history tests programmatically fire persisted page events to verify the app's back/forward cache handling. They do not establish that every browser caches a page in the same way. Cloning tab storage simulates browser duplication. The tests used no production credentials or records, and end-to-end live integration remains required before merge.

## Phase 5 — Secure backend API integration

| Command or check | Result |
| --- | --- |
| `npm.cmd test` | 51 executed, 51 passed, 0 failed, 0 skipped. Includes the 35 existing Chromium tests and 16 new API cases. |
| `npm.cmd run lint` | Passed, exit 0. An initial run flagged the request-time clock check inside the React component. The check was removed from the component and lint passed on rerun. |
| `npm.cmd run build` | Passed, exit 0. Vite transformed 649 modules. The 631.24 kB JavaScript bundle retained the existing chunk-size warning. |
| Live HTTP probes | Initial requests timed out. The follow-up health GET returned HTTP 200. A credential-free expense GET returned HTTP 401 with CORS for the Netlify frontend. |
| Live CORS preflights | All 12 OPTIONS requests returned HTTP 200 with the expected origin, method and requested headers. Covered login, registration, expense list and creation, category update, single and bulk deletion, archive retrieval and deletion, receipt upload, insights and export. |
| `git diff --check` | Passed. |

The new browser cases verified safe status messages, retention of a session on 403, recovery from a deadline or network failure, 429 handling, delay and date `Retry-After` values, and the fallback for malformed headers. They also covered strict response shapes, unsafe or duplicate IDs, date and amount parsing, export and multipart compatibility, safe error objects, one in-flight write, and a failed refresh after a confirmed save. No production credentials or state-changing production requests were used. Visibility of `Retry-After` on an actual cross-origin 429 or 503 and authenticated end-to-end production testing remain pending.

## Phase 6 — Financial input validation

| Command or check | Result |
| --- | --- |
| `npm.cmd test` | 57 executed, 57 passed, 0 failed, 0 skipped. Includes 51 prior cases and six financial validation and precision cases. |
| `npm.cmd run lint` | Passed, exit 0. |
| `npm.cmd run build` | Passed, exit 0. Vite transformed 650 modules. The 633.43 kB JavaScript bundle retained the existing size warning. |
| `git diff --check` | Passed. |

The new cases covered bad amount syntax, negative and zero values, excessive scale and length, blank and overlong descriptions, boundary POST bodies, rejected categories, draft retention after a 422, mobile-width form behavior, signed historical entries, exact archive and dashboard display, and large integer totals. The existing invalid-date and duplicate-submit regressions also passed. All application requests in the browser tests were mocked. No production mutations or authenticated operations were used.

## Phase 7 — Sensitive financial data protection

| Command or check | Result |
| --- | --- |
| `npm.cmd test` | Final run had 62 executed, 62 passed, 0 failed, 0 skipped. Includes five new tests and 57 previous cases. |
| `npm.cmd run lint` | Passed, exit 0. |
| `npm.cmd run build` | Passed, exit 0. Vite transformed 650 modules. The 633.98 kB JavaScript bundle retained the existing chunk-size warning. |
| Production frontend document | HTTP 200 with the same Netlify ETag and `Cache-Control: public,max-age=0,must-revalidate` for the public HTML shell. |
| Credential-free Render probes | Public health and protected expense probes timed out. A standalone health retry also timed out. Authenticated production cache directives were outside the available verification. |
| `git diff --check` | Passed. |

The cache test used synthetic accounts on a real localhost HTTP connection without Playwright route interception. An ordinary request reused a fresh cacheable response, while the app's next request returned new ledger data. A later ordinary request still saw the older cached response, demonstrating that app requests bypassed and did not update that cache entry. The test also checked account switching, request referrers, local storage, tab storage, Cache Storage, IndexedDB and browser logs. The other cases verified query rejection, export cancellation after logout, object URL revocation, and voice cleanup with a simulated visibility change.

The initial run had 58 passes and four timeouts because a mock route intercepted Vite modules under `/src/api/`. The mock was narrowed to API paths before the clean rerun. No tests sent production credentials or performed production mutations. Other browser engines, managed caches outside the test context, and browser speech provider retention remain unverified.

## Phase 8 — AI feature security

| Command or check | Result |
| --- | --- |
| `npm.cmd test` | 70 executed, 70 passed, 0 failed, 0 skipped. Includes eight new cases and 62 prior regressions. |
| `npm.cmd run lint` | Passed, exit 0. |
| `npm.cmd run build` | Passed, exit 0. Vite transformed 650 modules. The 637.17 kB JavaScript chunk retained the existing size warning. |
| Read-only Render compatibility | The insights, receipt, and manual expense preflights returned 200 and allowed the production Netlify origin with the requested methods and headers. A protected insights GET returned 401 with the expected origin. The probes used no credentials and performed no production writes. |
| `git diff --cached --check` and targeted secret checks | Passed. Checked staged files and production assets for common credential signatures and checked the bundle for the approved backend URL and direct provider endpoints. |

Browser tests verified receipt opt-in and cancellation, single submission, validated saved details, four unusable success payloads, literal AI text, safe handling of recognizable provider diagnostics, stale insight suppression, and voice draft preservation. The tests used mocked browser APIs and HTTP responses for those flows. Authenticated live integration with an authorized account remains mandatory before the final production merge. Actual AI provider output and retention, browser speech provider retention, and other browser engines remain unverified.

## Phase 9 — Screenshot and file-upload security

| Command or check | Result |
| --- | --- |
| `npm.cmd test -- --workers=4 --reporter=dot` | 84 executed, 84 passed, 0 failed, 0 skipped. Includes 14 new cases and 70 prior regressions. |
| `npm.cmd run lint` | Passed, exit 0. |
| `npm.cmd run build` | Passed, exit 0. Vite transformed 651 modules and produced a 639.42 kB JavaScript chunk with the existing size warning. |
| Live receipt verification | The credential-free Render receipt preflight timed out on two attempts. Phase 8 verified the same contract. An authenticated upload remains pending and requires explicitly authorized test scope. |
| Staged diff and targeted secret scan | Passed. Staged files and production assets matched no targeted credential signatures. |

The browser suite exercised real PNG, JPEG and WebP decoding and mocked the API. Negative cases covered an empty file, oversized request, MIME and extension checks, mislabeled SVG text, a truncated PNG, oversized edges and pixel count, multiple files, and a decode that completed after sign-out. The earlier receipt tests still cover cancel, single submission, safe errors and response review. The initial run was stopped after the stricter decoder exposed an invalid legacy PNG fixture. It was replaced with a valid synthetic PNG before the clean rerun. No production upload or write occurred. Other browser engines and server-side receipt controls still require verification.

## Phase 10 — Content Security Policy and browser headers

| Command or check | Result |
| --- | --- |
| `npm.cmd test -- --workers=4 --reporter=dot` | 88 executed, 88 passed, 0 failed, 0 skipped. Four new built-app cases and 84 earlier regressions. |
| `npm.cmd run lint` | Passed, exit 0. |
| `npm.cmd run build` | Passed, exit 0. The 639.42 kB JavaScript bundle retained the existing size warning. `dist/_headers` matched `public/_headers` byte for byte. The output contained no source maps. |
| Read-only production baseline | Netlify returned 301 from HTTP to HTTPS and 200 for the HTTPS HTML with HSTS and shell revalidation. The new headers were absent in the existing production deployment. The weak ETag matched the previous check. The Phase 8 checkpoint and Phase 9 commit had zero GitHub deployment records. |
| Staged diff and targeted secret scan | Passed. Checked staged files and built assets for common credential signatures. |

The local production build passed sign-in, ledger and charts, archives, AI insights, receipt upload, and Excel export with report-only and enforced CSP. The tests mocked the authorized Render API. Chromium blocked inline scripts, an unrelated connection attempt, and page framing. The browser policy allowed the app's microphone and disabled the camera. Actual speech recognition with microphone permission is pending. The initial four-test run exposed that Vite preview sets its own Cache-Control header. The test now checks the Netlify cache rules in the packaged artifact and exercises the other response headers in Chromium. Live Netlify rule processing, authenticated backend integration, and cross-browser behavior remain pending.

## Phase 11 — Secrets and environment variables

| Command or check | Result |
| --- | --- |
| `npm.cmd test -- --workers=4 --reporter=dot` | 90 executed, 90 passed, 0 failed, 0 skipped. Includes two new environment tests and 88 earlier regressions. |
| `npm.cmd run lint` | Passed after excluding generated Playwright output from the lint target and importing the Node process API in the new test. |
| `npm.cmd run build` | Passed, exit 0. The JavaScript and CSS have the same hashed filenames as the Phase 10 build. The bundle retains the existing size warning. |
| Gitleaks 8.30.1, `git --log-opts="--all --full-history -m"` | No matches across the 16 reachable frontend commits at verification. The Windows scanner archive matched its published SHA-256 digest. Reports used full redaction. |
| Gitleaks 8.30.1 working and build files | Zero matches in the source, public assets, browser tests, staged changes and production output. |
| Supplemental redacted pattern scan | Checked 126 unique historical blobs, current source and configuration, and all six production files. Confirmed zero credential matches. The initial generic pattern also matched an HTML password autocomplete setting. Review confirmed those occurrences were UI attributes and the final scan narrowed the assignment pattern. The only environment filename tracked in local history was the public template. No ignored local environment files were present. |

The regression test verifies that Vite includes the approved public URL and excludes the local proxy setting, unrelated injected variables, and settings whose names merely share the approved prefix. The production artifact contained the approved Render endpoint and no matching private credentials or source maps. Scans cover the accessible frontend repository and checked build artifacts. They cannot confirm that external hosting variables, other repositories, or unreachable historical objects contain no secrets.

## Phase 12 — Dependency and third-party security

| Command or check | Result |
| --- | --- |
| Baseline `npm.cmd audit --json` and `npm.cmd audit --omit=dev --json` | The full audit reported ten affected entries, including one critical, five high and four moderate. The production-only audit reported one high entry. |
| `npm.cmd audit fix --package-lock-only --ignore-scripts` | Resolved within existing direct major versions without a forced upgrade. Vite and ESLint floors were raised to their verified versions. |
| `npm.cmd ci` and final `npm.cmd ci --offline --no-audit` | Passed on Windows with Node 26.13.1 and npm 12.2.2. The final clean install restored 210 packages from the reviewed lockfile. |
| Final full and production-only npm audits | Both passed, with zero reported advisories. |
| `npm.cmd test -- --workers=4 --reporter=dot` | 90 executed, 90 passed, 0 failed, 0 skipped. The existing full suite covered the bundled UI, authentication, API integration, charts, receipt, AI and export, and hosting policy. |
| `npm.cmd run lint` and `npm.cmd run build` | Passed. The first lint run picked up files from the temporary browser cache. Moving the tools under the ignored dependency directory resolved it. Vite 8.4.4 built 651 modules, with the existing large-chunk warning on the 638.37 kB bundle. The packaged Netlify header file still matches its source. |
| Staged and production secret checks | Gitleaks found zero matches. The built bundle retained the approved Render URL and contained no matching private credentials. |

All 236 package entries in the final lockfile record HTTPS npm registry URLs and integrity metadata. Optional native dependencies for Linux remain in the lockfile. This phase verified the Windows build and local browser behavior. Netlify's build environment and authenticated live API integration remain release verification items. Registry audits report known advisories at the time of the check. See [npm audit guidance](https://docs.npmjs.com/cli/v11/commands/npm-audit/).

## Phase 13 — UI security and user experience

| Command or check | Result |
| --- | --- |
| `npm.cmd test -- --workers=4 --reporter=dot` | 95 executed, 95 passed, 0 failed, 0 skipped. Five new cases and updates to the endpoint and session-expiry regressions. |
| `npm.cmd run lint` | Passed. |
| `npm.cmd run build` | Passed. Vite built 651 modules. The 641.05 kB JavaScript bundle retained the existing chunk-size warning. The packaged Netlify header rules match the source. |
| Staged and production secret checks | Gitleaks found zero matches. The built bundle retained the approved Render endpoint. |

Coverage includes keyboard category editing, confirmation cancellation and focus, account-wide archive disclosure at 360 px, duplicate delete clicks, a delayed rate-limited deletion, safe error dismissal, session expiry with a confirmation open, password masking, and registration length bounds without truncation. The suite mocked the API. No production writes occurred. Authenticated live integration and cross-browser checks remain release verification items.

## Phase 14 — Automated frontend security testing

| Command or check | Result |
| --- | --- |
| `npm.cmd test -- --workers=4 --reporter=dot` | 98 executed, 98 passed, 0 failed, 0 skipped. Three new workflow cases and stronger production CSP assertions. |
| `npm.cmd test -- --config=playwright.cross-browser.config.mjs --reporter=line` | Three focused Firefox cases executed, three passed, zero failed or skipped. |
| `npm.cmd run lint` and `npm.cmd run build` | Passed. The unchanged runtime source produced the same JavaScript and CSS filenames as Phase 13. The existing 641.05 kB bundle-size warning remains. |
| Staged and build secret checks | Gitleaks found zero matches. The compiled app still uses the approved Render origin. |

### Coverage against the requested scenarios

| Area | Exercised coverage |
| --- | --- |
| XSS, unsafe URLs, and errors | Literal rendering of user, AI, receipt, and archive fields. Safe error notices and export rejection. Enforced CSP rejects inline scripts, connections to unrelated origins and framing. |
| Authentication and account isolation | Registration, login, protected navigation, malformed and expired tokens, 401 session termination, account switching, storage cleanup, and cancellation of delayed receipt responses. Signed-out pages do not render private records. |
| API behavior | 401, 403, validation and service errors, 429 and Retry-After, timeouts, response contracts, duplicate submission guards, and isolation of authenticated cooldowns across accounts. |
| Financial and upload validation | Boundaries for amounts, dates, descriptions and categories. Empty, oversized, malformed, mislabeled and unsupported receipt files are rejected. PNG, JPEG and WebP uploads use the existing multipart field. |
| Feature regressions | Expense create, list, category update, and deletion. Dashboard charts, exact monthly aggregation, archive creation and deletion, AI insight generation, receipt processing, export, and mobile controls. |

The three workflows shared with Firefox cover registration and logout at 375 px, switching accounts while a receipt response is pending, and isolation of the AI cooldown. The production CSP tests in Chromium also verify that the archive confirmation can be opened and canceled with the keyboard. The suite uses synthetic accounts, controlled browser clocks and mocked API responses. No production write or authenticated live integration was performed. Firefox exited during the first sandboxed launch. All three targeted cases passed on retry with approved host permissions. Full Firefox, Safari, and testing on physical mobile devices remain outside this run. [Playwright network mocking](https://playwright.dev/docs/network)

## Phase 15 — Frontend CI/CD security

| Command or check | Result |
| --- | --- |
| GitHub baseline | The public repository API listed zero registered workflows and returned `protected: false` for `main`. No repository settings were changed. |
| Actionlint 1.7.12 and YAML policy checks | Passed. Verified workflow event and token scope, disabled credential persistence, pinned actions, and the root npm and GitHub Actions Dependabot entries. |
| Tool integrity | GitHub reported verified release commit signatures for both pinned actions. The Linux Gitleaks release archive matched the workflow SHA-256 and contained the expected binary. The local Actionlint download also matched its published SHA-256. |
| `npm.cmd ci --offline --ignore-scripts --no-audit` | Passed after a clean installation of 210 locked packages from the local cache. |
| `npm.cmd audit --audit-level=moderate` and production-only audit | Passed. Both reported zero vulnerabilities. |
| `npm.cmd run lint` and `npm.cmd run build` | Passed. The public headers match the build output. The existing 641.05 kB bundle-size warning remains. |
| `npm.cmd test -- --workers=2 --reporter=dot` | 98 executed, 98 passed, 0 failed, 0 skipped. |
| `npm.cmd test -- --config=playwright.cross-browser.config.mjs --workers=1 --reporter=line` | Three executed, three passed, zero failed or skipped. |
| Redacted Gitleaks history, staged and build checks | Passed with zero findings using the same default-rule configuration and suppression policy as the workflow. |

The verification commands ran locally on Windows with Node 26.13.1. The workflow declares Node 24 on a GitHub-hosted Ubuntu runner. Its hosted execution and main-branch required check remain unverified until after the manual push and any separately approved settings change. The browser suites used mocked API responses and made no authenticated production requests. The workflow has no deployment step.

## Phase 16 — Production build verification

| Command or check | Result |
| --- | --- |
| GitHub Actions | [Run 49727711154](https://github.com/gitesh2005/AI-Expense-Tracker-Frontend/actions/runs/49727711154) succeeded for Phase 15. Every reported step in Verify frontend passed. |
| `npm.cmd ci --offline --ignore-scripts --no-audit` | Passed from the reviewed lockfile. Restored 210 packages on Windows with Node 26.13.1 and npm 12.2.2. |
| Lint and two consecutive production builds | Passed with the canonical public Render URL configured. Both builds produced the same six files byte for byte. Vite retained its existing 500 kB chunk warning. |
| `PLAYWRIGHT_USE_DIST=1` and `npm.cmd test -- --workers=4 --reporter=dot` | 98 executed, 98 passed, 0 failed, 0 skipped. The built-app integration tests served the exact `dist` output with report-only and enforced CSP. |
| Default hosting fixture smoke test | Four executed, four passed, zero failed or skipped. The self-contained fixture builds with production mode enabled. |
| Focused Firefox suite | Three executed, three passed, zero failed or skipped. The browser used approved host permissions on this Windows machine. |
| Full and production-only npm audits | Both reported zero vulnerabilities. |
| Artifact inspection and redacted scans | Approved Render endpoint only in the application API client. Same-origin script and stylesheet, exact packaged header rules, no generated source maps, and no matching credential signatures. Gitleaks found zero matches in history, staged files and the candidate. |
| Read-only live Render | The initial requests timed out. On retry health returned 200, all 12 expected CORS preflights returned 200 for the Netlify origin, and an unrelated origin received 403 without an allow-origin header. Ledger, archives and export GETs without credentials returned 401 and `Cache-Control: no-store`. |
| Live Netlify baseline | HTTP redirected to HTTPS. The public HTML, JS and CSS returned 200 with expected content types, HSTS and revalidation. The root ETag matched the baseline. The deployed HTML lacks the candidate's CSP and related headers. GitHub listed zero deployments for Phase 15. Private Netlify history was unavailable. |

The first artifact comparison found that the independently built Playwright fixture emitted a different JavaScript bundle. The release test mode now serves the prebuilt candidate directly, and the default test fixture explicitly builds in production mode. The compiled candidate weighs 641.10 kB before gzip and 196.10 kB after gzip.

| Candidate file | SHA-256 |
| --- | --- |
| `index.html` | `46d5204a39462fd8a31f342f4f1da6c8ba572f918d86d153e6abcfabdc6813f5` |
| `assets/index-B_T7KoHj.js` | `a304c8292afca005003e0472e7368d82a90174fc78bd1589e35f917a7041cf09` |
| `assets/index-2aV2uI2t.css` | `85be7025dd2451321cbfac9c716e6fe604625bc08430f0c9b5999dcabd96c578` |
| `_headers` | `d56cc7931f48faef71c0f5d4d135136cae0a67dc2bee80f551deb985ca60a9ea` |

The end-to-end browser tests used mocked HTTP responses. Live checks sent no credentials and performed no writes. Authenticated release-candidate integration, live authenticated response headers and hosted enforcement of the new policy still require verification. The checks performed locally and on the pre-candidate hosted CI run do not substitute for that release gate.


## Final Phase 2 hosted integration evidence

Exact checkpoint `a04048e91abd30e380b39817242fed07b40a1e8f` passed every step of the hosted frontend workflow, including dependency and secret scans, lint, Chromium, focused Firefox, package headers and the build. [GitHub Actions](https://github.com/gitesh2005/AI-Expense-Tracker-Frontend/actions/runs/50028977916)

The published staging JavaScript matched the tested SHA-256 `fafc36569475d9a28a9de40ecef8a4b29121cf6c1c04c24348f84236d57f7e81`. The saved logs record eight passing browser checkpoints and one separate passing API checkpoint against the isolated staging stack. Coverage included CSP, CORS, no-store, sign-in, tab-scoped sessions, actual server expiry, two-account isolation, exact amounts, expense and archive workflows, XLSX export, rate-limit headers, idempotent manual-create replay, and safe receipt fallback without a write. [Staging Netlify deploy](https://app.netlify.com/projects/ai-expense-tracker-staging/deploys/6b23b38e13a39b0259ae081c)

The hosted run used Chromium and synthetic data. The December 18 review preserved existing evidence without repeating the run. Live Groq success, alert delivery and retention, and rollback remain outside that evidence.

## Final Phase 3 local verification

- `npm.cmd run lint` passed. The Vite production and isolated staging builds succeeded. Both generated auth-only proxy destinations matched the intended deployment.
- `npm.cmd test -- --workers=3 --reporter=dot` passed all 106 Chromium tests. `npm.cmd test -- --config=playwright.cross-browser.config.mjs --workers=1 --reporter=dot` passed all three Firefox workflow tests.
- The local tests exercise neutral registration, renewal at the short staging access lifetime, a lost refresh response, reload, concurrent protected actions, inactivity, invalid refresh, sign-out and the existing expense workflows. The managed-session browser tests use controlled API responses.
- Hosted CI passed all steps for the exact frontend code commit. Synthetic Chromium verified the deployed asset, staging CSP, equal registration responses, protected ledger and exact CORS, cookie flags and no-store, real renewal, persistence through reload and server-side logout revocation before bearer expiry. Existing expense workflows were covered by the saved staging evidence and the current regression suite. Mandatory production release blockers remain pending: live Groq functionality with an isolated staging credential, alert delivery and log retention, and rollback across two known-good staging versions.
- Redacted Gitleaks scans of the staged patch and both compiled artifacts found no leaks.
[Hosted frontend CI](https://github.com/gitesh2005/AI-Expense-Tracker-Frontend/actions/runs/50241925625) · [Netlify staging record](https://app.netlify.com/projects/ai-expense-tracker-staging/deploys/6b24d640de89debed8bc468e)

## Final Phase 4 manual-create checkpoint

Lint and the Vite production and staging builds passed. The targeted Playwright API integration spec passed all 26 Chromium cases. The new test simulates a commit followed by a lost network response, verifies the explicit retry uses the same key and displays one row, then confirms a new successful submission uses a new key. The test uses mocked API responses. Hosted verification of the new frontend wiring remains pending.

### Phase 4 receipt and ledger verification

All 109 Chromium and three focused Firefox tests passed, along with lint and both builds. Coverage includes preview and discard without writing, explicit edited save, duplicate submission, session switching, safe rendering, exact decimal preference, and loading older expenses without changing authoritative totals. Frontend tests used controlled API responses. No hosted application requests or production writes were made.

### Phase 4 hosted evidence

The exact CI run passed. Chromium matched the staged JavaScript hash, authenticated against Render, verified a synthetic receipt preview and discard, then used real keyed writes to check recovery after a lost response. The authoritative amount and ledger count stayed correct across pages on 1,001 synthetic expenses. The backend confirmed exact archive and XLSX totals. Live receipt extraction returned its safe fallback because a Groq key was unavailable.
