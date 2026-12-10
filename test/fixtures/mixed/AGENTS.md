# Service notes

- Use Node 18 for local work.
- Shared helpers live in `src/old-helpers.ts`.
- Deploys go through the staging cluster. <!-- lomet: expires 2026-11-23 -->

<!-- lomet: verified 2026-08-23 -->
- The public API allows 600 requests per minute.
- The worker is built with Go 1.25.
