# Conflict resolution

A conflict means the source and the destination both changed for one record. A
job's conflict policy decides the automatic behaviour (`source_wins`,
`destination_wins`, `latest_timestamp`, or `manual_review`). Under
`manual_review` nothing is written and a `conflict` issue is opened with the
source and destination versions and whether the source hash changed.

## Settling a conflict by hand

Open the issue and use the **Conflict resolution** panel. There are exactly two
decisions, and both are real:

### Accept source value

Runs the record again with an explicit source-wins override
(`conflictOverride = 'source_wins'`). This matters because the stored hash may
already match the source - a normal run would consider the record unchanged.
The override forces the normal, idempotent destination upsert:

- success (write confirmed, no failures): the issue is resolved and the
  attempt is recorded as `retry / succeeded`;
- failure: the attempt is recorded as `retry / failed` with the destination's
  error, and the issue goes back to `open`.

### Keep destination value

Writes nothing. The linked `sync_records` row is marked `skipped` so an
unchanged source does not immediately reopen the same conflict, the issue is
resolved with the note, and the attempt is recorded as `resolve / succeeded`.
If the source changes again, a new conflict is raised - that is intentional.

## API

`POST /api/v1/:organizationId/issues/:issueId/conflict`

```json
{ "decision": "accept_source" | "keep_destination", "note": "optional, max 500" }
```

Requires `issue.repair`. The response extends the normal repair result with
`decision` and `wroteToDestination`, so the UI never has to infer whether a
write happened.
