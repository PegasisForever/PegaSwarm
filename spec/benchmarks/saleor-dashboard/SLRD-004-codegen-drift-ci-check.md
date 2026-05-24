---
id: SLRD-004
target-repo: PegasisForever/saleor-dashboard
upstream-repo: saleor/saleor-dashboard
target-branch: main
target-commit-sha: 45b5cef8f4ddd1d99d7a2a497bb055d6bb3f2634
---

# chore(ci): fail PRs when generated GraphQL artifacts are stale

Add a CI check that runs `pnpm run generate` and fails if any `src/graphql/*.generated.ts` file would change — someone keeps bumping schema or editing a query and forgetting to re-run codegen, then the next person to `pnpm install` gets confused diffs. Should cover both main and staging codegen configs. No new tooling if we can avoid it.
