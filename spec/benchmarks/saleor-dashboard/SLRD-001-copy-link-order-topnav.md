---
id: SLRD-001
target-repo: PegasisForever/saleor-dashboard
upstream-repo: saleor/saleor-dashboard
target-branch: main
target-commit-sha: 45b5cef8f4ddd1d99d7a2a497bb055d6bb3f2634
---

# feat(orders): copy-link button in order details TopNav

Add a copy-link button to the order details TopNav (next to the existing metadata button) so users can grab a shareable URL to this order without leaving the page. Show feedback when the link is copied. Use the existing clipboard hook and copy-icon component — don't roll new ones.
