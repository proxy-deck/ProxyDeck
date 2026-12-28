import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Button, Input, Modal, Segmented, Select, Tag, Tooltip, useApp, useThemeToken } from '../components/ui';
import { ArrowRight, Ban, Check, GitFork, Globe, Layers, Loader2, Lock, Plus, Sparkles, Zap } from 'lucide-react';
import type { ProxyGraph, ProxyNode, RoutingRule, Subscription, SystemProcess } from '../types';
import { DEFAULT_LAN_RULE_ID, isCatchAllRule } from '../utils/format';
import { TargetPickerModal, TargetPickerTrigger } from '../components/TargetPickerModal';
import { api, isWailsRuntime } from '../api/client';
import { useTelemetryStore } from '../stores';
import { useI18n, type TFunction } from '../i18n';

const LAST_RULE_TARGET_KEY = 'proxydeck:last-rule-target';

export const getLastRuleTarget = (): string => {
  try {
    return localStorage.getItem(LAST_RULE_TARGET_KEY) || '';
  } catch {
    return '';
  }
};

export const setLastRuleTarget = (target: string): void => {
  if (!target) return;
  try {
    localStorage.setItem(LAST_RULE_TARGET_KEY, target);
  } catch {
    // Ignore storage quota or access errors.
  }
};

const isTargetAvailable = (
  target: string,
  proxies: ProxyNode[],
  proxyGraphs: ProxyGraph[],
  subscriptions: Subscription[]
): boolean => {
  if (!target) return false;
  if (target === 'DIRECT' || target === 'REJECT') return true;
  if (target.startsWith('sub-group:')) {
    const subId = target.slice('sub-group:'.length);
    return subscriptions.some((s) => s.id === subId);
  }
  return proxyGraphs.some((g) => g.id === target) || proxies.some((p) => p.id === target);
};

const resolveDefaultRuleTarget = (
  proxies: ProxyNode[],
  proxyGraphs: ProxyGraph[],
  subscriptions: Subscription[]
): string => {
  const last = getLastRuleTarget();
  if (isTargetAvailable(last, proxies, proxyGraphs, subscriptions)) {
    return last;
  }
  return proxies[0]?.id || 'DIRECT';
};

const parseRuleList = (text: string): string[] =>
  Array.from(
    new Set(
      text
        .split(/[\n,，;；]+/)
        .map((item) => item.trim())
        .filter(Boolean)
    )
  );

const formatInitialDests = (dests?: string[]): string => {
  if (!dests || dests.length === 0) return '';
  if (dests.length === 1 && dests[0].trim() === '*') return '';
  return dests.join('\n');
};

const TOKEN_SEPARATOR_RE = /[\n,，;；]/;

const getActiveTokenRange = (
  text: string,
  caret: number
): { start: number; end: number; query: string } => {
  const clamped = Math.max(0, Math.min(caret, text.length));
  let start = clamped;
  while (start > 0 && !TOKEN_SEPARATOR_RE.test(text[start - 1])) {
    start -= 1;
  }
  let end = clamped;
  while (end < text.length && !TOKEN_SEPARATOR_RE.test(text[end])) {
    end += 1;
  }
  return {
    start,
    end,
    query: text.slice(start, end).trim(),
  };
};

const renderHighlightedText = (text: string, query: string): React.ReactNode => {
  const q = query.trim();
  if (!q) return text;
  const idx = text.toLowerCase().indexOf(q.toLowerCase());
  if (idx < 0) return text;
  return (
    <>
      {text.slice(0, idx)}
      <span className="text-[var(--primary)] font-semibold">{text.slice(idx, idx + q.length)}</span>
      {text.slice(idx + q.length)}
    </>
  );
};

const getRuleOptionName = (rule: RoutingRule, t: TFunction): string => {
  const explicit = (rule.name || '').trim();
  if (explicit) {
    if (isCatchAllRule(rule) && explicit === '默认规则') return t('rules.defaultRuleName');
    if (rule.id === DEFAULT_LAN_RULE_ID && explicit === 'LAN 直连') return t('rules.defaultLanRuleName');
    return explicit;
  }
  if (isCatchAllRule(rule)) return t('rules.defaultRuleName');
  const proc = rule.processes?.find((p) => p.trim());
  if (proc) return proc.trim();
  const dest = rule.dests?.find((d) => d.trim() && d.trim() !== '*');
  if (dest) return dest.trim();
  return t('rules.unnamedRule');
};

type CandidateProcess = SystemProcess & { fromTelemetry?: boolean };

const TARGET_DOT_COLORS: Record<string, string> = {
  green: 'bg-emerald-500',
  red: 'bg-rose-500',
  purple: 'bg-purple-500',
  cyan: 'bg-cyan-500',
  geekblue: 'bg-indigo-500',
  blue: 'bg-blue-500',
};

const summarizeItems = (
  items: string[],
  emptyLabel: string,
  unit: string,
  t: TFunction
): string => {
  if (items.length === 0) return emptyLabel;
  if (items.length === 1) return items[0];
  return t('ruleModal.summaryMore', { first: items[0], count: items.length, unit });
};

interface RuleModalProps {
  open: boolean;
  /** Existing rule when editing; null when creating a new rule. */
  editing?: RoutingRule | null;
  /** Optional pre-filled fields when creating a new rule (e.g. from Connections/Logs). */
  initialDraft?: Partial<RoutingRule> | null;
  /** Existing routing rules, enabling the "add to existing rule" mode. */
  rules?: RoutingRule[];
  proxies: ProxyNode[];
  proxyGraphs: ProxyGraph[];
  subscriptions: Subscription[];
  resolveTargetLabel: (id: string) => string;
  resolveTargetColor: (id: string) => string;
  onCancel: () => void;
  onSave: (rule: RoutingRule) => Promise<void>;
}

