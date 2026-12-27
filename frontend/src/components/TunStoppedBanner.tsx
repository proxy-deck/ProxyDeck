import React, { useEffect, useState } from 'react';
import { AlertTriangle, Loader2, Power, RefreshCw } from 'lucide-react';
import { useI18n } from '../i18n';

interface TunStoppedBannerProps {
  tunStopped: boolean;
  helperOutdated: boolean;
  tunLoading?: boolean;
  helperUpdating?: boolean;
  helperBusy?: boolean;
  tunError?: string;
  onEnableTun: () => void;
  onUpdateHelper: () => void;
}

type WarningMode = 'tun-stopped' | 'helper-outdated' | 'both';

const PRIMARY_BTN_CLASS =
  'inline-flex items-center gap-1.5 h-[28px] px-3 rounded-md text-[12px] font-medium whitespace-nowrap cursor-pointer transition-colors shadow-xs bg-amber-600 hover:bg-amber-700 text-white dark:bg-amber-500 dark:hover:bg-amber-400 dark:text-zinc-950 disabled:opacity-60 disabled:pointer-events-none';

const SECONDARY_BTN_CLASS =
  'inline-flex items-center gap-1.5 h-[28px] px-3 rounded-md text-[12px] font-medium whitespace-nowrap cursor-pointer transition-colors border border-amber-400/80 bg-amber-50/80 hover:bg-amber-200/70 text-amber-900 dark:border-amber-400/35 dark:bg-amber-500/15 dark:hover:bg-amber-500/25 dark:text-amber-100 disabled:opacity-60 disabled:pointer-events-none';

export const TunStoppedBanner: React.FC<TunStoppedBannerProps> = ({
  tunStopped,
  helperOutdated,
  tunLoading = false,
  helperUpdating = false,
  helperBusy = false,
  tunError,
  onEnableTun,
  onUpdateHelper,
}) => {
  const { t } = useI18n();
  const currentMode: WarningMode | null =
    tunStopped && helperOutdated
      ? 'both'
      : tunStopped
        ? 'tun-stopped'
        : helperOutdated
          ? 'helper-outdated'
          : null;
  const visible = currentMode !== null;
  const [lastMode, setLastMode] = useState<WarningMode>('tun-stopped');

  useEffect(() => {
    if (currentMode) setLastMode(currentMode);
  }, [currentMode]);

  const displayMode = currentMode ?? lastMode;

  let titleText = '';
  let detailText = '';
  if (displayMode === 'both') {
    titleText = t('banner.tunAndOutdatedTitle');
    detailText = tunError
      ? t('banner.tunAndOutdatedDetailWithErr', { error: tunError })
      : t('banner.tunAndOutdatedDetail');
  } else if (displayMode === 'helper-outdated') {
    titleText = t('banner.outdatedTitle');
    detailText = t('banner.outdatedDetail');
  } else {
    titleText = t('banner.tunStoppedTitle');
    detailText = tunError
      ? t('banner.tunStoppedDetailWithErr', { error: tunError })
      : t('banner.tunStoppedDetail');
  }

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
                {titleText}
              </span>
              <span
                className="text-[12px] text-amber-900/80 dark:text-amber-200/80 truncate hidden sm:inline"
                title={detailText}
              >
                {detailText}
              </span>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {(displayMode === 'tun-stopped' || displayMode === 'both') && (
              <button
                type="button"
                onClick={onEnableTun}
                disabled={!visible || tunLoading || helperBusy}
                tabIndex={visible ? 0 : -1}
                className={displayMode === 'both' ? SECONDARY_BTN_CLASS : PRIMARY_BTN_CLASS}
              >
                {tunLoading ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
                ) : (
                  <Power className="w-3.5 h-3.5 shrink-0" />
                )}
                <span>{tunLoading ? t('banner.starting') : t('banner.startNow')}</span>
              </button>
            )}
            {(displayMode === 'helper-outdated' || displayMode === 'both') && (
              <button
                type="button"
                onClick={onUpdateHelper}
                disabled={!visible || helperBusy || tunLoading}
                tabIndex={visible ? 0 : -1}
                className={PRIMARY_BTN_CLASS}
              >
                {helperUpdating ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
                ) : (
                  <RefreshCw className="w-3.5 h-3.5 shrink-0" />
                )}
                <span>{helperUpdating ? t('banner.updating') : t('banner.updateNow')}</span>
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
