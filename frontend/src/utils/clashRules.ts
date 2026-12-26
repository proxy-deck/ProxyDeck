import type {
  Subscription,
  SubscriptionRuleAddition,
  SubscriptionRuleOverride,
  SubscriptionRulePatch,
} from '../types';

export interface ParsedClashRule {
  valid: boolean;
  type: string;
  payload: string;
  target: string;
  params: string[];
  raw: string;
}

export const COMMON_CLASH_RULE_TYPES = [
  'DOMAIN-SUFFIX',
  'DOMAIN',
  'DOMAIN-KEYWORD',
  'DOMAIN-REGEX',
  'GEOSITE',
  'GEOIP',
  'IP-CIDR',
  'IP-CIDR6',
  'IP-ASN',
  'DST-PORT',
  'SRC-IP-CIDR',
  'PROCESS-NAME',
  'RULE-SET',
  'MATCH',
];

function splitClashRuleTokens(s: string): string[] {
  const parts: string[] = [];
  let buf = '';
  let depth = 0;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (ch === '(') {
      depth++;
      buf += ch;
    } else if (ch === ')') {
      if (depth > 0) depth--;
      buf += ch;
    } else if (ch === ',' && depth === 0) {
      parts.push(buf);
      buf = '';
    } else {
      buf += ch;
    }
  }
  parts.push(buf);
  return parts;
}

export function parseClashRule(raw: string): ParsedClashRule {
  const s = (raw || '').trim();
  if (!s || s.startsWith('#')) {
    return { valid: false, type: '', payload: '', target: '', params: [], raw: s };
  }
  const parts = splitClashRuleTokens(s);
  if (parts.length < 2) {
    return { valid: false, type: '', payload: '', target: '', params: [], raw: s };
  }
  const type = parts[0].trim().toUpperCase();
  if (type === 'MATCH') {
    const target = parts[1].trim();
    const params = parts
      .slice(2)
      .map((p) => p.trim())
      .filter(Boolean);
    return { valid: Boolean(target), type, payload: '', target, params, raw: s };
  }
  if (parts.length < 3) {
    return { valid: false, type, payload: '', target: '', params: [], raw: s };
  }
  const payload = parts[1].trim();
  const target = parts[2].trim();
  const params = parts
    .slice(3)
    .map((p) => p.trim())
    .filter(Boolean);
  return {
    valid: Boolean(type && target),
    type,
    payload,
    target,
    params,
    raw: s,
  };
}

export function formatClashRule(type: string, payload: string, target: string, params: string[] = []): string {
  const tp = type.trim().toUpperCase();
  const tgt = target.trim();
  const cleanParams = params.map((p) => p.trim()).filter(Boolean);
  if (tp === 'MATCH') {
    return [tp, tgt, ...cleanParams].filter(Boolean).join(',');
  }
  return [tp, payload.trim(), tgt, ...cleanParams].filter((v, idx) => idx < 3 || Boolean(v)).join(',');
}

export function clashRuleMatchKey(raw: string): string {
  const parsed = parseClashRule(raw);
  if (!parsed.valid) return (raw || '').trim();
  if (parsed.type === 'MATCH') return 'MATCH';
  return parsed.payload ? `${parsed.type},${parsed.payload}` : parsed.type;
}

export type SubRuleRowStatus = 'upstream' | 'modified' | 'disabled' | 'added' | 'orphaned';

export interface SubRuleDisplayRow {
  rowKey: string;
  /** 1-based effective evaluation priority; null when disabled. */
  effectiveIndex: number | null;
  status: SubRuleRowStatus;
  enabled: boolean;
  rule: string;
  origRule?: string;
  matchKey: string;
  parsed: ParsedClashRule;
  /** Present when status === 'added'. */
  additionId?: string;
  additionPosition?: 'top' | 'before-match' | 'bottom' | string;
  /** Present when status === 'modified' | 'disabled' | 'orphaned'. */
  overrideOrigRule?: string;
}

export interface SubRulePatchStats {
  modified: number;
  disabled: number;
  added: number;
  orphaned: number;
  totalDiffs: number;
  effectiveCount: number;
  upstreamCount: number;
}

