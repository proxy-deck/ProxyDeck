import React, { useCallback, useLayoutEffect, useRef, useState } from 'react';
import { Switch, Tooltip, useThemeToken } from './ui';
import {
  Activity,
  ArrowDownLeft,
  ArrowUpRight,
  GitBranch,
  Globe,
  Minus,
  Plus,
  Server,
  Settings,
  Square,
  X,
} from 'lucide-react';
import type { NavKey } from '../types';
import { formatBytes } from '../utils/format';

interface TitleBarProps {
  activeNav: NavKey;
  onSelectNav: (nav: NavKey) => void;
  platform: 'mac' | 'win';
  nativeMacTitleBar?: boolean;
  isFullscreen?: boolean;
  primaryColor: string;
  tunRunning: boolean;
  tunLoading?: boolean;
  upRate: number;
  downRate: number;
  onToggleTun: (checked: boolean) => void;
  onMinimize: () => void;
  onToggleMaximize: () => void;
  onClose: () => void;
}

const NAV_ITEMS: { key: NavKey; label: string; icon: React.ComponentType<{ className?: string }> }[] = [
  { key: 'proxies', label: '代理池', icon: Server },
  { key: 'rules', label: '分流规则', icon: GitBranch },
  { key: 'connections', label: '连接监控', icon: Activity },
  { key: 'dns', label: 'DNS 引擎', icon: Globe },
];

