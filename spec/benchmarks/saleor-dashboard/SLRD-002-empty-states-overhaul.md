---
id: SLRD-002
target-repo: PegasisForever/saleor-dashboard
upstream-repo: saleor/saleor-dashboard
target-branch: main
target-commit-sha: 45b5cef8f4ddd1d99d7a2a497bb055d6bb3f2634
---

# feat(ui): empty states overhaul across list pages

Our empty states are inconsistent — some lists show nothing, some show a one-liner, extensions has its own `EmptyListState`, and search-no-results has a third treatment in `ResponsiveTable`. First impression on a fresh workspace is a wall of blank datagrids and people don't know what to do next. @anna mocked something up in Figma for the orders empty state, ping her for the link.
