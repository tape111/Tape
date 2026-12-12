import { useEffect, useId, useMemo, useRef, useState } from 'react';
import type { ChatMessage } from '../../shared/types';
import { useLocale } from '../utils/locale';

interface Marker {
  id: string;
  index: number;
  question: string;
  answer: string;
}

function excerpt(text: string, limit: number) {
  const clean = text.replace(/\[([^\]]+)\]\([^)]+\)/g, '$1').replace(/[`*_#]/g, '').replace(/\s+/g, ' ').trim();
  return clean.length > limit ? `${clean.slice(0, limit - 1)}…` : clean;
}

export function ConversationRail({ messages, scrollRef, onJump }: {
  messages: ChatMessage[];
  scrollRef: React.RefObject<HTMLDivElement | null>;
  onJump: (index: number) => void;
}) {
  const { t } = useLocale();
  const railRef = useRef<HTMLElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const tooltipId = useId();
  const [active, setActive] = useState<string>();
  const [preview, setPreview] = useState<{ id: string; y: number }>();
  const { markers, byMessage } = useMemo(() => {
    const markers: Marker[] = [];
    const byMessage = new Map<string, string>();
    let turn: Marker | undefined;
    for (const [index, message] of messages.entries()) {
      if (message.role === 'user') {
        turn = { id: message.id, index, question: excerpt(message.text, 96), answer: '' };
        markers.push(turn);
      } else if (turn && message.role === 'assistant' && !turn.answer && message.text.trim()) {
        turn.answer = excerpt(message.text, 180);
      }
      if (turn && !byMessage.has(message.id)) byMessage.set(message.id, turn.id);
    }
    return { markers, byMessage };
  }, [messages]);

  useEffect(() => {
    const viewport = scrollRef.current;
    if (markers.length < 2 || !viewport) return;
    const sync = () => {
      if (viewport.scrollHeight - viewport.clientHeight - viewport.scrollTop < 12) {
        setActive(markers.at(-1)?.id);
        return;
      }
      const top = viewport.getBoundingClientRect().top + 15;
      const element = [...viewport.querySelectorAll<HTMLElement>('[data-msg-id]')]
        .find((node) => node.getBoundingClientRect().bottom > top && byMessage.has(node.dataset.msgId ?? ''));
      if (element) setActive(byMessage.get(element.dataset.msgId ?? ''));
    };
    const observer = new ResizeObserver(sync);
    observer.observe(viewport);
    const inner = viewport.querySelector('.timeline-inner');
    if (inner) observer.observe(inner);
    viewport.addEventListener('scroll', sync, { passive: true });
    sync();
    return () => {
      observer.disconnect();
      viewport.removeEventListener('scroll', sync);
    };
  }, [byMessage, markers, scrollRef]);

  useEffect(() => {
    const list = listRef.current;
    const marker = list?.querySelector<HTMLElement>('[aria-current="location"]');
    if (!list || !marker || list.contains(document.activeElement)) return;
    const item = marker.getBoundingClientRect();
    const bounds = list.getBoundingClientRect();
    if (item.top < bounds.top) list.scrollTop += item.top - bounds.top;
    if (item.bottom > bounds.bottom) list.scrollTop += item.bottom - bounds.bottom;
  }, [active]);

  if (markers.length < 2) return null;
  const current = markers.find((marker) => marker.id === preview?.id);
  const reveal = (marker: Marker, target: HTMLElement) => {
    const rail = railRef.current?.getBoundingClientRect();
    if (!rail) return;
    const targetBounds = target.getBoundingClientRect();
    const y = targetBounds.top - rail.top;
    setPreview({ id: marker.id, y: Math.max(0, Math.min(y, rail.height - 112)) });
  };
  return (
    <nav className="conversation-rail" aria-label={t('对话导航', 'Conversation navigator')}
      ref={railRef} onMouseLeave={() => setPreview(undefined)}>
      <div ref={listRef} className="conversation-rail-list" onScroll={(event) => {
        const focused = document.activeElement;
        const marker = focused instanceof HTMLElement && event.currentTarget.contains(focused)
          ? markers.find(({ id }) => id === focused.dataset.turnId) : undefined;
        if (marker && focused instanceof HTMLElement) reveal(marker, focused);
        else setPreview(undefined);
      }}
        onBlur={(event) => { if (!event.currentTarget.contains(event.relatedTarget)) setPreview(undefined); }}>
        {markers.map((marker, index) => {
          const label = marker.question || t('附件消息', 'Message with attachments');
          return (
            <button key={marker.id} type="button" className="conversation-rail-tick"
              data-turn-id={marker.id}
              aria-current={active === marker.id ? 'location' : undefined}
              aria-label={t(`第 ${index + 1} 轮：${label}`, `Turn ${index + 1}: ${label}`)}
              aria-describedby={current?.id === marker.id ? tooltipId : undefined}
              tabIndex={active ? active === marker.id ? 0 : -1 : index === 0 ? 0 : -1}
              onMouseEnter={(event) => reveal(marker, event.currentTarget)}
              onFocus={(event) => reveal(marker, event.currentTarget)}
              onKeyDown={(event) => {
                const destination = { ArrowUp: index - 1, ArrowDown: index + 1, Home: 0, End: markers.length - 1 }[event.key];
                if (destination === undefined) return;
                event.preventDefault();
                listRef.current?.querySelectorAll('button')[Math.max(0, Math.min(markers.length - 1, destination))]?.focus();
              }}
              onClick={() => {
                setActive(marker.id);
                setPreview(undefined);
                onJump(marker.index);
              }}>
              <span aria-hidden="true" />
            </button>
          );
        })}
      </div>
      {current && <div id={tooltipId} role="tooltip" className="conversation-rail-preview" style={{ top: preview?.y }}>
        <strong>{current.question || t('附件消息', 'Message with attachments')}</strong>
        {current.answer && <p>{current.answer}</p>}
      </div>}
    </nav>
  );
}
