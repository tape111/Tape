import { useLayoutEffect, useRef, type RefObject } from 'react';

interface Layer {
  priority: number;
  close: (event: KeyboardEvent) => boolean | void;
  modal?: RefObject<HTMLElement | null>;
}

const layers: Layer[] = [];
const FOCUSABLE = 'button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])';

function dispatchKey(event: KeyboardEvent): void {
  if (event.defaultPrevented || event.isComposing || (event.key !== 'Escape' && event.key !== 'Tab')) return;
  const layer = layers.reduce<Layer | undefined>((top, item) => !top || item.priority >= top.priority ? item : top, undefined);
  if (!layer) return;
  if (event.key === 'Escape') {
    if (!event.repeat && layer.close(event) === false) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    return;
  }
  const modal = layer.modal?.current;
  if (!modal) return;
  const items = Array.from(modal.querySelectorAll<HTMLElement>(FOCUSABLE)).filter((node) => node.getClientRects().length > 0);
  const first = items[0];
  const last = items.at(-1);
  if (!modal.contains(document.activeElement) || (event.shiftKey ? document.activeElement === first : document.activeElement === last) || !first) {
    event.preventDefault();
    (event.shiftKey ? last ?? modal : first ?? modal).focus();
  }
}

export function useOverlayLayer(active: boolean, priority: number, close: Layer['close'], modal?: Layer['modal']): void {
  const closeRef = useRef(close);
  useLayoutEffect(() => { closeRef.current = close; }, [close]);
  useLayoutEffect(() => {
    if (!active) return;
    const layer: Layer = { priority, modal, close: (event) => closeRef.current(event) };
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : undefined;
    if (!layers.length) window.addEventListener('keydown', dispatchKey);
    layers.push(layer);
    if (modal?.current && !modal.current.contains(previous ?? null)) modal.current.focus({ preventScroll: true });
    return () => {
      const index = layers.indexOf(layer);
      if (index >= 0) layers.splice(index, 1);
      if (!layers.length) window.removeEventListener('keydown', dispatchKey);
      if (modal) queueMicrotask(() => {
        const underlying = layers.reduce<Layer | undefined>((top, item) =>
          item.modal && (!top || item.priority >= top.priority) ? item : top, undefined);
        if (underlying && underlying.priority >= priority) return;
        const underlyingModal = underlying?.modal?.current;
        const restore = previous?.isConnected && !previous.closest('[inert]')
          && (!underlyingModal || underlyingModal.contains(previous))
          ? previous : underlyingModal;
        restore?.focus({ preventScroll: true });
      });
    };
  }, [active, modal, priority]);
}
