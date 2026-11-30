# StockFlow Cloud - documentation package

The handover set for StockFlow Cloud, written after Stage 11 (14 Nov 2026,
commit after `a2eeaee`). There are 19 short sections. Each one says what you
need to know and links to the detailed document that was checked against the
code.

A single Word file with all 19 sections is in this folder:
`StockFlow-Cloud-Documentation.docx`. It is generated from these files by
`scripts/build-docs-package.py`.

| # | Section | For |
|---|---|---|
| 1 | [Executive summary](01-executive-summary.md) | owner, investors |
| 2 | [Product and modules](02-product-and-modules.md) | owner, sales, support |
| 3 | [Architecture](03-architecture.md) | developers |
| 4 | [Multi-tenancy and data isolation](04-multi-tenancy.md) | developers, security review |
| 5 | [Database and migrations](05-database-and-migrations.md) | developers |
| 6 | [API reference](06-api-reference.md) | developers, integrators |
| 7 | [Inventory ledger and stock engine](07-inventory-ledger.md) | developers, power users |
| 8 | [Integrations](08-integrations.md) | owner, developers, support |
| 9 | [Billing, plans and Owner Control Centre](09-billing-and-owner-control.md) | owner, StockFlow team |
| 10 | [Roles and permissions](10-roles-and-permissions.md) | customer admins, support |
| 11 | [Security](11-security.md) | developers, security review |
| 12 | [Background jobs and the worker](12-background-jobs-and-worker.md) | developers, operations |
| 13 | [Deployment and environments](13-deployment-and-environments.md) | operations |
| 14 | [Backup, restore and rollback](14-backup-restore-rollback.md) | operations |
| 15 | [Monitoring and incident runbook](15-monitoring-and-incident-runbook.md) | operations, support |
| 16 | [Testing and QA results](16-testing-and-qa.md) | developers |
| 17 | [User guides](17-user-guides.md) | customers, support |
| 18 | [Known limits and roadmap](18-known-limits-and-roadmap.md) | owner, developers |
| 19 | [Go-live checklist and credentials](19-go-live-checklist.md) | owner |

**Suggested reading order.**

- **Owner:** 1, 2, 9, 18, 19.
- **New developer:** 3, 4, 7, 5, 6, 16.
- **Operations:** 13, 12, 14, 15.

Stage history is in `CHANGELOG.md` and `docs/audit/stage-0` to `stage-11`.
