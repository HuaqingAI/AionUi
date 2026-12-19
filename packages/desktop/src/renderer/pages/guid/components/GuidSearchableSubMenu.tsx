/**
 * @license
 * Copyright 2026 AionUi (aionui.com)
 * SPDX-License-Identifier: Apache-2.0
 */

import { Button, Dropdown, Menu } from '@arco-design/web-react';
import { Right } from '@icon-park/react';
import React, { useCallback, useId, useRef, useState } from 'react';

type GuidSearchableSubMenuProps = {
  title: React.ReactNode;
  children: React.ReactNode;
  position?: 'lt' | 'rt';
  popupStyle?: React.CSSProperties;
  onSelect?: () => void;
};

/** A hover submenu that stays open while its search or other controls have focus. */
const GuidSearchableSubMenu: React.FC<GuidSearchableSubMenuProps> = ({
  title,
  children,
  position = 'rt',
  popupStyle,
  onSelect,
}) => {
  const [popupVisible, setPopupVisible] = useState(false);
  const focusWithinRef = useRef(false);
  const pointerWithinRef = useRef(false);
  const menuId = useId();

  const closePopup = useCallback(() => {
    focusWithinRef.current = false;
    pointerWithinRef.current = false;
    setPopupVisible(false);
  }, []);

  return (
    <Dropdown
      trigger='hover'
      popupVisible={popupVisible}
      onVisibleChange={(visible) => {
        // Check the live ref so a previously queued hover close cannot interrupt typing.
        if (!visible && focusWithinRef.current) return;
        setPopupVisible(visible);
      }}
      triggerProps={{
        position,
        autoFitPosition: true,
        autoAlignPopupMinWidth: true,
        showArrow: true,
        mouseEnterDelay: 50,
        mouseLeaveDelay: 50,
        popupStyle,
        onClickOutside: closePopup,
      }}
      droplist={
        <Menu
          id={menuId}
          onMouseEnter={() => {
            pointerWithinRef.current = true;
          }}
          onMouseLeave={() => {
            pointerWithinRef.current = false;
          }}
          onFocusCapture={() => {
            focusWithinRef.current = true;
            setPopupVisible(true);
          }}
          onBlurCapture={(event) => {
            if (event.currentTarget.contains(event.relatedTarget)) return;
            focusWithinRef.current = false;
            if (!pointerWithinRef.current) setPopupVisible(false);
          }}
          onClickMenuItem={() => {
            closePopup();
            onSelect?.();
          }}
        >
          {children}
        </Menu>
      }
    >
      <Button
        type='text'
        className='!h-36px !w-full !border-none !rounded-4px !px-12px !py-0 !text-t-primary !font-normal [&_.arco-btn-content]:w-full'
        aria-haspopup='menu'
        aria-expanded={popupVisible}
        aria-controls={menuId}
        onClick={() => setPopupVisible(true)}
        onMouseEnter={() => {
          pointerWithinRef.current = true;
        }}
        onMouseLeave={() => {
          pointerWithinRef.current = false;
        }}
      >
        <span className='flex items-center gap-8px w-full min-w-0'>
          <span className='min-w-0 flex-1 text-left'>{title}</span>
          <span aria-hidden='true' className='flex shrink-0'>
            <Right theme='outline' size='12' fill='currentColor' />
          </span>
        </span>
      </Button>
    </Dropdown>
  );
};

export default GuidSearchableSubMenu;