export function buildSubscriptionRuleRows(
  upstream: string[] | undefined,
  patch: SubscriptionRulePatch | null | undefined
): { rows: SubRuleDisplayRow[]; stats: SubRulePatchStats } {
  const base = Array.isArray(upstream) ? upstream : [];
  const overrides: SubscriptionRuleOverride[] = Array.isArray(patch?.overrides) ? patch!.overrides! : [];
  const additions: SubscriptionRuleAddition[] = Array.isArray(patch?.additions) ? patch!.additions! : [];

  // Two-pass match mirroring Go's ApplySubscriptionRulePatch.
  const matchedOvIdx: number[] = new Array(base.length).fill(-1);
  const ovUsed: boolean[] = new Array(overrides.length).fill(false);

  const origToIdx = new Map<string, number[]>();
  overrides.forEach((ov, idx) => {
    const orig = (ov.origRule || '').trim();
    if (!orig) return;
    const list = origToIdx.get(orig) || [];
    list.push(idx);
    origToIdx.set(orig, list);
  });

  base.forEach((raw, i) => {
    const trimmed = raw.trim();
    const list = origToIdx.get(trimmed);
    if (list && list.length > 0) {
      const ovIdx = list.shift()!;
      matchedOvIdx[i] = ovIdx;
      ovUsed[ovIdx] = true;
    }
  });

  const mkToIdx = new Map<string, number[]>();
  overrides.forEach((ov, idx) => {
    if (ovUsed[idx]) return;
    const mk = (ov.matchKey || '').trim() || clashRuleMatchKey(ov.origRule);
    if (!mk) return;
    const list = mkToIdx.get(mk) || [];
    list.push(idx);
    mkToIdx.set(mk, list);
  });

  base.forEach((raw, i) => {
    if (matchedOvIdx[i] >= 0) return;
    const mk = clashRuleMatchKey(raw);
    const list = mkToIdx.get(mk);
    if (list && list.length > 0) {
      const ovIdx = list.shift()!;
      matchedOvIdx[i] = ovIdx;
      ovUsed[ovIdx] = true;
    }
  });

  const topAdds: SubRuleDisplayRow[] = [];
  const beforeMatchAdds: SubRuleDisplayRow[] = [];
  const bottomAdds: SubRuleDisplayRow[] = [];

  additions.forEach((add, idx) => {
    const rule = (add.rule || '').trim();
    if (!rule) return;
    const pos = add.position || 'top';
    const row: SubRuleDisplayRow = {
      rowKey: `add:${add.id || idx}`,
      effectiveIndex: null,
      status: 'added',
      enabled: Boolean(add.enabled),
      rule,
      matchKey: clashRuleMatchKey(rule),
      parsed: parseClashRule(rule),
      additionId: add.id || `add-${idx}`,
      additionPosition: pos,
    };
    if (pos === 'before-match') beforeMatchAdds.push(row);
    else if (pos === 'bottom') bottomAdds.push(row);
    else topAdds.push(row);
  });

  let modified = 0;
  let disabled = 0;
  const upstreamRows: SubRuleDisplayRow[] = [];
  let firstMatchIdx = -1;

  base.forEach((raw, idx) => {
    const trimmed = raw.trim();
    if (!trimmed) return;
    const ovIdx = matchedOvIdx[idx];
    let status: SubRuleRowStatus = 'upstream';
    let enabled = true;
    let effectiveRule = trimmed;
    let overrideOrigRule: string | undefined;

    if (ovIdx >= 0) {
      const ov = overrides[ovIdx];
      overrideOrigRule = ov.origRule;
      if (ov.disabled) {
        status = 'disabled';
        enabled = false;
        if (ov.rule && ov.rule.trim()) {
          effectiveRule = ov.rule.trim();
        }
        disabled++;
      } else if (ov.rule && ov.rule.trim() && ov.rule.trim() !== trimmed) {
        status = 'modified';
        effectiveRule = ov.rule.trim();
        modified++;
      }
    }

    const parsed = parseClashRule(effectiveRule);
    if (firstMatchIdx === -1 && enabled && parsed.valid && parsed.type === 'MATCH') {
      firstMatchIdx = upstreamRows.length;
    }

    upstreamRows.push({
      rowKey: `up:${idx}:${trimmed}`,
      effectiveIndex: null,
      status,
      enabled,
      rule: effectiveRule,
      origRule: trimmed,
      matchKey: clashRuleMatchKey(trimmed),
      parsed,
      overrideOrigRule,
    });
  });

  const orphanedRows: SubRuleDisplayRow[] = [];
  overrides.forEach((ov, idx) => {
    if (ovUsed[idx] || ov.disabled) return;
    const rule = (ov.rule || '').trim();
    if (!rule) return;
    orphanedRows.push({
      rowKey: `orphan:${idx}:${ov.origRule}`,
      effectiveIndex: null,
      status: 'orphaned',
      enabled: true,
      rule,
      origRule: ov.origRule,
      matchKey: (ov.matchKey || '').trim() || clashRuleMatchKey(ov.origRule),
      parsed: parseClashRule(rule),
      overrideOrigRule: ov.origRule,
    });
  });

  const merged: SubRuleDisplayRow[] = [...topAdds];
  if (firstMatchIdx >= 0) {
    merged.push(
      ...upstreamRows.slice(0, firstMatchIdx),
      ...orphanedRows,
      ...beforeMatchAdds,
      ...upstreamRows.slice(firstMatchIdx)
    );
  } else {
    merged.push(...upstreamRows, ...orphanedRows, ...beforeMatchAdds);
  }
  merged.push(...bottomAdds);

  let effectiveCount = 0;
  for (const row of merged) {
    if (row.enabled) {
      effectiveCount++;
      row.effectiveIndex = effectiveCount;
    } else {
      row.effectiveIndex = null;
    }
  }

  return {
    rows: merged,
    stats: {
      modified,
      disabled,
      added: additions.length,
      orphaned: orphanedRows.length,
      totalDiffs: modified + disabled + additions.length + orphanedRows.length,
      effectiveCount,
      upstreamCount: base.length,
    },
  };
}

export function countTotalEffectiveSubRules(subscriptions: Subscription[]): number {
  return subscriptions.reduce(
    (sum, sub) => sum + buildSubscriptionRuleRows(sub.rules, sub.rulePatch).stats.effectiveCount,
    0
  );
}
