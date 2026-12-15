# Frontend security

## Authentication and browser storage

Spring Boot issues the bearer access token and verifies its signature, expiry and permissions. The frontend checks token shape and expiration before restoring a session or sending an authenticated request. Decoded claims are used for expiry and account display only. Login and registration send credentials in the JSON request body to the approved API.

The frontend keeps one active session in memory and stores only the raw access token in `sessionStorage` to preserve reloads in the same tab. It removes the old persistent `localStorage` entry without restoring its contents. This requires a fresh sign-in for users with only a legacy session. When tab storage is unavailable, sign-in works in memory until reload.

| Approach | Trade-off |
| --- | --- |
| `localStorage` | Persists across browser restarts and shares values among same-origin tabs. Scripts in the origin can read it. The app no longer uses it for authentication. |
| `sessionStorage` | Preserves reloads and typically isolates independently opened tabs. Same-origin scripts can read it, and a child tab with an opener can initially receive a copy. Browser session restoration can also retain the tab and its storage. [MDN sessionStorage](https://developer.mozilla.org/en-US/docs/Web/API/Window/sessionStorage) |
| Memory | Minimizes storage lifetime and signs the user out on a full reload. Code executing within the origin can still use an active session. |
| HttpOnly cookie | Prevents scripts from reading the cookie value. It requires a backend session contract and CSRF protection. Code executing within the origin can still perform actions through the browser session. [OWASP storage guidance](https://cheatsheetseries.owasp.org/cheatsheets/HTML5_Security_Cheat_Sheet.html#local-storage) |

The frontend removes its tab token when the session expires, the API rejects the current bearer token, or the user signs out. Ending a session cancels its pending requests and unmounts its dashboard, including expense lists, archives, AI suggestions, draft inputs and microphone state. This does not revoke a server-issued token. Separately opened authenticated tabs have their own sessions.

## Rendering and secrets

- Render descriptions, profile values, receipt results, summaries and other external text as React text. Keep URLs and CSS class names under application control.
- Keep passwords, tokens and financial records out of routes, query parameters, console output, analytics, persistent browser storage and shared test fixtures. Use mock credentials in tests.
- Treat all client-side build variables as public. Keep signing keys, database credentials and AI provider keys in backend secret storage.

## Reporting a vulnerability

Report security issues privately to the repository maintainer. Use GitHub's private vulnerability reporting feature if enabled. Provide affected versions and impact, and remove credentials, private records and tokens from supporting material.
