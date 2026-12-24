/**
 * @license
 * Copyright 2026 AionUi (aionui.com)
 * SPDX-License-Identifier: Apache-2.0
 */

import { ipcBridge } from '@/common';
import type { ConnectorCatalogItem } from '@/common/types/agent/connector';
import { Connection } from '@icon-park/react';
import React, { useEffect, useState } from 'react';

const iconCache = new Map<string, string>();
const iconRequests = new Map<string, Promise<string | null>>();

const loadConnectorIcon = (id: string): Promise<string | null> => {
  if (iconCache.has(id)) return Promise.resolve(iconCache.get(id) ?? null);
  const pending = iconRequests.get(id);
  if (pending) return pending;
  const request = ipcBridge.connectors.icon
    .invoke({ id })
    .then((response): string | null => {
      const dataUrl = response.dataUrl ?? null;
      if (dataUrl) iconCache.set(id, dataUrl);
      return dataUrl;
    })
    .catch((): null => null)
    .finally((): void => {
      iconRequests.delete(id);
    });
  iconRequests.set(id, request);
  return request;
};

/** Load connector icons when visible and share cached results across connector pages. */
const ConnectorIcon: React.FC<{ item: ConnectorCatalogItem; size?: number }> = ({ item, size = 42 }) => {
  const [container, setContainer] = useState<HTMLDivElement | null>(null);
  const [result, setResult] = useState<{ item: ConnectorCatalogItem; src: string | null }>();
  const src = result?.item === item ? result.src : iconCache.get(item.id);

  useEffect(() => {
    if (!item.hasIcon || src !== undefined) return;
    let cancelled = false;
    const load = () => {
      void loadConnectorIcon(item.id).then((dataUrl) => {
        if (!cancelled) setResult({ item, src: dataUrl });
      });
    };
    if (!container || typeof IntersectionObserver === 'undefined') {
      load();
      return () => {
        cancelled = true;
      };
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          observer.disconnect();
          load();
        }
      },
      { rootMargin: '200px' }
    );
    observer.observe(container);
    return () => {
      cancelled = true;
      observer.disconnect();
    };
  }, [container, item, src]);

  return (
    <div
      ref={setContainer}
      className='bg-fill-2 flex items-center justify-center shrink-0'
      style={{ width: size, height: size, borderRadius: (size * 10) / 42 }}
    >
      {src ? (
        <img
          src={src}
          alt=''
          loading='lazy'
          decoding='async'
          className='object-contain'
          style={{ width: (size * 28) / 42, height: (size * 28) / 42 }}
          onError={() => {
            iconCache.delete(item.id);
            setResult({ item, src: null });
          }}
        />
      ) : (
        <Connection theme='outline' size={(size * 24) / 42} className='text-t-secondary' />
      )}
    </div>
  );
};

export default ConnectorIcon;