export const RuleModal: React.FC<RuleModalProps> = ({
  open,
  editing = null,
  initialDraft = null,
  rules = [],
  proxies,
  proxyGraphs,
  subscriptions,
  resolveTargetLabel,
  resolveTargetColor,
  onCancel,
  onSave,
}) => {
  const { token } = useThemeToken();
  const { message } = useApp();
  const { t } = useI18n();
  const [formName, setFormName] = useState('');
  const [formProcessesText, setFormProcessesText] = useState('');
  const [formDestsText, setFormDestsText] = useState('');
  const [formTarget, setFormTarget] = useState('DIRECT');
  const [formNote, setFormNote] = useState('');
  const [destMode, setDestMode] = useState<'custom' | 'subscription'>('custom');
  const [formSubId, setFormSubId] = useState('');
  const [formSubMode, setFormSubMode] = useState<'follow' | 'override'>('follow');
  const [formOverrideTarget, setFormOverrideTarget] = useState('');
  const [saving, setSaving] = useState(false);
  const [targetPickerOpen, setTargetPickerOpen] = useState(false);
  const [pickerFor, setPickerFor] = useState<'target' | 'override'>('target');

  // New enhancements: process autocomplete, tree/.app expansion, and append-to-rule mode
  const [actionMode, setActionMode] = useState<'create' | 'append'>('create');
  const [appendRuleId, setAppendRuleId] = useState('');
  const [availableProcesses, setAvailableProcesses] = useState<CandidateProcess[]>([]);
  const [loadingProcesses, setLoadingProcesses] = useState(false);
  const [autocompleteOpen, setAutocompleteOpen] = useState(false);
  const [processCaret, setProcessCaret] = useState(0);
  const [highlightedSuggestIdx, setHighlightedSuggestIdx] = useState(0);
  const [expandingRelated, setExpandingRelated] = useState(false);

  const processInputRef = useRef<HTMLTextAreaElement | null>(null);
  const suggestListRef = useRef<HTMLDivElement | null>(null);

  const isCatchAll = Boolean(editing && isCatchAllRule(editing));

  const latestRef = useRef({ proxies, proxyGraphs, subscriptions, rules });
  latestRef.current = { proxies, proxyGraphs, subscriptions, rules };

  useEffect(() => {
    if (!open) return;
    const { proxies: curProxies, proxyGraphs: curGraphs, subscriptions: curSubs } = latestRef.current;
    const defaultSub = curSubs.find((s) => (s.rules?.length || 0) > 0) || curSubs[0];
    setActionMode('create');
    setAppendRuleId('');
    setAutocompleteOpen(false);
    setProcessCaret(0);
    setHighlightedSuggestIdx(0);
    setExpandingRelated(false);

    if (editing) {
      setFormName(editing.name || '');
      setFormProcessesText(isCatchAll ? '' : (editing.processes || []).join('\n'));
      setFormDestsText(isCatchAll ? '*' : formatInitialDests(editing.dests));
      const initialFixedTarget =
        editing.target && !editing.target.startsWith('sub-policy:')
          ? editing.target
          : resolveDefaultRuleTarget(curProxies, curGraphs, curSubs);
      setFormTarget(initialFixedTarget);
      setFormNote(editing.note || '');
      if ((editing.subMode === 'follow' || editing.subMode === 'override') && editing.subscriptionId) {
        setDestMode('subscription');
        setFormSubId(editing.subscriptionId);
        setFormSubMode(editing.subMode);
        setFormOverrideTarget(editing.overrideTarget || resolveDefaultRuleTarget(curProxies, curGraphs, curSubs));
      } else {
        setDestMode('custom');
        setFormSubId(defaultSub?.id || '');
        setFormSubMode('follow');
        setFormOverrideTarget(resolveDefaultRuleTarget(curProxies, curGraphs, curSubs));
      }
    } else if (initialDraft) {
      setFormName(initialDraft.name || '');
      setFormProcessesText((initialDraft.processes || []).join('\n'));
      setFormDestsText(formatInitialDests(initialDraft.dests));
      const defTarget =
        initialDraft.target && isTargetAvailable(initialDraft.target, curProxies, curGraphs, curSubs)
          ? initialDraft.target
          : resolveDefaultRuleTarget(curProxies, curGraphs, curSubs);
      setFormTarget(defTarget);
      setFormNote(initialDraft.note || '');
      setDestMode('custom');
      setFormSubId(defaultSub?.id || '');
      setFormSubMode('follow');
      setFormOverrideTarget(defTarget);
    } else {
      const defTarget = resolveDefaultRuleTarget(curProxies, curGraphs, curSubs);
      setFormName('');
      setFormProcessesText('');
      setFormDestsText('');
      setFormTarget(defTarget);
      setFormNote('');
      setDestMode('custom');
      setFormSubId(defaultSub?.id || '');
      setFormSubMode('follow');
      setFormOverrideTarget(defTarget);
    }
    setTargetPickerOpen(false);
  }, [open, editing, initialDraft, isCatchAll]);

  // Fetch running OS processes + recently observed telemetry processes when modal opens.
  useEffect(() => {
    if (!open || isCatchAll) return;
    let cancelled = false;
    const isWails = isWailsRuntime();

    const buildMerged = (osProcs: SystemProcess[]): CandidateProcess[] => {
      const byKey = new Map<string, CandidateProcess>();
      for (const p of osProcs) {
        const name = (p.name || '').trim();
        if (!name || name.toLowerCase() === 'unknown') continue;
        const key = name.toLowerCase();
        if (!byKey.has(key)) {
          byKey.set(key, { ...p, name });
        }
      }

      const telemetry = useTelemetryStore.getState();
      const extraNames: string[] = [];
      for (const c of telemetry.connections) {
        if (c.process) extraNames.push(c.process);
      }
      for (const l of telemetry.connLogs) {
        if (l.process) extraNames.push(l.process);
      }
      if (!isWails) {
        for (const r of latestRef.current.rules) {
          for (const proc of r.processes || []) {
            if (proc && !proc.includes('*')) extraNames.push(proc);
          }
        }
      }

      for (const raw of extraNames) {
        const name = raw.trim();
        if (!name || name.toLowerCase() === 'unknown') continue;
        const key = name.toLowerCase();
        if (!byKey.has(key)) {
          byKey.set(key, { name, count: 0, fromTelemetry: true });
        }
      }

      return Array.from(byKey.values());
    };

    if (!isWails) {
      setAvailableProcesses(buildMerged([]));
      setLoadingProcesses(false);
      return;
    }

    setLoadingProcesses(true);
    setAvailableProcesses(buildMerged([]));
    api.rule
      .listProcesses()
      .then((osProcs) => {
        if (!cancelled) setAvailableProcesses(buildMerged(osProcs));
      })
      .catch(() => {
        if (!cancelled) setAvailableProcesses(buildMerged([]));
      })
      .finally(() => {
        if (!cancelled) setLoadingProcesses(false);
      });

    return () => {
      cancelled = true;
    };
  }, [open, isCatchAll]);

  const parsedProcesses = useMemo(() => parseRuleList(formProcessesText), [formProcessesText]);
  const parsedDests = useMemo(() => parseRuleList(formDestsText), [formDestsText]);

  const existingProcessSet = useMemo(
    () => new Set(parsedProcesses.map((p) => p.toLowerCase())),
    [parsedProcesses]
  );

  const activeToken = useMemo(
    () => getActiveTokenRange(formProcessesText, processCaret),
    [formProcessesText, processCaret]
  );

  const processSuggestions = useMemo(() => {
    if (!autocompleteOpen) return [];
    const q = activeToken.query.toLowerCase();
    if (!q) return [];

    const scored: Array<{ item: CandidateProcess; score: number }> = [];
    for (const p of availableProcesses) {
      const nameLower = p.name.toLowerCase();
      const bundleLower = (p.appBundle || '').toLowerCase();
      const bundleStem = bundleLower.replace(/\.app$/i, '');
      let score = -1;
      if (nameLower === q) {
        score = 0;
      } else if (nameLower.startsWith(q)) {
        score = 1;
      } else if (nameLower.includes(q)) {
        score = 2;
      } else if (
        bundleLower &&
        (bundleLower.startsWith(q) || bundleStem.startsWith(q) || bundleLower.includes(q))
      ) {
        score = 3;
      }
      if (score >= 0) {
        scored.push({ item: p, score });
      }
    }

    scored.sort((a, b) => {
      if (a.score !== b.score) return a.score - b.score;
      const aRunning = a.item.count > 0 ? 0 : 1;
      const bRunning = b.item.count > 0 ? 0 : 1;
      if (aRunning !== bRunning) return aRunning - bRunning;
      if (a.item.count !== b.item.count) return b.item.count - a.item.count;
      if (a.item.name.length !== b.item.name.length) return a.item.name.length - b.item.name.length;
      return a.item.name.toLowerCase().localeCompare(b.item.name.toLowerCase());
    });

    const top = scored.slice(0, 20).map((s) => s.item);
    if (top.length === 1 && top[0].name === activeToken.query) {
      return [];
    }
    return top;
  }, [autocompleteOpen, activeToken.query, availableProcesses]);

  const showProcessDropdown = !isCatchAll && autocompleteOpen && processSuggestions.length > 0;

  useEffect(() => {
    setHighlightedSuggestIdx(0);
  }, [activeToken.query, processSuggestions.length]);

  useEffect(() => {
    if (!showProcessDropdown || !suggestListRef.current) return;
    const activeEl = suggestListRef.current.querySelector<HTMLElement>(
      `[data-suggest-idx="${highlightedSuggestIdx}"]`
    );
    activeEl?.scrollIntoView({ block: 'nearest' });
  }, [highlightedSuggestIdx, showProcessDropdown]);

  const applyProcessSuggestion = (name: string) => {
    const before = formProcessesText.slice(0, activeToken.start);
    const after = formProcessesText.slice(activeToken.end);
    const nextText = `${before}${name}${after}`;
    const nextCaret = before.length + name.length;
    setFormProcessesText(nextText);
    setProcessCaret(nextCaret);
    setAutocompleteOpen(false);
    requestAnimationFrame(() => {
      const el = processInputRef.current;
      if (el) {
        el.focus();
        el.setSelectionRange(nextCaret, nextCaret);
      }
    });
  };

  const handleProcessKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (!showProcessDropdown) return;
    if (e.nativeEvent.isComposing || e.keyCode === 229) return;
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setHighlightedSuggestIdx((prev) => (prev + 1) % processSuggestions.length);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setHighlightedSuggestIdx((prev) => (prev - 1 + processSuggestions.length) % processSuggestions.length);
    } else if (e.key === 'Enter' || e.key === 'Tab') {
      const chosen = processSuggestions[highlightedSuggestIdx];
      if (chosen) {
        e.preventDefault();
        applyProcessSuggestion(chosen.name);
      }
    } else if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      setAutocompleteOpen(false);
    }
  };

  const handleExpandRelated = async () => {
    if (parsedProcesses.length === 0 || expandingRelated) return;
    if (!isWailsRuntime()) {
      message.info(t('ruleModal.expandUnavailable'));
      return;
    }
    setExpandingRelated(true);
    try {
      const res = await api.rule.expandRelatedProcesses(parsedProcesses);
      const seen = new Set(parsedProcesses.map((p) => p.toLowerCase()));
      const merged = [...parsedProcesses];
      let addedCount = 0;
      for (const proc of res.processes) {
        const clean = proc.trim();
        if (!clean) continue;
        const l = clean.toLowerCase();
        if (seen.has(l)) continue;
        seen.add(l);
        merged.push(clean);
        addedCount += 1;
      }
      if (addedCount > 0) {
        const nextText = merged.join('\n');
        setFormProcessesText(nextText);
        setProcessCaret(nextText.length);
        setAutocompleteOpen(false);
        message.success(t('ruleModal.expandAdded', { count: addedCount }));
      } else if (res.matchedPids > 0) {
        message.info(t('ruleModal.expandNoneMore'));
      } else {
        message.info(t('ruleModal.expandNotRunning'));
      }
    } catch (err) {
      message.error(t('ruleModal.expandFailed', { error: err instanceof Error ? err.message : String(err) }));
    } finally {
      setExpandingRelated(false);
    }
  };

  // Append-to-existing-rule mode
  const appendableRules = useMemo(() => rules.filter((r) => !isCatchAllRule(r)), [rules]);
  const isAppendMode = !editing && !isCatchAll && actionMode === 'append' && appendableRules.length > 0;

  const handleActionModeChange = (next: 'create' | 'append') => {
    setActionMode(next);
    if (next === 'append' && !appendRuleId && parsedProcesses.length > 0) {
      const seedsLower = parsedProcesses.map((p) => p.toLowerCase());
      const matched = appendableRules.find((r) => {
        const nameLower = getRuleOptionName(r, t).toLowerCase();
        if (seedsLower.some((s) => nameLower.includes(s) || s.includes(nameLower))) {
          return true;
        }
        return (r.processes || []).some((proc) => {
          const pl = proc.toLowerCase();
          return seedsLower.some((s) => pl === s || pl.includes(s) || s.includes(pl));
        });
      });
      if (matched) {
        setAppendRuleId(matched.id);
      }
    }
  };

  const ruleIndexMap = useMemo(() => {
    const map = new Map<string, number>();
    rules.forEach((r, idx) => map.set(r.id, idx));
    return map;
  }, [rules]);

  const appendOptions = useMemo(
    () =>
      appendableRules.map((r) => {
        const idx = ruleIndexMap.get(r.id) ?? 0;
        const name = getRuleOptionName(r, t);
        return {
          value: r.id,
          label: `#${idx + 1} ${name} · ${resolveTargetLabel(r.target)}`,
        };
      }),
    [appendableRules, resolveTargetLabel, ruleIndexMap, t]
  );

  const selectedAppendRule = useMemo(
    () => appendableRules.find((r) => r.id === appendRuleId) || null,
    [appendableRules, appendRuleId]
  );

  const appendDiff = useMemo(() => {
    if (!selectedAppendRule) {
      return { existing: [] as string[], newToAdd: [] as string[], alreadyInRule: [] as string[] };
    }
    const existing = selectedAppendRule.processes || [];
    const existingLower = new Set(existing.map((p) => p.toLowerCase()));
    const newToAdd: string[] = [];
    const alreadyInRule: string[] = [];
    for (const p of parsedProcesses) {
      if (existingLower.has(p.toLowerCase())) {
        alreadyInRule.push(p);
      } else {
        newToAdd.push(p);
      }
    }
    return { existing, newToAdd, alreadyInRule };
  }, [selectedAppendRule, parsedProcesses]);

  const handleSave = async () => {
    setSaving(true);
    try {
      if (isAppendMode && selectedAppendRule) {
        const mergedProcesses = [...(selectedAppendRule.processes || []), ...appendDiff.newToAdd];
        await onSave({
          ...selectedAppendRule,
          processes: mergedProcesses,
        });
        return;
      }

      const processes = isCatchAll ? [] : parsedProcesses;
      const dests = isCatchAll ? ['*'] : parsedDests;
      const isSubPolicy = destMode === 'subscription' && Boolean(formSubId);
      const payload: RoutingRule = {
        id: editing?.id || '',
        name: formName.trim(),
        processes,
        dests: isCatchAll || isSubPolicy ? ['*'] : dests.length ? dests : ['*'],
        target: isSubPolicy ? `sub-policy:${formSubId}` : formTarget,
        enabled: editing ? editing.enabled : true,
        hits: editing?.hits || 0,
        note: formNote.trim(),
        subscriptionId: isSubPolicy ? formSubId : '',
        subMode: isSubPolicy ? formSubMode : '',
        overrideTarget: isSubPolicy && formSubMode === 'override' ? formOverrideTarget : '',
        fallbackTarget: isSubPolicy ? editing?.fallbackTarget || 'DIRECT' : '',
      };
      await onSave(payload);
      if (!isSubPolicy) {
        setLastRuleTarget(formTarget);
      }
    } catch {
      // Error already toasted by onSave; keep modal open.
    } finally {
      setSaving(false);
    }
  };

  const selectedSub = subscriptions.find((s) => s.id === formSubId);
  const hasSpecificProcess = parsedProcesses.some((p) => p !== '*');
  const hasSpecificDest = parsedDests.some((d) => d !== '*');
  const isEmptyCustomMatcher = !isCatchAll && destMode === 'custom' && !hasSpecificProcess && !hasSpecificDest;
  const saveDisabled = isAppendMode
    ? !selectedAppendRule || parsedProcesses.length === 0 || appendDiff.newToAdd.length === 0
    : isEmptyCustomMatcher || (destMode === 'subscription' && !formSubId);
  const activeTargetId = isAppendMode && selectedAppendRule
    ? selectedAppendRule.subMode === 'override' && selectedAppendRule.overrideTarget
      ? selectedAppendRule.overrideTarget
      : selectedAppendRule.target
    : destMode === 'subscription' && formSubMode === 'override'
      ? formOverrideTarget
      : formTarget;
  const activeTargetDot = TARGET_DOT_COLORS[resolveTargetColor(activeTargetId)] || TARGET_DOT_COLORS.blue;

  const statusBadgeClass = (active: boolean) =>
    active ? 'text-[11px] text-[var(--primary)] font-medium' : 'text-[11px] opacity-55';

  const modalTitle = isCatchAll
    ? t('ruleModal.titleCatchAll')
    : editing
      ? t('ruleModal.titleEdit')
      : isAppendMode
        ? t('ruleModal.titleAppend')
        : t('ruleModal.titleAdd');

  const okText = isAppendMode ? t('ruleModal.appendSave') : t('ruleModal.save');

  return (
    <>
      <Modal
        open={open}
        width={560}
        title={modalTitle}
        okText={okText}
        cancelText={t('common.cancel')}
        confirmLoading={saving}
        okButtonProps={{ disabled: saveDisabled }}
        onCancel={onCancel}
        onOk={handleSave}
        destroyOnHidden
        styles={{ body: { paddingTop: 20, paddingBottom: 20 } }}
      >
        <div className="space-y-5 text-xs">
          {/* Mode Switcher when creating a rule and appendable rules exist */}
          {!editing && !isCatchAll && appendableRules.length > 0 && (
            <Segmented
              block
              value={actionMode}
              onChange={(v) => handleActionModeChange(v as 'create' | 'append')}
              options={[
                { label: t('ruleModal.actionCreate'), value: 'create' },
                { label: t('ruleModal.actionAppend'), value: 'append' },
              ]}
            />
          )}

          {/* A. Catch-All Info Banner */}
          {isCatchAll && (
            <div
              className="rounded-md px-3 py-2 flex items-start gap-2.5"
              style={{ backgroundColor: token.colorFillAlter }}
            >
              <Lock className="w-3.5 h-3.5 mt-0.5 shrink-0 opacity-60" />
              <div className="text-[11.5px] leading-relaxed opacity-80">
                {t('ruleModal.catchAllBanner')}
              </div>
            </div>
          )}

          {/* B. Step 1: Processes with Autocomplete & Parent/Child/.app Bundle Expansion */}
          {!isCatchAll && (
            <section className="space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <span className="w-4 h-4 rounded-full bg-[var(--primary)]/15 text-[var(--primary)] text-[10px] font-bold inline-flex items-center justify-center shrink-0">
                    1
                  </span>
                  <span className="font-semibold text-[12.5px]">{t('ruleModal.stepProcess')}</span>
                  {loadingProcesses && (
                    <Loader2 className="w-3 h-3 animate-spin opacity-45 shrink-0" aria-label={t('ruleModal.processLoading')} />
                  )}
                </div>
                <div className="flex items-center gap-2">
                  <Tooltip title={t('ruleModal.expandRelatedTip')}>
                    <Button
                      size="small"
                      disabled={parsedProcesses.length === 0 || expandingRelated}
                      loading={expandingRelated}
                      icon={!expandingRelated ? <GitFork className="w-3 h-3" /> : undefined}
                      onClick={handleExpandRelated}
                    >
                      {t('ruleModal.expandRelated')}
                    </Button>
                  </Tooltip>
                  <span className={statusBadgeClass(parsedProcesses.length > 0)}>
                    {parsedProcesses.length === 0
                      ? t('rules.anyProcess')
                      : t('ruleModal.processCount', { n: parsedProcesses.length })}
                  </span>
                </div>
              </div>

              <div className="relative">
                <Input.TextArea
                  ref={processInputRef}
                  autoSize={{ minRows: 3, maxRows: 6 }}
                  value={formProcessesText}
                  onChange={(e) => {
                    setFormProcessesText(e.target.value);
                    setProcessCaret(e.target.selectionStart ?? e.target.value.length);
                    setAutocompleteOpen(true);
                  }}
                  onFocus={(e) => {
                    setProcessCaret(e.target.selectionStart ?? e.target.value.length);
                    setAutocompleteOpen(true);
                  }}
                  onBlur={() => {
                    setAutocompleteOpen(false);
                  }}
                  onClick={(e) => {
                    const target = e.currentTarget;
                    setProcessCaret(target.selectionStart ?? target.value.length);
                    setAutocompleteOpen(true);
                  }}
                  onKeyUp={(e) => {
                    if (['ArrowDown', 'ArrowUp', 'Enter', 'Tab', 'Escape'].includes(e.key)) return;
                    const target = e.currentTarget;
                    setProcessCaret(target.selectionStart ?? target.value.length);
                  }}
                  onKeyDown={handleProcessKeyDown}
                  placeholder={t('ruleModal.processPlaceholder')}
                  className="font-mono"
                />

                {showProcessDropdown && (
                  <div
                    ref={suggestListRef}
                    role="listbox"
                    className="absolute left-0 right-0 top-full mt-1 z-30 max-h-[210px] overflow-y-auto rounded-[8px] border border-[var(--border-secondary)] bg-[var(--popover)] p-1 shadow-lg"
                  >
                    {processSuggestions.map((item, idx) => {
                      const active = idx === highlightedSuggestIdx;
                      const alreadyAdded = existingProcessSet.has(item.name.toLowerCase());
                      return (
                        <button
                          key={item.name.toLowerCase()}
                          type="button"
                          role="option"
                          aria-selected={active}
                          data-suggest-idx={idx}
                          onMouseDown={(e) => {
                            e.preventDefault();
                            applyProcessSuggestion(item.name);
                          }}
                          onMouseEnter={() => setHighlightedSuggestIdx(idx)}
                          className={`w-full flex items-center justify-between gap-2 px-2 py-1.5 rounded-[5px] text-left text-[12px] border-0 cursor-pointer transition-colors ${
                            active ? 'bg-[var(--fill-secondary)]' : 'bg-transparent hover:bg-[var(--fill-secondary)]'
                          }`}
                        >
                          <span className="font-mono truncate min-w-0 flex-1 text-[var(--foreground)]">
                            {renderHighlightedText(item.name, activeToken.query)}
                          </span>
                          <span className="flex items-center gap-1.5 shrink-0">
                            {item.appBundle && (
                              <span className="px-1.5 py-0.5 rounded text-[10px] bg-[var(--fill-tertiary)] text-[var(--muted-foreground)] max-w-[140px] truncate">
                                {item.appBundle}
                              </span>
                            )}
                            {item.count > 1 && (
                              <span className="text-[10.5px] font-mono opacity-55 tabular-nums">
                                ×{item.count}
                              </span>
                            )}
                            {item.fromTelemetry && item.count === 0 && (
                              <span className="text-[10px] opacity-50">
                                {t('ruleModal.processFromLogs')}
                              </span>
                            )}
                            {alreadyAdded && (
                              <span className="inline-flex items-center gap-0.5 text-[10px] text-[var(--primary)]">
                                <Check className="w-3 h-3" />
                                {t('ruleModal.processAddedTag')}
                              </span>
                            )}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            </section>
          )}

          {/* C. Append to Existing Rule Panel */}
          {isAppendMode ? (
            <section
              className="border-t pt-4 space-y-3.5"
              style={{ borderColor: token.colorBorderSecondary }}
            >
              <div className="flex items-center gap-2">
                <span className="w-4 h-4 rounded-full bg-[var(--primary)]/15 text-[var(--primary)] text-[10px] font-bold inline-flex items-center justify-center shrink-0">
                  2
                </span>
                <span className="font-semibold text-[12.5px]">{t('ruleModal.stepSelectRule')}</span>
              </div>

              <div className="space-y-1.5">
                <div className="opacity-75">{t('ruleModal.appendRuleLabel')}</div>
                <Select
                  className="w-full"
                  showSearch
                  value={appendRuleId || undefined}
                  onChange={(val) => setAppendRuleId(val)}
                  placeholder={t('ruleModal.appendRulePlaceholder')}
                  options={appendOptions}
                />
              </div>

              {selectedAppendRule && (
                <div
                  className="rounded-md p-3 space-y-2.5"
                  style={{ backgroundColor: token.colorFillAlter }}
                >
                  <div className="flex items-center justify-between gap-2 flex-wrap">
                    <div className="inline-flex items-center gap-1.5 font-medium min-w-0">
                      <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${activeTargetDot}`} />
                      <span className="truncate">{resolveTargetLabel(selectedAppendRule.target)}</span>
                    </div>
                    <span className="text-[11px] opacity-60 font-mono truncate max-w-[260px]">
                      {t('ruleModal.appendRuleDests', {
                        dests:
                          selectedAppendRule.subMode === 'follow' || selectedAppendRule.subMode === 'override'
                            ? t('ruleModal.modeSub')
                            : (selectedAppendRule.dests?.length ? selectedAppendRule.dests.join(', ') : '*'),
                      })}
                    </span>
                  </div>

                  {appendDiff.existing.length === 0 ? (
                    <div
                      className="text-[11px] leading-snug rounded px-2.5 py-1.5"
                      style={{ color: token.colorWarning, backgroundColor: token.colorBgContainer }}
                    >
                      {t('ruleModal.appendAnyProcessWarn')}
                    </div>
                  ) : (
                    <div className="space-y-1">
                      <div className="text-[11px] opacity-60">{t('ruleModal.appendCurrentProcesses')}</div>
                      <div className="flex flex-wrap gap-1">
                        {appendDiff.existing.map((proc) => (
                          <Tag key={proc} style={{ margin: 0 }} className="font-mono text-[11px]">
                            {proc}
                          </Tag>
                        ))}
                      </div>
                    </div>
                  )}

                  {appendDiff.newToAdd.length > 0 && (
                    <div className="space-y-1">
                      <div className="text-[11px] text-[var(--primary)] font-medium">
                        {t('ruleModal.appendNewProcesses', { n: appendDiff.newToAdd.length })}
                      </div>
                      <div className="flex flex-wrap gap-1">
                        {appendDiff.newToAdd.map((proc) => (
                          <Tag
                            key={proc}
                            color="processing"
                            style={{ margin: 0 }}
                            className="font-mono text-[11px] inline-flex items-center gap-0.5"
                          >
                            <Plus className="w-2.5 h-2.5" />
                            {proc}
                          </Tag>
                        ))}
                      </div>
                    </div>
                  )}

                  {appendDiff.alreadyInRule.length > 0 && (
                    <div className="text-[11px] opacity-55">
                      {t('ruleModal.appendSkippedExist', { list: appendDiff.alreadyInRule.join(', ') })}
                    </div>
                  )}
                </div>
              )}

              {parsedProcesses.length === 0 ? (
                <div
                  className="rounded-md px-3.5 py-2.5 text-[11px] leading-snug"
                  style={{ backgroundColor: token.colorFillAlter, color: token.colorWarning }}
                >
                  {t('ruleModal.appendNeedProcess')}
                </div>
              ) : selectedAppendRule && appendDiff.newToAdd.length === 0 ? (
                <div
                  className="rounded-md px-3.5 py-2.5 text-[11px] leading-snug"
                  style={{ backgroundColor: token.colorFillAlter, color: token.colorWarning }}
                >
                  {t('ruleModal.appendAllExist')}
                </div>
              ) : null}
            </section>
          ) : (
            <>
              {/* D. Step 2: Destinations & Outbound */}
              <section
                className="border-t pt-4 space-y-3.5"
                style={{ borderColor: token.colorBorderSecondary }}
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <span className="w-4 h-4 rounded-full bg-[var(--primary)]/15 text-[var(--primary)] text-[10px] font-bold inline-flex items-center justify-center shrink-0">
                      {isCatchAll ? '1' : '2'}
                    </span>
                    <span className="font-semibold text-[12.5px]">
                      {isCatchAll ? t('ruleModal.stepCatchAllTarget') : t('ruleModal.stepDestTarget')}
                    </span>
                  </div>

                  {isCatchAll && destMode === 'custom' ? (
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        onClick={() => setFormTarget('DIRECT')}
                        className={`inline-flex items-center gap-1 rounded px-2 py-0.5 text-[11px] border-0 transition-colors cursor-pointer ${
                          formTarget === 'DIRECT'
                            ? 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 font-medium'
                            : 'bg-transparent text-[var(--muted-foreground)] hover:bg-[var(--fill-secondary)] hover:text-emerald-600 dark:hover:text-emerald-400'
                        }`}
                      >
                        <Zap className="w-3 h-3" />
                        {t('common.directShort')}
                      </button>
                      <button
                        type="button"
                        onClick={() => setFormTarget('REJECT')}
                        className={`inline-flex items-center gap-1 rounded px-2 py-0.5 text-[11px] border-0 transition-colors cursor-pointer ${
                          formTarget === 'REJECT'
                            ? 'bg-rose-500/15 text-rose-600 dark:text-rose-400 font-medium'
                            : 'bg-transparent text-[var(--muted-foreground)] hover:bg-[var(--fill-secondary)] hover:text-rose-600 dark:hover:text-rose-400'
                        }`}
                      >
                        <Ban className="w-3 h-3" />
                        {t('common.rejectShort')}
                      </button>
                    </div>
                  ) : (
                    <span className="text-[11px] opacity-55">
                      {destMode === 'custom' ? t('ruleModal.destHintCustom') : t('ruleModal.destHintSub')}
                    </span>
                  )}
                </div>

                <Segmented
                  block
                  value={destMode}
                  onChange={(v) => setDestMode(v as 'custom' | 'subscription')}
                  options={[
                    { label: isCatchAll ? t('ruleModal.modeFixed') : t('ruleModal.modeCustom'), value: 'custom' },
                    {
                      label: subscriptions.length === 0 ? t('ruleModal.modeSubNone') : t('ruleModal.modeSub'),
                      value: 'subscription',
                      disabled: subscriptions.length === 0,
                    },
                  ]}
                />

                {isCatchAll && destMode === 'custom' ? (
                  <TargetPickerTrigger
                    label={resolveTargetLabel(formTarget)}
                    color={resolveTargetColor(formTarget)}
                    tooltip={t('ruleModal.clickSwitchTarget')}
                    onClick={() => {
                      setPickerFor('target');
                      setTargetPickerOpen(true);
                    }}
                  />
                ) : destMode === 'custom' ? (
                  <>
                    <div className="space-y-2">
                      <div className="flex items-center justify-between gap-2">
                        <span className="inline-flex items-center gap-1.5 font-medium opacity-85">
                          <Globe className="w-3.5 h-3.5 opacity-65" />
                          {t('ruleModal.destLabel')}
                        </span>
                        <span className={statusBadgeClass(parsedDests.length > 0)}>
                          {parsedDests.length === 0 ? t('ruleModal.allDests') : t('ruleModal.destCount', { n: parsedDests.length })}
                        </span>
                      </div>
                      <Input.TextArea
                        autoSize={{ minRows: 4, maxRows: 7 }}
                        value={formDestsText}
                        onChange={(e) => setFormDestsText(e.target.value)}
                        placeholder={t('ruleModal.destPlaceholder')}
                        className="font-mono"
                      />
                    </div>

                    <div className="space-y-2">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-medium opacity-85">{t('ruleModal.outboundPolicy')}</span>
                        <div className="flex items-center gap-1">
                          <button
                            type="button"
                            onClick={() => setFormTarget('DIRECT')}
                            className={`inline-flex items-center gap-1 rounded px-2 py-0.5 text-[11px] border-0 transition-colors cursor-pointer ${
                              formTarget === 'DIRECT'
                                ? 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 font-medium'
                                : 'bg-transparent text-[var(--muted-foreground)] hover:bg-[var(--fill-secondary)] hover:text-emerald-600 dark:hover:text-emerald-400'
                            }`}
                          >
                            <Zap className="w-3 h-3" />
                            {t('common.directShort')}
                          </button>
                          <button
                            type="button"
                            onClick={() => setFormTarget('REJECT')}
                            className={`inline-flex items-center gap-1 rounded px-2 py-0.5 text-[11px] border-0 transition-colors cursor-pointer ${
                              formTarget === 'REJECT'
                                ? 'bg-rose-500/15 text-rose-600 dark:text-rose-400 font-medium'
                                : 'bg-transparent text-[var(--muted-foreground)] hover:bg-[var(--fill-secondary)] hover:text-rose-600 dark:hover:text-rose-400'
                            }`}
                          >
                            <Ban className="w-3 h-3" />
                            {t('common.rejectShort')}
                          </button>
                        </div>
                      </div>
                      <TargetPickerTrigger
                        label={resolveTargetLabel(formTarget)}
                        color={resolveTargetColor(formTarget)}
                        tooltip={t('ruleModal.clickSwitchTarget')}
                        onClick={() => {
                          setPickerFor('target');
                          setTargetPickerOpen(true);
                        }}
                      />
                    </div>
                  </>
                ) : (
                  <>
                    <div className="space-y-2">
                      <div className="flex items-center justify-between gap-2">
                        <span className="inline-flex items-center gap-1.5 font-medium opacity-85">
                          <Layers className="w-3.5 h-3.5 opacity-65" />
                          {t('ruleModal.modeSub')}
                        </span>
                        {selectedSub && (
                          <span className={statusBadgeClass((selectedSub.rules?.length || 0) > 0)}>
                            {t('proxies.ruleCount', { n: selectedSub.rules?.length || 0 })}
                          </span>
                        )}
                      </div>
                      <Select
                        className="w-full"
                        value={formSubId || undefined}
                        onChange={setFormSubId}
                        placeholder={t('ruleModal.subSelectPlaceholder')}
                        options={subscriptions.map((sub) => ({
                          value: sub.id,
                          label: t('ruleModal.subOptionLabel', {
                            name: sub.name,
                            rules: sub.rules?.length || 0,
                            groups: sub.proxyGroups?.length || 0,
                          }),
                        }))}
                      />
                      {selectedSub && (selectedSub.rules?.length || 0) === 0 && (
                        <div className="pt-0.5 text-[11px]" style={{ color: token.colorWarning }}>
                          {t('ruleModal.subNoRulesWarn')}
                        </div>
                      )}
                    </div>

                    <div className="space-y-2">
                      <div className="font-medium opacity-85">{t('ruleModal.outboundPolicy')}</div>
                      <div className="space-y-1.5">
                        <button
                          type="button"
                          onClick={() => setFormSubMode('follow')}
                          className="w-full text-left rounded-md px-2 py-2 flex items-start gap-2.5 border-0 bg-transparent hover:bg-[var(--fill-secondary)]/60 transition-colors cursor-pointer"
                        >
                          <span
                            className={`mt-0.5 w-3.5 h-3.5 rounded-full border inline-flex items-center justify-center shrink-0 ${
                              formSubMode === 'follow' ? 'border-[var(--primary)]' : 'border-[var(--border)]'
                            }`}
                          >
                            {formSubMode === 'follow' && <span className="w-1.5 h-1.5 rounded-full bg-[var(--primary)]" />}
                          </span>
                          <span className="min-w-0">
                            <span className="block font-medium text-[12px] leading-snug">{t('ruleModal.subFollowTitle')}</span>
                            <span className="block text-[11px] opacity-60 mt-0.5">{t('ruleModal.subFollowDesc')}</span>
                          </span>
                        </button>

                        <div>
                          <button
                            type="button"
                            onClick={() => setFormSubMode('override')}
                            className="w-full text-left rounded-md px-2 py-2 flex items-start gap-2.5 border-0 bg-transparent hover:bg-[var(--fill-secondary)]/60 transition-colors cursor-pointer"
                          >
                            <span
                              className={`mt-0.5 w-3.5 h-3.5 rounded-full border inline-flex items-center justify-center shrink-0 ${
                                formSubMode === 'override' ? 'border-[var(--primary)]' : 'border-[var(--border)]'
                              }`}
                            >
                              {formSubMode === 'override' && <span className="w-1.5 h-1.5 rounded-full bg-[var(--primary)]" />}
                            </span>
                            <span className="min-w-0">
                              <span className="block font-medium text-[12px] leading-snug">{t('ruleModal.subOverrideTitle')}</span>
                              <span className="block text-[11px] opacity-60 mt-0.5">
                                {t('ruleModal.subOverrideDesc')}
                              </span>
                            </span>
                          </button>
                          {formSubMode === 'override' && (
                            <div className="pl-6 pt-1.5 pb-1 pr-1">
                              <TargetPickerTrigger
                                label={resolveTargetLabel(formOverrideTarget)}
                                color={resolveTargetColor(formOverrideTarget)}
                                tooltip={t('ruleModal.clickSwitchOutbound')}
                                onClick={() => {
                                  setPickerFor('override');
                                  setTargetPickerOpen(true);
                                }}
                              />
                            </div>
                          )}
                        </div>
                      </div>
                    </div>
                  </>
                )}
              </section>

              {/* E. Live Rule Summary Preview */}
              {isEmptyCustomMatcher ? (
                <div
                  className="rounded-md px-3.5 py-2.5 text-[11px] leading-snug"
                  style={{ backgroundColor: token.colorFillAlter, color: token.colorWarning }}
                >
                  {t('ruleModal.emptyMatcherWarn')}
                </div>
              ) : (
                <div
                  className="rounded-md px-3.5 py-2.5 flex flex-wrap items-center gap-1.5 text-[11px] leading-snug"
                  style={{ backgroundColor: token.colorFillAlter }}
                >
                  <span className="inline-flex items-center gap-1 text-[10.5px] opacity-55 mr-0.5 shrink-0">
                    <Sparkles className="w-3 h-3" />
                    {t('ruleModal.preview')}
                  </span>
                  {isCatchAll ? (
                    destMode === 'custom' ? (
                      <>
                        <span className="font-medium">{t('ruleModal.unmatchedTraffic')}</span>
                        <ArrowRight className="w-3 h-3 opacity-45 shrink-0" />
                        <span className="inline-flex items-center gap-1.5 font-medium">
                          <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${activeTargetDot}`} />
                          {resolveTargetLabel(formTarget)}
                        </span>
                      </>
                    ) : (
                      <>
                        <span className="font-medium">{t('ruleModal.unmatchedTraffic')}</span>
                        <ArrowRight className="w-3 h-3 opacity-45 shrink-0" />
                        <span className="opacity-65">{t('ruleModal.hits')}</span>
                        <span className="font-medium max-w-[160px] truncate">
                          {selectedSub?.name || t('ruleModal.noSubSelected')}
                        </span>
                        <ArrowRight className="w-3 h-3 opacity-45 shrink-0" />
                        {formSubMode === 'follow' ? (
                          <span className="font-medium">{t('ruleModal.bySubPolicy')}</span>
                        ) : (
                          <span className="inline-flex items-center gap-1.5 font-medium">
                            <span>{t('ruleModal.unifiedVia')}</span>
                            <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${activeTargetDot}`} />
                            <span className="max-w-[120px] truncate">{resolveTargetLabel(formOverrideTarget)}</span>
                            <span className="opacity-60 font-normal">{t('ruleModal.keepDirectReject')}</span>
                          </span>
                        )}
                      </>
                    )
                  ) : destMode === 'custom' ? (
                    <>
                      <span className="opacity-65">{t('ruleModal.when')}</span>
                      <span className="font-mono font-medium max-w-[160px] truncate">
                        {summarizeItems(parsedProcesses, t('ruleModal.allProcesses'), t('ruleModal.unitProcess'), t)}
                      </span>
                      <span className="opacity-65">{t('ruleModal.visits')}</span>
                      <span className="font-mono font-medium max-w-[180px] truncate">
                        {summarizeItems(parsedDests, t('ruleModal.allTargets'), t('ruleModal.unitDest'), t)}
                      </span>
                      <ArrowRight className="w-3 h-3 opacity-45 shrink-0" />
                      <span className="inline-flex items-center gap-1.5 font-medium max-w-[180px] truncate">
                        <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${activeTargetDot}`} />
                        <span className="truncate">{resolveTargetLabel(formTarget)}</span>
                      </span>
                    </>
                  ) : (
                    <>
                      <span className="opacity-65">{t('ruleModal.when')}</span>
                      <span className="font-mono font-medium max-w-[140px] truncate">
                        {summarizeItems(parsedProcesses, t('ruleModal.allProcesses'), t('ruleModal.unitProcess'), t)}
                      </span>
                      <span className="opacity-65">{t('ruleModal.hits')}</span>
                      <span className="font-medium max-w-[160px] truncate">
                        {selectedSub?.name || t('ruleModal.noSubSelected')}
                      </span>
                      <ArrowRight className="w-3 h-3 opacity-45 shrink-0" />
                      {formSubMode === 'follow' ? (
                        <span className="font-medium">{t('ruleModal.bySubPolicy')}</span>
                      ) : (
                        <span className="inline-flex items-center gap-1.5 font-medium">
                          <span>{t('ruleModal.unifiedVia')}</span>
                          <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${activeTargetDot}`} />
                          <span className="max-w-[120px] truncate">{resolveTargetLabel(formOverrideTarget)}</span>
                          <span className="opacity-60 font-normal">{t('ruleModal.keepDirectReject')}</span>
                        </span>
                      )}
                    </>
                  )}
                </div>
              )}

              {/* F. Optional Metadata */}
              <div
                className="border-t pt-4 grid grid-cols-2 gap-3.5"
                style={{ borderColor: token.colorBorderSecondary }}
              >
                <div>
                  <div className="mb-1.5 opacity-75">
                    {t('ruleModal.nameLabel')} <span className="opacity-55">{t('ruleModal.nameHint')}</span>
                  </div>
                  <Input
                    value={formName}
                    onChange={(e) => setFormName(e.target.value)}
                    placeholder={t('ruleModal.namePlaceholder')}
                    maxLength={60}
                  />
                </div>
                <div>
                  <div className="mb-1.5 opacity-75">
                    {t('ruleModal.noteLabel')} <span className="opacity-55">{t('ruleModal.noteHint')}</span>
                  </div>
                  <Input
                    value={formNote}
                    onChange={(e) => setFormNote(e.target.value)}
                    placeholder={t('ruleModal.notePlaceholder')}
                  />
                </div>
              </div>
            </>
          )}
        </div>
      </Modal>

      <TargetPickerModal
        open={targetPickerOpen}
        value={pickerFor === 'override' ? formOverrideTarget : formTarget}
        proxies={proxies}
        proxyGraphs={proxyGraphs}
        subscriptions={subscriptions}
        onSelect={(value) => {
          if (pickerFor === 'override') {
            setFormOverrideTarget(value);
          } else {
            setFormTarget(value);
          }
          setTargetPickerOpen(false);
        }}
        onCancel={() => setTargetPickerOpen(false)}
      />
    </>
  );
};
