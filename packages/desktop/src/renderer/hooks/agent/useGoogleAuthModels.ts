/**
 * @license
 * Copyright 2025 AionUi (aionui.com)
 * SPDX-License-Identifier: Apache-2.0
 */

export interface GoogleAuthModelResult {
  isGoogleAuth: boolean;
  subscriptionStatus?: {
    isSubscriber: boolean;
    tier?: string;
    lastChecked: number;
    message?: string;
  };
}

// Google CLI authorization is disabled on both desktop and WebUI.
export const useGoogleAuthModels = (): GoogleAuthModelResult => ({
  isGoogleAuth: false,
  subscriptionStatus: undefined,
});
