/**
 * Repair types shared between server and client (Part D / D5).
 */

export type RepairKind = 'retry' | 'replay' | 'skip' | 'resolve';

/**
 * How a conflict is settled. A conflict is only ever closed by an explicit
 * decision - there is no silent "last writer wins".
 */
export type ConflictDecision = 'accept_source' | 'keep_destination';

export interface RepairContext {
  organizationId: string;
  actorUserId: string;
  /** True when the actor holds `issue.repair.destructive`. */
  mayRepairDestructively: boolean;
  requestId: string | null;
  ipAddress: string | null;
}

export interface RepairResult {
  attemptId: string;
  status: 'succeeded' | 'failed' | 'rejected';
  message: string;
  runId: string | null;
}

export interface ConflictResolutionResult extends RepairResult {
  decision: ConflictDecision;
  /** True only when a destination write was actually confirmed. */
  wroteToDestination: boolean;
}