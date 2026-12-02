/** Public tunnel state. Credentials and process configuration stay in main. */
export type RemoteTunnelState =
  | 'disabled'
  | 'unavailable'
  | 'authorizing'
  | 'connecting'
  | 'checking'
  | 'ready'
  | 'reconnecting'
  | 'waitingPreviousInstance'
  | 'expired'
  | 'error';

export type RemoteTunnelStatus = {
  tunnelState: RemoteTunnelState;
  publicUrl?: string;
  tunnelErrorCode?: string;
  leaseExpiresAt?: string;
};
