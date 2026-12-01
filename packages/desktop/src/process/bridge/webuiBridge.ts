/**
 * @license
 * Copyright 2025 AionUi (aionui.com)
 * SPDX-License-Identifier: Apache-2.0
 */

import { ipcBridge } from '@/common';
import {
  createDesktopWebUIPairingCode,
  getDesktopWebUIIdentity,
  getDesktopWebUIStatus,
  persistDesktopWebUIEnabled,
  startDesktopWebUI,
  stopDesktopWebUI,
  suspendDesktopWebUI,
} from '@process/utils/webuiConfig';

/** Register lifecycle and pairing operations available only to the desktop. */
export function initWebuiBridge(): void {
  ipcBridge.webui.getStatus.provider(async () => {
    const identity = await getDesktopWebUIIdentity();
    return { ...getDesktopWebUIStatus(), adminUsername: identity?.username ?? '' };
  });

  ipcBridge.webui.start.provider(async (params) => {
    try {
      const handle = await startDesktopWebUI({ port: params?.port, allowRemote: params?.allowRemote });
      await persistDesktopWebUIEnabled(true);
      return handle;
    } catch (error) {
      await suspendDesktopWebUI();
      await persistDesktopWebUIEnabled(false).catch((): void => {});
      throw error;
    }
  });

  ipcBridge.webui.stop.provider(async () => {
    await stopDesktopWebUI();
    await persistDesktopWebUIEnabled(false);
  });

  ipcBridge.webui.generatePairingCode.provider(createDesktopWebUIPairingCode);
}
