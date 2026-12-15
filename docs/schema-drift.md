# Schema drift detection

SyncFix compares every fetched page against the source fields it already knows
for that entity. A field it has never seen is **never dropped silently**: the
run records a `schema_drift` issue with the field names, the job, the run and a
redacted payload.

## Where drift appears

- **Sync jobs** - the job row shows `Schema drift: field_a, field_b` for the
  latest open finding (the summary reads the stored issue, not a live probe).
- **Issues → Schema drift** - the drift view lists every finding with:
  - the unknown field names as chips,
  - severity, status, first/last seen and sighting count,
  - the job that produced it,
  - **View issue**, which opens the shared issue detail, and
  - **Acknowledge**, which resolves the finding with an optional note.

## Acknowledging is not hiding

`POST /api/v1/:organizationId/issues/:issueId/acknowledge` requires
`issue.repair`. It records a repair attempt (`action = resolve`,
`status = succeeded`), resolves the issue with the note, and writes the normal
audit event. If the source returns unknown fields again, the engine records a
fresh issue - acknowledgement only closes the finding a human already reviewed.

## API

| Endpoint | Purpose |
| --- | --- |
| `GET /api/v1/:organizationId/issues/drift?status=open\|all` | Paginated findings; `open` is the default |
| `POST /api/v1/:organizationId/issues/:issueId/acknowledge` | Close one reviewed finding |

The `unknownFields` list is read back from the redacted payload with a shape
check, so an older finding without a stored list renders as "no field names
stored" instead of crashing the dashboard.