export const TitleBar: React.FC<TitleBarProps> = ({
  activeNav,
  onSelectNav,
  platform,
  nativeMacTitleBar = false,
  isFullscreen = false,
  primaryColor,
  tunRunning,
  tunLoading,
  upRate,
  downRate,
  onToggleTun,
  onMinimize,
  onToggleMaximize,
  onClose,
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
    const btn = btnRefs.current[activeNav];
    const nav = navRef.current;
    if (!btn || !nav) {
      setIndicator((prev) => (prev.visible ? { ...prev, visible: false } : prev));
      return;
    }
    const navRect = nav.getBoundingClientRect();
    const btnRect = btn.getBoundingClientRect();
    const left = btnRect.left - navRect.left;
    const width = btnRect.width;
    setIndicator((prev) =>
      prev.left === left && prev.width === width && prev.visible
        ? prev
        : { left, width, visible: true }
    );
  }, [activeNav]);

  useLayoutEffect(() => {
    updateIndicator();
    let rafId: number | null = null;
    if (!hasMeasuredRef.current) {
      hasMeasuredRef.current = true;
      rafId = window.requestAnimationFrame(() => {
        setAnimate(true);
      });
    }
    const nav = navRef.current;
    let observer: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined' && nav) {
      observer = new ResizeObserver(updateIndicator);
      observer.observe(nav);
    }
    window.addEventListener('resize', updateIndicator);
    return () => {
      if (rafId !== null) window.cancelAnimationFrame(rafId);
      observer?.disconnect();
      window.removeEventListener('resize', updateIndicator);
    };
  }, [updateIndicator]);

  return (
    <header
      className={`wails-drag shrink-0 z-30 select-none border-b ${
        nativeMacTitleBar
          ? `${isFullscreen ? 'pl-3.5' : 'pl-[84px]'} pr-3.5 transition-[padding] duration-200`
          : platform === 'mac'
            ? 'pl-3.5 pr-3.5'
            : 'pl-3.5 pr-0'
      }`}
      style={{
        backgroundColor: token.colorBgContainer,
        borderColor: token.colorBorderSecondary,
      }}
    >
      <div className="h-[46px] w-full flex items-center justify-between gap-3">
        {/* Left: traffic lights + brand + nav */}
        <div className="flex items-center gap-4 min-w-0 h-full">
          {!nativeMacTitleBar && platform === 'mac' && (
            <div className="wails-no-drag group flex items-center gap-2 shrink-0 pr-1">
              <Tooltip title="关闭" placement="bottom">
                <button
                  type="button"
                  onClick={onClose}
                  className="w-3 h-3 rounded-full bg-[#ff5f57] border border-[#e0443e] inline-flex items-center justify-center text-[#4d0000] cursor-pointer"
                >
                  <X className="w-2 h-2 opacity-0 group-hover:opacity-100 transition-opacity stroke-[3]" />
                </button>
              </Tooltip>
              <Tooltip title="最小化" placement="bottom">
                <button
                  type="button"
                  onClick={onMinimize}
                  className="w-3 h-3 rounded-full bg-[#febc2e] border border-[#d89e24] inline-flex items-center justify-center text-[#5c3c00] cursor-pointer"
                >
                  <Minus className="w-2 h-2 opacity-0 group-hover:opacity-100 transition-opacity stroke-[3]" />
                </button>
              </Tooltip>
              <Tooltip title="全屏 / 最大化" placement="bottom">
                <button
                  type="button"
                  onClick={onToggleMaximize}
                  className="w-3 h-3 rounded-full bg-[#28c840] border border-[#1aab29] inline-flex items-center justify-center text-[#004d00] cursor-pointer"
                >
                  <Plus className="w-2 h-2 opacity-0 group-hover:opacity-100 transition-opacity stroke-[3]" />
                </button>
              </Tooltip>
            </div>
          )}

          {/* Brand */}
          <div className="flex items-center gap-2 shrink-0">
            <div
              className="w-7 h-7 rounded-[7px] flex items-center justify-center text-white shadow-sm transition-colors"
              style={{ backgroundColor: primaryColor }}
            >
              <svg viewBox="0 0 24 24" fill="none" className="w-[17px] h-[17px]">
                <path
                  d="M4 17L9.5 11.5L13 15L20 7"
                  stroke="currentColor"
                  strokeWidth="2.2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
                <path
                  d="M15.5 7H20V11.5"
                  stroke="currentColor"
                  strokeWidth="2.2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
                <circle cx="4" cy="7.5" r="2" fill="currentColor" fillOpacity="0.85" />
                <path
                  d="M6.5 7.5H11"
                  stroke="currentColor"
                  strokeWidth="1.8"
                  strokeLinecap="round"
                  strokeOpacity="0.6"
                />
              </svg>
            </div>
            <span className="font-semibold text-[15px] tracking-tight" style={{ color: token.colorText }}>
              ProxyDeck
            </span>
          </div>

          {/* Horizontal Nav */}
          <nav ref={navRef} className="wails-no-drag hidden md:flex items-center gap-1 relative">
            {NAV_ITEMS.map((item) => {
              const Icon = item.icon;
              const active = activeNav === item.key;
              return (
                <button
                  key={item.key}
                  ref={(el) => {
                    btnRefs.current[item.key] = el;
                  }}
                  type="button"
                  onClick={() => onSelectNav(item.key)}
                  style={{ color: active ? primaryColor : token.colorTextSecondary }}
                  className={`relative z-10 h-[30px] px-3 rounded-[7px] inline-flex items-center gap-1.5 text-[13px] transition-colors duration-150 whitespace-nowrap cursor-pointer focus:outline-none ${
                    active
                      ? 'font-medium'
                      : 'hover:bg-black/[0.04] dark:hover:bg-white/[0.06] hover:text-[var(--foreground)]'
                  }`}
                >
                  <Icon className="w-4 h-4 shrink-0" />
                  <span>{item.label}</span>
                </button>
              );
            })}
            <span
              aria-hidden="true"
              className="absolute top-0 bottom-0 left-0 rounded-[7px] pointer-events-none z-0"
              style={{
                backgroundColor: `${primaryColor}16`,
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

        {/* Right: telemetry + TUN switch + settings + win controls */}
        <div className="flex items-center gap-3 shrink-0 h-full">
          <div
            className="hidden xl:flex items-center gap-2.5 px-2.5 py-1 rounded-[6px] border text-xs tabular-nums whitespace-nowrap"
            style={{
              backgroundColor: token.colorFillAlter,
              borderColor: token.colorBorderSecondary,
              color: token.colorTextSecondary,
            }}
          >
            <span className="flex items-center justify-between gap-1 w-[82px]">
              <ArrowUpRight className="w-3.5 h-3.5 shrink-0" style={{ color: primaryColor }} />
              <span className="text-right">{formatBytes(upRate)}/s</span>
            </span>
            <span className="w-[1px] h-3 shrink-0" style={{ backgroundColor: token.colorBorder }} />
            <span className="flex items-center justify-between gap-1 w-[82px]">
              <ArrowDownLeft className="w-3.5 h-3.5 shrink-0 text-[#52c41a]" />
              <span className="text-right">{formatBytes(downRate)}/s</span>
            </span>
          </div>

          <div
            className="wails-no-drag flex items-center gap-2 pl-2 border-l"
            style={{ borderColor: token.colorBorderSecondary }}
          >
            <span
              className="flex items-center gap-1.5 text-xs font-medium"
              style={{ color: tunRunning ? token.colorText : token.colorWarningText }}
            >
              <span
                className={`w-2 h-2 rounded-full ${
                  tunRunning
                    ? 'bg-[#52c41a] shadow-[0_0_0_3px_rgba(82,196,26,0.2)]'
                    : 'bg-[#f59e0b] shadow-[0_0_0_3px_rgba(245,158,11,0.22)]'
                }`}
              />
              <span className="hidden sm:inline">{tunRunning ? 'TUN 运行中' : '已停用'}</span>
            </span>
            <Switch checked={tunRunning} loading={tunLoading} onChange={onToggleTun} />
          </div>

          <Tooltip title="应用设置">
            <button
              type="button"
              onClick={() => onSelectNav('settings')}
              className="wails-no-drag w-8 h-8 rounded-[6px] inline-flex items-center justify-center transition-colors cursor-pointer focus:outline-none"
              style={
                activeNav === 'settings'
                  ? { color: primaryColor, backgroundColor: `${primaryColor}1a` }
                  : { color: token.colorTextSecondary }
              }
            >
              <Settings className="w-4 h-4" />
            </button>
          </Tooltip>

          {!nativeMacTitleBar && platform === 'win' && (
            <div
              className="wails-no-drag flex items-center h-full ml-1 border-l"
              style={{ borderColor: token.colorBorderSecondary }}
            >
              <Tooltip title="最小化" placement="bottom">
                <button
                  type="button"
                  onClick={onMinimize}
                  style={{ color: token.colorTextSecondary }}
                  className="w-10 h-full inline-flex items-center justify-center hover:bg-black/5 cursor-pointer"
                >
                  <Minus className="w-3.5 h-3.5" />
                </button>
              </Tooltip>
              <Tooltip title="最大化" placement="bottom">
                <button
                  type="button"
                  onClick={onToggleMaximize}
                  style={{ color: token.colorTextSecondary }}
                  className="w-10 h-full inline-flex items-center justify-center hover:bg-black/5 cursor-pointer"
                >
                  <Square className="w-3 h-3" />
                </button>
              </Tooltip>
              <Tooltip title="关闭" placement="bottom">
                <button
                  type="button"
                  onClick={onClose}
                  style={{ color: token.colorTextSecondary }}
                  className="w-10 h-full inline-flex items-center justify-center hover:bg-[#e81123] hover:text-white cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </Tooltip>
            </div>
          )}
        </div>
      </div>
    </header>
  );
};
