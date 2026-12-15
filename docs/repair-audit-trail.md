# Repair audit trail

Every repair action in SyncFix is a `repair_attempts` row: who did it, what
action it was, when it started and finished, and what actually happened. The
activity view turns that into an organization-wide history instead of something
you can only see one issue at a time.

## What is recorded

| Action | Written by |
| --- | --- |
| `retry` | Retrying a record, or accepting the source value on a conflict |
| `skip` | Skipping an issue with a reason |
| `resolve` | Resolving an issue, acknowledging drift, or keeping the destination value |

Each attempt has one of four outcomes:

- `started` - still running (or the process stopped before finishing),
- `succeeded` - the repair completed and the issue was closed,
- `failed` - the repair ran but did not clear the failure; the issue stays open,
- `rejected` - the repair was refused before doing anything (for example a
  retry on a non-idempotent destination write).

Rejected attempts are deliberately kept. A blocked repair is evidence: it shows
what was attempted, by whom, and why SyncFix refused.

## The view

**Issues → Repair activity** shows the trail newest first with filters for
action and outcome, a page through the full history, and **Open issue** on every
row. Actor names come from the membership user; system-initiated attempts (for
example a scheduled retry) show as **System** and have no user attached.

## API

`GET /api/v1/:organizationId/issues/repair-activity`

Query: `page`, `pageSize`, `action` (`all|retry|skip|resolve`), `status`
(`all|started|succeeded|failed|rejected`), `syncJobId`.

The same attempts also appear on the issue detail (`repairAttempts`), so the two
views can never disagree.
