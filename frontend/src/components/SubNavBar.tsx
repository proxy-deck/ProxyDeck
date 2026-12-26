import React, { useCallback, useLayoutEffect, useRef, useState } from 'react';
import { useThemeToken } from './ui';

export interface SubNavItem {
  key: string;
  label: string;
  count?: number;
}

interface SubNavBarProps {
  items: SubNavItem[];
  activeKey: string;
  primaryColor: string;
  onSelect: (key: string) => void;
}

export const SubNavBar: React.FC<SubNavBarProps> = ({
  items,
  activeKey,
  primaryColor,
  onSelect,
}) => {
  const { token } = useThemeToken();
  const navRef = useRef<HTMLElement | null>(null);
  const btnRefs = useRef<Record<string, HTMLButtonElement | null>>({});
  const hasMeasuredRef = useRef(false);
  const [animate, setAnimate] = useState(false);
  const [indicator, setIndicator] = useState<{ left: number; width: number; visible: boolean }>({
    left: 0,
    width: 0,
    visible: false,
  });

  const updateIndicator = useCallback(() => {
    const btn = btnRefs.current[activeKey];
    const nav = navRef.current;
    if (!btn || !nav) {
      setIndicator((prev) => (prev.visible ? { ...prev, visible: false } : prev));
      return;
    }
    const navRect = nav.getBoundingClientRect();
    const btnRect = btn.getBoundingClientRect();
    const left = btnRect.left - navRect.left + nav.scrollLeft;
    const width = btnRect.width;
    setIndicator((prev) =>
      prev.left === left && prev.width === width && prev.visible
        ? prev
        : { left, width, visible: true }
    );
  }, [activeKey]);

  const itemKeys = items.map((i) => i.key).join('|');

  useLayoutEffect(() => {
    updateIndicator();
    if (!hasMeasuredRef.current) {
      hasMeasuredRef.current = true;
      const rafId = window.requestAnimationFrame(() => {
        setAnimate(true);
      });
      return () => window.cancelAnimationFrame(rafId);
    }
  }, [updateIndicator, items, activeKey]);

  useLayoutEffect(() => {
    const nav = navRef.current;
    const activeBtn = btnRefs.current[activeKey];
    let observer: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      observer = new ResizeObserver(updateIndicator);
      if (nav) observer.observe(nav);
      if (activeBtn) observer.observe(activeBtn);
    }
    window.addEventListener('resize', updateIndicator);
    return () => {
      observer?.disconnect();
      window.removeEventListener('resize', updateIndicator);
    };
  }, [updateIndicator, itemKeys, activeKey]);

  return (
    <div
      className="shrink-0 z-20 select-none border-b pl-7 lg:pl-9 pr-4 lg:pr-5"
      style={{
        backgroundColor: 'color-mix(in srgb, var(--fill-secondary) 45%, var(--card))',
        borderColor: token.colorBorderSecondary,
      }}
    >
      <nav
        ref={navRef}
        className="h-[38px] w-full flex items-center gap-6 relative overflow-x-auto overflow-y-hidden"
      >
        {items.map((item) => {
          const active = activeKey === item.key;
          return (
            <button
              key={item.key}
              ref={(el) => {
                btnRefs.current[item.key] = el;
              }}
              type="button"
              onClick={() => onSelect(item.key)}
              style={{ color: active ? token.colorText : token.colorTextSecondary }}
              className={`relative h-full px-0.5 inline-flex items-center gap-1.5 text-[13px] transition-colors duration-150 whitespace-nowrap shrink-0 cursor-pointer focus:outline-none ${
                active ? 'font-medium' : 'hover:text-[var(--foreground)]'
              }`}
            >
              <span>{item.label}</span>
              {item.count !== undefined && (
                <span
                  className="text-[11px] leading-none font-medium tabular-nums px-1.5 py-[2px] rounded-full transition-colors"
                  style={
                    active
                      ? { backgroundColor: `${primaryColor}16`, color: primaryColor }
                      : {
                          backgroundColor: 'color-mix(in srgb, var(--foreground) 6%, transparent)',
                          color: token.colorTextSecondary,
                        }
                  }
                >
                  {item.count}
                </span>
              )}
            </button>
          );
        })}
        <span
          aria-hidden="true"
          className="absolute bottom-0 left-0 h-[2px] rounded-t-full pointer-events-none"
          style={{
            backgroundColor: primaryColor,
            width: indicator.width,
            opacity: indicator.visible ? 1 : 0,
            transform: `translateX(${indicator.left}px)`,
            transition: animate
              ? 'transform 260ms cubic-bezier(0.22, 1, 0.36, 1), width 260ms cubic-bezier(0.22, 1, 0.36, 1), opacity 160ms ease'
              : 'none',
          }}
        />
      </nav>
    </div>
  );
};
