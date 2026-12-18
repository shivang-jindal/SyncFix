# Reconciliation and pattern repair

`GET /api/v1/:organizationId/issues/reconciliation` groups every open or
retrying issue by **(sync job, issue type, error code)** and suggests the repair
each pattern deserves. `POST /api/v1/:organizationId/issues/reconciliation/repair`
carries the safe ones out. Both are tenant scoped; the POST requires the
`issue.repair` permission.

## What a pattern shows

- `count`, `severityMix`, `oldestFirstSeenAt`, `newestLastSeenAt`
- `retryableCount` - issues whose destination write is idempotent
- `staleCount` - issues whose **record synced after the issue was last seen**
- `recordsAffected` - distinct record keys
- every issue with its record status and whether it synced later

## How the suggestion is chosen

The rules are in `suggestRepair` and only use stored facts:

| Condition | Suggestion | Safe? |
| --- | --- | --- |
| `schema_drift` | Acknowledge reviewed drift | Yes - closes the finding, a new one opens on new drift |
| `conflict` | Review each conflict | No - needs accept-source or keep-destination per record |
| `mapping_missing`, `transform_failed`, `validation_failed` | Fix the field mapping | No - a retry fails the same way |
| source/destination auth failure | Fix the connection credential | No - rotate and test first |
| every issue stale | Resolve stale issues | Yes - the record already synced later |
| all retryable, one record each, repeated | Replay from source | Yes - fetches the current value instead of a stale payload |
| all retryable, one record each | Retry idempotent writes | Yes |
| anything else | Repair manually | No |

A suggestion is a recommendation. Nothing changes until someone clicks.

## What a bulk repair actually does

- The server **recomputes** the pattern from the database and re-checks every
  issue; the browser only names the pattern.
- `resolve_stale` resolves an issue only when its record's `last_synced_at` is
  after the issue's `last_seen_at`. Others are skipped with that reason.
- `acknowledge_drift` goes through the normal drift repair, so each issue gets a
  repair attempt, an audit event and the standard resolution reason.
- `retry` / `replay` re-run the sync engine per issue, so a click is capped at
  **5** retries. Every attempt is recorded individually and the cap is reported
  for the rest.
- The outcome lists per issue what happened (`succeeded`, `failed`, `skipped`
  with a reason) and writes one `reconciliation.bulk_repair` audit event.

Nothing is resolved because it "looks" fixed: an issue leaves the queue only
through a recorded repair, an acknowledged drift or a stale resolve with proof
that the record synced later.
