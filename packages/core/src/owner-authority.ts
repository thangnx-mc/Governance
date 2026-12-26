/**
 * Public read-only / fail-closed Owner approval channel contract (Section 3 & 5).
 * Phase 0 exports NO token-minting class or public issueAuthorization() API.
 * Until a genuine authenticated Owner interaction channel (Phase 1/3/4 UI/CLI)
 * is wired into GovernanceCoreHost, sensitive operations fail closed via
 * DisabledOwnerApprovalChannel.
 */

export type OwnerActionScope =
  | 'VALIDATION_PROFILE_REGISTER'
  | 'VALIDATION_PROFILE_UPDATE'
  | 'LOCK_ADMIN_RELEASE'
  | 'OWNER_CEILING_UPDATE'
  | 'KILL_SWITCH_UPDATE';

export interface OwnerAuthorizationToken {
  readonly tokenId: string;
  readonly channelId: string;
  readonly scope: OwnerActionScope;
  readonly targetId: string;
  readonly sessionId?: string;
  readonly issuedAtUtc: string;
  readonly expiresAtUtc: string;
  readonly executionContext: false;
  readonly signatureHex: string;
}

export interface OwnerApprovalVerificationRequest {
  scope: OwnerActionScope;
  targetId: string;
  sessionId?: string;
  nowMs?: number;
}

export interface OwnerApprovalChannel {
  readonly channelId: string;
  verify(token: unknown, expected: OwnerApprovalVerificationRequest): number;
  consume(tokenId: string, expiresAtMs: number, nowMs?: number): void;
  shutdown(): void;
}

export class DisabledOwnerApprovalChannel implements OwnerApprovalChannel {
  readonly channelId = 'disabled-phase0-channel';

  verify(_token: unknown, _expected: OwnerApprovalVerificationRequest): number {
    throw new Error('OWNER_APPROVAL_CHANNEL_NOT_CONFIGURED: sensitive operation disabled fail-closed in Phase 0');
  }

  consume(_tokenId: string, _expiresAtMs: number, _nowMs?: number): void {
    throw new Error('OWNER_APPROVAL_CHANNEL_NOT_CONFIGURED: sensitive operation disabled fail-closed in Phase 0');
  }

  shutdown(): void {
    /* no-op */
  }
}
