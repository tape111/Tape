import React, {
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { createPortal } from 'react-dom';
import { useOverlayLayer } from '../utils/overlay-stack';

export interface ContextMenuItem {
  id: string;
  label: string;
  icon?: React.ReactNode;
  shortcut?: string;
  danger?: boolean;
  disabled?: boolean;
  onSelect: () => void;
}

export interface ContextMenuGroup {
  items: ContextMenuItem[];
}

export interface ContextMenuProps {
  open: boolean;
  x: number;
  y: number;
  groups: ContextMenuGroup[];
  ariaLabel?: string;
  onClose: () => void;
}

interface IndexedItem {
  item: ContextMenuItem;
  index: number;
}

interface IndexedGroup {
  items: IndexedItem[];
}

const VIEWPORT_MARGIN = 8;

/**
 * Floating command menu for right-click / overflow actions.
 *
 * Position is viewport-clamped in a layout effect (so it never paints clipped),
 * keyboard navigation stays on the menu container via `aria-activedescendant`
 * and the overlay stack owns Escape/focus restoration.
 */
export const ContextMenu: React.FC<ContextMenuProps> = ({
  open,
  x,
  y,
  groups,
  ariaLabel,
  onClose,
}) => {
  const menuRef = useRef<HTMLDivElement>(null);
  const idPrefix = useId();
  const [activeIndex, setActiveIndex] = useState(-1);

  useOverlayLayer(open, 140, onClose, menuRef);

  const indexedGroups = useMemo<IndexedGroup[]>(() => {
    let cursor = 0;
    return groups
      .map((group) => ({
        items: group.items.map((item) => ({ item, index: cursor++ })),
      }))
      .filter((group) => group.items.length > 0);
  }, [groups]);

  const indexedItems = useMemo(
    () => indexedGroups.flatMap((group) => group.items),
    [indexedGroups],
  );

  const enabledIndexes = useMemo(
    () => indexedItems.filter((entry) => !entry.item.disabled).map((entry) => entry.index),
    [indexedItems],
  );

  const itemDomId = (index: number): string => `${idPrefix}-ctx-item-${index}`;

  // Keep the highlight valid as items become disabled or groups change.
  useEffect(() => {
    if (!open) {
      setActiveIndex(-1);
      return;
    }
    setActiveIndex((current) =>
      enabledIndexes.includes(current) ? current : enabledIndexes[0] ?? -1,
    );
  }, [open, enabledIndexes]);

  // Clamp the floating panel inside the viewport before the first paint.
  useLayoutEffect(() => {
    if (!open) return;
    const node = menuRef.current;
    if (!node) return;

    const viewportWidth = window.innerWidth || document.documentElement.clientWidth;
    const viewportHeight = window.innerHeight || document.documentElement.clientHeight;
    const rect = node.getBoundingClientRect();
    const width = rect.width || node.offsetWidth;
    const height = rect.height || node.offsetHeight;
    const safeX = Number.isFinite(x) ? x : VIEWPORT_MARGIN;
    const safeY = Number.isFinite(y) ? y : VIEWPORT_MARGIN;
    const maxLeft = Math.max(VIEWPORT_MARGIN, viewportWidth - width - VIEWPORT_MARGIN);
    const maxTop = Math.max(VIEWPORT_MARGIN, viewportHeight - height - VIEWPORT_MARGIN);
    const left = Math.min(Math.max(safeX, VIEWPORT_MARGIN), maxLeft);
    const top = Math.min(Math.max(safeY, VIEWPORT_MARGIN), maxTop);

    node.style.left = `${Math.round(left)}px`;
    node.style.top = `${Math.round(top)}px`;
  }, [open, x, y, indexedGroups]);

  useLayoutEffect(() => {
    if (!open) return;
    menuRef.current?.focus({ preventScroll: true });
  }, [open]);

  // Any click outside, right-click elsewhere, scroll or resize dismisses the menu.
  useEffect(() => {
    if (!open) return;
    const handleOutside = (event: Event) => {
      const target = event.target;
      if (target instanceof Node && menuRef.current?.contains(target)) return;
      onClose();
    };
    document.addEventListener('pointerdown', handleOutside, true);
    document.addEventListener('contextmenu', handleOutside, true);
    window.addEventListener('scroll', handleOutside, true);
    window.addEventListener('resize', handleOutside);
    return () => {
      document.removeEventListener('pointerdown', handleOutside, true);
      document.removeEventListener('contextmenu', handleOutside, true);
      window.removeEventListener('scroll', handleOutside, true);
      window.removeEventListener('resize', handleOutside);
    };
  }, [open, onClose]);

  const selectItem = (item: ContextMenuItem) => {
    if (item.disabled) return;
    onClose();
    item.onSelect();
  };

  const moveActive = (direction: 1 | -1) => {
    if (enabledIndexes.length === 0) return;
    const currentPosition = enabledIndexes.indexOf(activeIndex);
    if (currentPosition === -1) {
      const fallback =
        direction === 1 ? enabledIndexes[0] : enabledIndexes[enabledIndexes.length - 1];
      setActiveIndex(fallback);
      return;
    }
    const nextPosition =
      (currentPosition + direction + enabledIndexes.length) % enabledIndexes.length;
    setActiveIndex(enabledIndexes[nextPosition]);
  };

  const handleKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.nativeEvent.isComposing) return;

    switch (event.key) {
      case 'ArrowDown':
        event.preventDefault();
        event.stopPropagation();
        moveActive(1);
        break;
      case 'ArrowUp':
        event.preventDefault();
        event.stopPropagation();
        moveActive(-1);
        break;
      case 'Home':
        event.preventDefault();
        event.stopPropagation();
        if (enabledIndexes.length > 0) setActiveIndex(enabledIndexes[0]);
        break;
      case 'End':
        event.preventDefault();
        event.stopPropagation();
        if (enabledIndexes.length > 0) {
          setActiveIndex(enabledIndexes[enabledIndexes.length - 1]);
        }
        break;
      case 'Enter':
      case ' ': {
        event.preventDefault();
        event.stopPropagation();
        const activeEntry = indexedItems.find((entry) => entry.index === activeIndex);
        if (activeEntry) selectItem(activeEntry.item);
        break;
      }
      case 'Escape':
        event.preventDefault();
        event.stopPropagation();
        onClose();
        break;
      default:
        break;
    }
  };

  if (!open || typeof document === 'undefined') return null;

  return createPortal(
    <div
      ref={menuRef}
      className="context-menu"
      role="menu"
      aria-label={ariaLabel ?? '上下文菜单'}
      aria-orientation="vertical"
      aria-activedescendant={activeIndex >= 0 ? itemDomId(activeIndex) : undefined}
      tabIndex={-1}
      style={{ position: 'fixed' }}
      onKeyDown={handleKeyDown}
      onContextMenu={(event) => event.preventDefault()}
    >
      {indexedGroups.map((group, groupIndex) => (
        <React.Fragment key={groupIndex}>
          {groupIndex > 0 ? (
            <div className="context-menu-separator" role="separator" />
          ) : null}
          <div className="context-menu-group" role="group">
            {group.items.map(({ item, index }) => {
              const isActive = index === activeIndex;
              const classes = [
                'context-menu-item',
                item.danger ? 'is-danger' : '',
                item.disabled ? 'is-disabled' : '',
                isActive ? 'is-active' : '',
              ]
                .filter(Boolean)
                .join(' ');

              return (
                <button
                  key={item.id}
                  id={itemDomId(index)}
                  type="button"
                  role="menuitem"
                  className={classes}
                  disabled={item.disabled}
                  aria-disabled={item.disabled ? true : undefined}
                  tabIndex={-1}
                  onPointerEnter={() => setActiveIndex(index)}
                  onFocus={() => setActiveIndex(index)}
                  onClick={() => selectItem(item)}
                >
                  {item.icon ? (
                    <span className="context-menu-item-icon" aria-hidden="true">
                      {item.icon}
                    </span>
                  ) : null}
                  <span className="context-menu-item-label">{item.label}</span>
                  {item.shortcut ? (
                    <kbd className="context-menu-shortcut">{item.shortcut}</kbd>
                  ) : null}
                </button>
              );
            })}
          </div>
        </React.Fragment>
      ))}
    </div>,
    document.body,
  );
};
