---
id: TWNTY-005
target-repo: PegasisForever/twenty
upstream-repo: twentyhq/twenty
target-branch: main
target-commit-sha: 85d649e831bd3b4f498195cb6a3a4faaff7d5541
---

# refactor(front): split SettingsRoutes.tsx by domain

`packages/twenty-front/src/modules/app/components/SettingsRoutes.tsx` is a 964-line god-file — split it into domain-scoped route modules grouped by Account, Workspace, Data Model, Developers, Integrations, Billing, etc. No behavior change for users: every URL still resolves to the same component with the same permission gates and the same lazy-loading boundary. Tests stay green.
