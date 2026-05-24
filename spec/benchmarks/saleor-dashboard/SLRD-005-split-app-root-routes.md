---
id: SLRD-005
target-repo: PegasisForever/saleor-dashboard
upstream-repo: saleor/saleor-dashboard
target-branch: main
target-commit-sha: 45b5cef8f4ddd1d99d7a2a497bb055d6bb3f2634
---

# refactor(app): split src/index.tsx into bootstrap, providers, routes

`src/index.tsx` is doing three jobs in one file — app bootstrap (GTM, theme migration, `createRoot`), a 15-deep provider pyramid, and a 30+ `SectionRoute` switch — and every change to one of them touches the others. Pull the provider tree into its own component, group the routes by permission domain (catalog, orders, customers, configuration, etc.) into peer files, keep `index.tsx` to bootstrap + `<App />`. No behavior change: every URL still resolves to the same lazy chunk with the same `SectionRoute` permission gates, legacy redirects stay, StrictMode toggle stays, error boundary stays.
