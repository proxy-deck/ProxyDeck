import React from 'react';
import { AlertTriangle, Loader2, Power } from 'lucide-react';

interface TunStoppedBannerProps {
  visible: boolean;
  loading?: boolean;
  tunError?: string;
  onEnable: () => void;
}

export const TunStoppedBanner: React.FC<TunStoppedBannerProps> = ({
  visible,
  loading = false,
  tunError,
  onEnable,
}) => {
  const detailText = tunError
    ? `上次启动异常：${tunError}`
    : '当前代理与分流规则未生效，系统流量将直接绕过 ProxyDeck';

  return (
    <div
      aria-hidden={!visible}
      className={`grid shrink-0 transition-[grid-template-rows,opacity] duration-200 ease-out motion-reduce:transition-none ${
        visible ? 'grid-rows-[1fr] opacity-100' : 'grid-rows-[0fr] opacity-0 pointer-events-none'
      }`}
    >
      <div className="overflow-hidden">
        <div
          role="alert"
          className="flex items-center justify-between gap-3 px-4 py-2 border-b select-none bg-amber-100/95 border-amber-300 text-amber-950 dark:bg-amber-500/15 dark:border-amber-500/35 dark:text-amber-100"
        >
          <div className="flex items-center gap-2.5 min-w-0">
            <span className="w-6 h-6 rounded-md bg-amber-500/20 dark:bg-amber-400/20 text-amber-700 dark:text-amber-300 flex items-center justify-center shrink-0">
              <AlertTriangle className="w-3.5 h-3.5" />
            </span>
            <div className="flex items-center gap-2 min-w-0">
              <span className="text-[13px] font-semibold shrink-0 whitespace-nowrap">
                TUN 服务未运行
              </span>
              <span
                className="text-[12px] text-amber-900/80 dark:text-amber-200/80 truncate hidden sm:inline"
                title={tunError || undefined}
              >
                {detailText}
              </span>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={onEnable}
              disabled={!visible || loading}
              tabIndex={visible ? 0 : -1}
              className="inline-flex items-center gap-1.5 h-[28px] px-3 rounded-md text-[12px] font-medium whitespace-nowrap cursor-pointer transition-colors shadow-xs bg-amber-600 hover:bg-amber-700 text-white dark:bg-amber-500 dark:hover:bg-amber-400 dark:text-zinc-950 disabled:opacity-60 disabled:pointer-events-none"
            >
              {loading ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
              ) : (
                <Power className="w-3.5 h-3.5 shrink-0" />
              )}
              <span>{loading ? '正在开启...' : '立即开启'}</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
