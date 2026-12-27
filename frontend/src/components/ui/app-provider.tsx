import React, { createContext, useCallback, useContext, useMemo, useState } from 'react';
import { Toaster, toast } from 'sonner';
import { Modal } from './dialog';
import { TooltipProvider } from './tooltip';
import { useI18n } from '../../i18n';

interface ConfirmConfig {
  title: React.ReactNode;
  content?: React.ReactNode;
  okText?: string;
  cancelText?: string;
  okButtonProps?: { danger?: boolean };
  onOk?: () => void | Promise<unknown>;
  onCancel?: () => void;
}

interface MessageAPI {
  success: (content: string) => void;
  error: (content: string) => void;
  warning: (content: string) => void;
  info: (content: string) => void;
  loading: (content: string, duration?: number) => () => void;
}

interface AppContextValue {
  message: MessageAPI;
  modal: {
    confirm: (cfg: ConfirmConfig) => void;
  };
}

const AppContext = createContext<AppContextValue | null>(null);

export const AppProvider: React.FC<{
  children: React.ReactNode;
  isDark?: boolean;
}> = ({ children, isDark = false }) => {
  const { t } = useI18n();
  const [confirmState, setConfirmState] = useState<ConfirmConfig | null>(null);
  const [confirmLoading, setConfirmLoading] = useState(false);

  const message = useMemo<MessageAPI>(
    () => ({
      success: (content) => toast.success(content),
      error: (content) => toast.error(content),
      warning: (content) => toast.warning(content),
      info: (content) => toast.info(content),
      loading: (content, duration = 0) => {
        const id = toast.loading(content, {
          duration: duration === 0 ? Infinity : duration * 1000,
        });
        return () => toast.dismiss(id);
      },
    }),
    []
  );

  const confirm = useCallback((cfg: ConfirmConfig) => {
    setConfirmState(cfg);
  }, []);

  const handleOk = async () => {
    if (!confirmState) return;
    try {
      const res = confirmState.onOk?.();
      if (res && typeof (res as Promise<unknown>).then === 'function') {
        setConfirmLoading(true);
        await res;
      }
      setConfirmState(null);
    } catch (err) {
      console.error('Modal confirm onOk failed:', err);
    } finally {
      setConfirmLoading(false);
    }
  };

  const handleCancel = () => {
    confirmState?.onCancel?.();
    setConfirmState(null);
  };

  const value = useMemo<AppContextValue>(
    () => ({ message, modal: { confirm } }),
    [message, confirm]
  );

  return (
    <AppContext.Provider value={value}>
      <TooltipProvider delayDuration={180}>
        {children}
        <Toaster
          position="top-center"
          theme={isDark ? 'dark' : 'light'}
          richColors
          offset={58}
        />
        <Modal
          open={confirmState !== null}
          title={confirmState?.title}
          okText={confirmState?.okText || t('common.ok')}
          cancelText={confirmState?.cancelText || t('common.cancel')}
          okButtonProps={confirmState?.okButtonProps}
          confirmLoading={confirmLoading}
          onOk={handleOk}
          onCancel={handleCancel}
          width={420}
        >
          {confirmState?.content && (
            <div className="text-[13px] text-[var(--muted-foreground)] leading-relaxed">
              {confirmState.content}
            </div>
          )}
        </Modal>
      </TooltipProvider>
    </AppContext.Provider>
  );
};

export function useApp(): AppContextValue {
  const ctx = useContext(AppContext);
  if (!ctx) throw new Error('useApp must be used inside <AppProvider>');
  return ctx;
}
