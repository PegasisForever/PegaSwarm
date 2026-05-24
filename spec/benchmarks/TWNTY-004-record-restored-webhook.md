---
id: TWNTY-004
target-repo: PegasisForever/twenty
upstream-repo: twentyhq/twenty
target-branch: main
target-commit-sha: 85d649e831bd3b4f498195cb6a3a4faaff7d5541
---

# feat(server): record.restored webhook event

Add a `record.restored` webhook event that fires when a soft-deleted record is restored from trash. Right now `created`/`updated`/`deleted` fire but restore is silent, and a customer's Zapier flow is de-syncing because of it. Same payload shape and delivery contract as the existing record events.
