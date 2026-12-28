import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Background,
  BackgroundVariant,
  Controls,
  Handle,
  MarkerType,
  MiniMap,
  Position,
  ReactFlow,
  ReactFlowProvider,
  SelectionMode,
  useEdgesState,
  useNodesState,
  useReactFlow,
  useUpdateNodeInternals,
  type Connection,
  type Edge,
  type Node,
  type NodeProps,
  type OnConnect,
  type OnEdgesDelete,
  type OnNodeDrag,
  type OnNodesDelete,
  type OnSelectionChangeFunc,
} from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import {
  AlertCircle,
  AlertTriangle,
  ArrowLeft,
  Ban,
  BoxSelect,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Copy,
  Crosshair,
  Eye,
  EyeOff,
  GitBranch,
  Globe,
  Laptop,
  Layers,
  LayoutGrid,
  Link2,
  Loader2,
  Lock,
  Maximize2,
  Minimize2,
  PanelLeftClose,
  PanelLeftOpen,
  PanelRightClose,
  PanelRightOpen,
  Play,
  Plus,
  Radar,
  Save,
  Scale,
  Search,
  Square,
  Trash2,
  Workflow,
  Zap,
} from 'lucide-react';
import {
  Button,
  Checkbox,
  Input,
  InputNumber,
  Modal,
  Popover,
  Segmented,
  Select,
  Switch,
  Tag,
  useApp,
  useThemeToken,
} from './ui';
import { CopyButton } from './CopyButton';
import { api, isWailsRuntime } from '../api/client';
import {
  GRAPH_ENTRY_NODE_ID,
  GRAPH_EXIT_NODE_ID,
  type GraphCanvasNode,
  type GraphEdge,
  type GraphEdgeTestStatus,
  type GraphNodeTestStatus,
  type GraphProbeConfig,
  type GraphRuntimeState,
  type GraphTestOptions,
  type GraphTestProgress,
  type GraphTestResult,
  type ProxyGraph,
  type ProxyGraphKind,
  type ProxyNode,
  type Subscription,
} from '../types';
import {
  buildSequentialChainEdges,
  chainColumnCount,
  chainEdgeCreatesLoop,
  computeAutoLayout,
  computeChainHandleOrientations,
  computePortPositionsFromNodes,
  inspectGraphWiring,
  wouldCreateCycle,
} from '../utils/graph';
import { zhCollator } from '../utils/sort';
import { latencyColorClass, latencyErrorLabel, protocolColor } from '../utils/format';
import { useI18n, type TFunction } from '../i18n';

// ---------- Custom React Flow Node Data ----------

interface PortNodeData extends Record<string, unknown> {
  label: string;
  sourcePosition?: Position;
  targetPosition?: Position;
  testStatus?: 'testing' | 'passed' | 'failed';
}

interface CanvasProxyNodeData extends Record<string, unknown> {
  canvasNode: GraphCanvasNode;
  proxy?: ProxyNode;
  displayName: string;
  subtitle: string;
  protocol?: string;
  latency?: number;
  missing: boolean;
  isLBParent: boolean;
  isActiveBranch: boolean;
  isTraced: boolean;
  testStatus?: GraphNodeTestStatus;
  sourcePosition?: Position;
  targetPosition?: Position;
}

interface CanvasGraphNodeData extends Record<string, unknown> {
  canvasNode: GraphCanvasNode;
  subGraph?: ProxyGraph;
  subState?: GraphRuntimeState;
  displayName: string;
  missing: boolean;
  isLBParent: boolean;
  isActiveBranch: boolean;
  isTraced: boolean;
  instanceKey: string;
  canExpand: boolean;
  onToggleExpand: (instanceKey: string) => void;
  onDrillIn: (graphId: string) => void;
  testStatus?: GraphNodeTestStatus;
  sourcePosition?: Position;
  targetPosition?: Position;
}

interface ExpandedSubGraphData extends Record<string, unknown> {
  canvasNode: GraphCanvasNode;
  subGraph: ProxyGraph;
  subState?: GraphRuntimeState;
  displayName: string;
  isLBParent: boolean;
  isActiveBranch: boolean;
  isTraced: boolean;
  isDark: boolean;
  instanceKey: string;
  onToggleExpand: (instanceKey: string) => void;
  onDrillIn: (graphId: string) => void;
  testStatus?: GraphNodeTestStatus;
  sourcePosition?: Position;
  targetPosition?: Position;
}

interface InnerProxyCardData extends Record<string, unknown> {
  canvasNode: GraphCanvasNode;
  displayName: string;
  subtitle: string;
  protocol?: string;
  latency?: number;
  lastError?: string;
  missing: boolean;
  isLBParent: boolean;
  isActiveBranch: boolean;
  isTraced: boolean;
  testStatus?: GraphNodeTestStatus;
  sourcePosition?: Position;
  targetPosition?: Position;
}

const formatNodeErrorTitle = (rawError: string, tr: TFunction) =>
  `${latencyErrorLabel(rawError, tr)}\n${rawError}`;

const MAX_EXPAND_DEPTH = 4;

// ---------- Layout constants for inline sub-graph expansion ----------
const TOP_PROXY_W = 216;
const TOP_PROXY_H = 88;
const TOP_SUB_W = 248;
const TOP_SUB_H = 102;
const ENTRY_W = 84;
const ENTRY_H = 84;

const INNER_PROXY_W = 236;
const INNER_PROXY_H = 54;
const INNER_SUB_W = 232;
const INNER_SUB_H = 96;
const SUB_PORT_W = 34;
const SUB_PORT_H = 24;
const SUB_HEADER_H = 42;
const SUB_PAD_X = 20;
const SUB_PAD_Y = 16;
const SUB_GAP_X = 36;
const SUB_GAP_Y = 10;

// ---------- Custom Nodes ----------

const EntryPortNode: React.FC<NodeProps<Node<PortNodeData>>> = ({ data }) => {
  const { token } = useThemeToken();
  const { t } = useI18n();
  return (
    <>
      <div
        className="relative w-[82px] h-[82px] rounded-[18px] border-2 flex flex-col items-center justify-center gap-1.5 shadow-sm select-none"
        style={{
          backgroundColor: token.colorSuccessBg,
          borderColor: token.colorSuccess,
          color: token.colorSuccessText,
        }}
      >
        <span
          className="pointer-events-none absolute top-2 right-2 w-2 h-2 rounded-full"
          style={{ backgroundColor: token.colorSuccess }}
        />
        <span
          className="w-9 h-9 rounded-[11px] flex items-center justify-center shrink-0"
          style={{ backgroundColor: 'color-mix(in srgb, var(--success) 16%, transparent)' }}
        >
          <Laptop className="w-[19px] h-[19px]" strokeWidth={2} />
        </span>
        <span className="text-[11px] font-semibold leading-none whitespace-nowrap">{t('graph.entry')}</span>
      </div>
      <Handle
        type="source"
        position={data.sourcePosition ?? Position.Right}
        style={{ backgroundColor: token.colorSuccess, borderColor: token.colorBgContainer }}
      />
    </>
  );
};

const ExitPortNode: React.FC<NodeProps<Node<PortNodeData>>> = ({ data }) => {
  const { token } = useThemeToken();
  const { t } = useI18n();
  const isTesting = data.testStatus === 'testing';
  const isPassed = data.testStatus === 'passed';
  const isFailed = data.testStatus === 'failed';
  const borderColor = isFailed
    ? token.colorError
    : isPassed
    ? token.colorSuccess
    : token.colorPrimary;
  const bgColor = isFailed
    ? token.colorErrorBg
    : isPassed
    ? token.colorSuccessBg
    : token.colorInfoBg;
  const textColor = isFailed
    ? token.colorErrorText
    : isPassed
    ? token.colorSuccessText
    : token.colorInfoText;
  return (
    <>
      <Handle
        type="target"
        position={data.targetPosition ?? Position.Left}
        style={{ backgroundColor: borderColor, borderColor: token.colorBgContainer }}
      />
      <div
        className={`relative w-[84px] h-[84px] rounded-full border-2 flex flex-col items-center justify-center gap-1 shadow-sm select-none transition-colors ${
          isTesting ? 'graph-node-testing' : isFailed ? 'graph-node-failed' : ''
        }`}
        style={{
          backgroundColor: bgColor,
          borderColor,
          color: textColor,
          boxShadow: isPassed
            ? '0 0 0 3px color-mix(in srgb, var(--success) 25%, transparent)'
            : undefined,
        }}
      >
        <span
          className="pointer-events-none absolute inset-[5px] rounded-full border border-dashed opacity-45"
          style={{ borderColor }}
        />
        {isTesting ? (
          <Loader2 className="w-5 h-5 animate-spin shrink-0" />
        ) : isPassed ? (
          <CheckCircle2 className="w-5 h-5 shrink-0" />
        ) : isFailed ? (
          <AlertCircle className="w-5 h-5 shrink-0" />
        ) : (
          <Radar className="w-5 h-5 shrink-0" />
        )}
        <span className="text-[11px] font-semibold leading-none whitespace-nowrap">{t('graph.exit')}</span>
      </div>
    </>
  );
};

const ProxyCanvasNodeView: React.FC<NodeProps<Node<CanvasProxyNodeData>>> = ({
  data,
  selected,
}) => {
  const { token } = useThemeToken();
  const { t } = useI18n();
  const {
    canvasNode,
    proxy,
    displayName,
    subtitle,
    protocol,
    latency,
    missing,
    isLBParent,
    isActiveBranch,
    isTraced,
    testStatus,
    targetPosition = Position.Left,
    sourcePosition = Position.Right,
  } = data;
  const isSpecialDirect = canvasNode.targetId === 'DIRECT';
  const isSpecialReject = canvasNode.targetId === 'REJECT';

  const tState = testStatus?.status;
  const isTestingNode = tState === 'testing';
  const isPassedNode = tState === 'passed';
  const isFailedNode = tState === 'failed';
  const isSkippedNode = tState === 'skipped';
  const isFailedRed = isFailedNode && !isLBParent;
  const isPassedHighlight = (isPassedNode || isTraced) && !isLBParent;
  const isActiveHighlight = isActiveBranch && !canvasNode.disabled && !isFailedNode && !missing;
  const isTimedOut =
    !isTestingNode &&
    !isPassedNode &&
    !missing &&
    !isSpecialDirect &&
    !isSpecialReject &&
    ((isLBParent && isFailedNode) || (!isFailedNode && latency !== undefined && latency < 0));
  const rawError = isFailedNode
    ? (testStatus?.error || proxy?.lastError || '').trim()
    : isTimedOut
    ? (proxy?.lastError || '').trim()
    : '';
  const errorShortLabel = rawError ? latencyErrorLabel(rawError, t) : t('common.timeout');

  const borderColor = isFailedRed
    ? token.colorError
    : isTestingNode
    ? token.colorPrimary
    : isActiveHighlight
    ? token.colorSuccess
    : isPassedHighlight
    ? token.colorSuccess
    : missing
    ? token.colorError
    : selected
    ? token.colorPrimary
    : isTimedOut
    ? token.colorBorderSecondary
    : token.colorBorder;

  const boxShadow = isFailedRed
    ? '0 0 0 3px color-mix(in srgb, var(--destructive) 26%, transparent)'
    : isTestingNode
    ? undefined
    : isActiveHighlight
    ? '0 0 0 3px color-mix(in srgb, var(--success) 28%, transparent), 0 4px 14px color-mix(in srgb, var(--success) 20%, transparent)'
    : isPassedHighlight
    ? '0 0 0 3px color-mix(in srgb, var(--success) 22%, transparent)'
    : selected
    ? '0 0 0 2px color-mix(in srgb, var(--primary) 24%, transparent)'
    : undefined;

  const cardBody = (
    <div
      className={`w-[216px] rounded-[10px] border px-3 py-2.5 transition-[border-color,background-color] ${
        isTestingNode ? 'graph-node-testing' : isFailedRed ? 'graph-node-failed' : ''
      }`}
      style={{
        backgroundColor:
          missing || isFailedRed
            ? token.colorErrorBg
            : isTestingNode
            ? token.colorInfoBg
            : isActiveHighlight
            ? token.colorSuccessBg
            : isTimedOut
            ? token.colorFillAlter
            : token.colorBgContainer,
        borderColor,
        borderWidth: isFailedRed || isTestingNode || isActiveHighlight || isPassedHighlight || selected ? 2 : 1,
        opacity: canvasNode.disabled ? 0.5 : isSkippedNode ? 0.58 : isTimedOut ? 0.55 : 1,
        boxShadow,
      }}
    >
      <Handle type="target" position={targetPosition} />
      <div className="flex items-start justify-between gap-1.5 min-w-0">
        <div className="flex items-center gap-1.5 min-w-0">
          {isTestingNode ? (
            <Loader2 className="w-3.5 h-3.5 shrink-0 animate-spin" style={{ color: token.colorPrimary }} />
          ) : isFailedRed ? (
            <AlertCircle className="w-3.5 h-3.5 shrink-0" style={{ color: token.colorError }} />
          ) : isPassedHighlight ? (
            <CheckCircle2 className="w-3.5 h-3.5 shrink-0" style={{ color: token.colorSuccess }} />
          ) : missing ? (
            <AlertTriangle className="w-3.5 h-3.5 shrink-0" style={{ color: token.colorError }} />
          ) : isSpecialDirect ? (
            <Zap className="w-3.5 h-3.5 shrink-0 text-[#389e0d]" />
          ) : isSpecialReject ? (
            <Ban className="w-3.5 h-3.5 shrink-0 text-[#cf1322]" />
          ) : (
            <Globe className="w-3.5 h-3.5 shrink-0" style={{ color: isTimedOut ? token.colorTextTertiary : token.colorPrimary }} />
          )}
          <span
            className="text-[12px] font-semibold truncate leading-tight"
            style={{ color: missing || isFailedRed ? token.colorErrorText : isTimedOut ? token.colorTextTertiary : token.colorText }}
            title={displayName}
          >
            {displayName}
          </span>
        </div>
        {isLBParent && (canvasNode.weight || 1) > 1 && (
          <Tag color="geekblue" style={{ margin: 0, fontSize: 10, lineHeight: '16px', paddingInline: 4 }}>
            ×{canvasNode.weight}
          </Tag>
        )}
      </div>

      <div
        className="text-[11px] font-mono truncate mt-1"
        style={{ color: missing || isFailedRed ? token.colorErrorText : token.colorTextSecondary }}
        title={subtitle}
      >
        {missing ? t('graph.missingNodeDetail') : subtitle}
      </div>

      <div className="flex items-center justify-between gap-1.5 mt-2">
        <div className="flex items-center gap-1 min-w-0 flex-wrap">
          {isTestingNode ? (
            <Tag color="processing" style={{ margin: 0, fontSize: 10, lineHeight: '16px', paddingInline: 5 }}>
              {t('graph.statusTesting')}
            </Tag>
          ) : isPassedHighlight ? (
            <Tag color="success" style={{ margin: 0, fontSize: 10, lineHeight: '16px', paddingInline: 5 }}>
              {t('graph.statusPassed')}
            </Tag>
          ) : isFailedRed ? (
            <Tag color="error" style={{ margin: 0, fontSize: 10, lineHeight: '16px', paddingInline: 5 }}>
              {t('graph.statusFailed')}
            </Tag>
          ) : isSkippedNode ? (
            <Tag style={{ margin: 0, fontSize: 10, lineHeight: '16px', paddingInline: 5 }}>
              {t('graph.statusSkipped')}
            </Tag>
          ) : null}
          {missing ? (
            <Tag color="error" style={{ margin: 0, fontSize: 10, lineHeight: '16px', paddingInline: 5 }}>
              {t('graph.nodeInvalid')}
            </Tag>
          ) : protocol ? (
            <Tag
              color={protocolColor(protocol)}
              style={{ margin: 0, fontSize: 10, lineHeight: '16px', paddingInline: 5 }}
            >
              {protocol}
            </Tag>
          ) : null}
          {canvasNode.disabled && (
            <Tag style={{ margin: 0, fontSize: 10, lineHeight: '16px', paddingInline: 5 }}>
              {t('common.disabled')}
            </Tag>
          )}
          {isActiveHighlight && (
            <Tag color="success" style={{ margin: 0, fontSize: 10, lineHeight: '16px', paddingInline: 5, fontWeight: 600 }}>
              {t('common.active')}
            </Tag>
          )}
        </div>
        {isPassedNode && (testStatus?.latency || 0) > 0 ? (
          <span className={`font-mono text-[11px] font-semibold tabular-nums shrink-0 ${latencyColorClass(testStatus!.latency!)}`}>
            {testStatus!.latency}ms
          </span>
        ) : isFailedNode && isLBParent ? (
          <span
            className={`font-mono text-[11px] tabular-nums shrink-0 opacity-75 ${
              rawError ? 'underline decoration-dotted underline-offset-2' : ''
            }`}
          >
            {errorShortLabel}
          </span>
        ) : !missing && !isSpecialDirect && !isSpecialReject && latency !== undefined ? (
          <span
            className={`font-mono text-[11px] tabular-nums shrink-0 ${latencyColorClass(latency)} ${
              latency < 0 && rawError ? 'underline decoration-dotted underline-offset-2' : ''
            }`}
          >
            {latency > 0 ? `${latency}ms` : latency < 0 ? errorShortLabel : '—'}
          </span>
        ) : null}
      </div>

      {isFailedRed && rawError && (
        <div
          className="mt-1.5 rounded-[5px] border px-1.5 py-1 text-[10px] font-mono leading-tight line-clamp-2 break-all"
          style={{
            backgroundColor: 'rgba(239, 68, 68, 0.08)',
            borderColor: token.colorErrorBorder,
            color: token.colorErrorText,
          }}
        >
          {rawError}
        </div>
      )}
      <Handle type="source" position={sourcePosition} />
    </div>
  );

  if (rawError) {
    return <div title={formatNodeErrorTitle(rawError, t)}>{cardBody}</div>;
  }
  return cardBody;
};

const SubGraphCanvasNodeView: React.FC<NodeProps<Node<CanvasGraphNodeData>>> = ({
  data,
  selected,
}) => {
  const { token } = useThemeToken();
  const { t } = useI18n();
  const {
    canvasNode,
    subGraph,
    subState,
    displayName,
    missing,
    isLBParent,
    isActiveBranch,
    isTraced,
    instanceKey,
    canExpand,
    onToggleExpand,
    onDrillIn,
    testStatus,
    targetPosition = Position.Left,
    sourcePosition = Position.Right,
  } = data;
  const isChain = subGraph?.kind === 'chain';
  const accent = isChain ? '#722ed1' : '#0891b2';

  const tState = testStatus?.status;
  const isTestingNode = tState === 'testing';
  const isPassedNode = tState === 'passed';
  const isFailedNode = tState === 'failed';
  const isSkippedNode = tState === 'skipped';
  const isFailedRed = isFailedNode && !isLBParent;
  const isPassedHighlight = (isPassedNode || isTraced) && !isLBParent;
  const isActiveHighlight = isActiveBranch && !canvasNode.disabled && !isFailedNode && !missing;
  const isTimedOut =
    !isTestingNode &&
    !isPassedNode &&
    !missing &&
    ((isLBParent && isFailedNode) || (!isFailedNode && (subState?.latency ?? 0) < 0));

  const borderColor = isFailedRed
    ? token.colorError
    : isTestingNode
    ? token.colorPrimary
    : isActiveHighlight
    ? token.colorSuccess
    : isPassedHighlight
    ? token.colorSuccess
    : missing
    ? token.colorError
    : selected
    ? accent
    : isTimedOut
    ? token.colorBorderSecondary
    : accent;

  const boxShadow = isFailedRed
    ? '0 0 0 3px color-mix(in srgb, var(--destructive) 26%, transparent)'
    : isTestingNode
    ? undefined
    : isActiveHighlight
    ? '0 0 0 3px color-mix(in srgb, var(--success) 28%, transparent), 0 4px 14px color-mix(in srgb, var(--success) 20%, transparent)'
    : isPassedHighlight
    ? '0 0 0 3px color-mix(in srgb, var(--success) 22%, transparent)'
    : selected
    ? `0 0 0 2px ${accent}38`
    : undefined;

  const lat = isPassedNode && (testStatus?.latency || 0) > 0 ? testStatus!.latency! : subState?.latency ?? 0;
  const rawError = isFailedNode
    ? (testStatus?.error || subState?.error || '').trim()
    : isTimedOut
    ? (subState?.error || '').trim()
    : '';

  const cardBody = (
    <div
      className={`w-[248px] rounded-[10px] border-2 px-3 py-2.5 transition-[border-color,background-color] ${
        isTestingNode ? 'graph-node-testing' : isFailedRed ? 'graph-node-failed' : ''
      }`}
      style={{
        backgroundColor:
          missing || isFailedRed
            ? token.colorErrorBg
            : isTestingNode
            ? token.colorInfoBg
            : isActiveHighlight
            ? token.colorSuccessBg
            : isTimedOut
            ? token.colorFillAlter
            : token.colorBgContainer,
        borderColor,
        opacity: canvasNode.disabled ? 0.5 : isSkippedNode ? 0.58 : isTimedOut ? 0.55 : 1,
        boxShadow,
      }}
    >
      <Handle type="target" position={targetPosition} style={{ backgroundColor: isFailedRed ? token.colorError : accent }} />
      <div className="flex items-start justify-between gap-1.5 min-w-0">
        <div className="flex items-center gap-1.5 min-w-0">
          {isTestingNode ? (
            <Loader2 className="w-4 h-4 shrink-0 animate-spin" style={{ color: token.colorPrimary }} />
          ) : isFailedNode ? (
            <AlertCircle className="w-4 h-4 shrink-0" style={{ color: token.colorError }} />
          ) : isPassedNode ? (
            <CheckCircle2 className="w-4 h-4 shrink-0" style={{ color: token.colorSuccess }} />
          ) : missing ? (
            <AlertTriangle className="w-4 h-4 shrink-0" style={{ color: token.colorError }} />
          ) : isChain ? (
            <GitBranch className="w-4 h-4 shrink-0" style={{ color: accent }} />
          ) : (
            <Scale className="w-4 h-4 shrink-0" style={{ color: accent }} />
          )}
          <span
            className="text-[13px] font-semibold truncate leading-tight"
            style={{ color: missing || isFailedNode ? token.colorErrorText : token.colorText }}
            title={displayName}
          >
            {displayName}
          </span>
        </div>
        {isLBParent && (canvasNode.weight || 1) > 1 && (
          <Tag color="geekblue" style={{ margin: 0, fontSize: 10, lineHeight: '16px', paddingInline: 4 }}>
            ×{canvasNode.weight}
          </Tag>
        )}
      </div>

      <div className="flex items-center gap-1.5 mt-2 flex-wrap">
        {isTestingNode ? (
          <Tag color="processing" style={{ margin: 0, fontSize: 10, lineHeight: '16px', paddingInline: 5 }}>
            {t('graph.statusTesting')}
          </Tag>
        ) : isPassedNode ? (
          <Tag color="success" style={{ margin: 0, fontSize: 10, lineHeight: '16px', paddingInline: 5 }}>
            {t('graph.statusPassed')}
          </Tag>
        ) : isFailedNode ? (
          <Tag color="error" style={{ margin: 0, fontSize: 10, lineHeight: '16px', paddingInline: 5 }}>
            {t('graph.statusFailed')}
          </Tag>
        ) : isSkippedNode ? (
          <Tag style={{ margin: 0, fontSize: 10, lineHeight: '16px', paddingInline: 5 }}>
            {t('graph.statusSkipped')}
          </Tag>
        ) : null}
        {missing ? (
          <Tag color="error" style={{ margin: 0, fontSize: 10, lineHeight: '16px', paddingInline: 5 }}>
            {t('graph.subGraphMissing')}
          </Tag>
        ) : (
          <>
            <Tag
              color={isChain ? 'purple' : 'cyan'}
              style={{ margin: 0, fontSize: 10, lineHeight: '16px', paddingInline: 5 }}
            >
              {isChain ? t('graph.chainSubGraph') : t('graph.lbSubGraph')}
            </Tag>
            <Tag
              color={subState?.ready ? 'success' : 'warning'}
              style={{ margin: 0, fontSize: 10, lineHeight: '16px', paddingInline: 5 }}
            >
              {subState?.ready ? t('common.ready') : t('common.draft')}
            </Tag>
          </>
        )}
        {canvasNode.disabled && (
          <Tag style={{ margin: 0, fontSize: 10, lineHeight: '16px', paddingInline: 5 }}>
            {t('common.disabled')}
          </Tag>
        )}
      </div>

      {isFailedNode && rawError && (
        <div
          className="mt-1.5 rounded-[5px] border px-1.5 py-1 text-[10px] font-mono leading-tight line-clamp-2 break-all"
          style={{
            backgroundColor: 'rgba(239, 68, 68, 0.08)',
            borderColor: token.colorErrorBorder,
            color: token.colorErrorText,
          }}
        >
          {rawError}
        </div>
      )}

      <div
        className="mt-2 pt-1.5 border-t flex items-center justify-between gap-2 text-[11px]"
        style={{ borderColor: token.colorBorderSecondary, color: token.colorTextSecondary }}
      >
        <span className="tabular-nums truncate">
          {subGraph ? t('proxies.nodeCount', { n: subGraph.nodes.length }) : '—'}
          {lat > 0 ? ` · ${lat}ms` : lat < 0 ? ` · ${rawError ? latencyErrorLabel(rawError, t) : t('common.timeout')}` : ''}
        </span>
        {!missing && subGraph && (
          <div className="flex items-center gap-2 shrink-0">
            {canExpand && subGraph.nodes.length > 0 && (
              <button
                type="button"
                className="nodrag inline-flex items-center gap-0.5 text-[11px] font-medium cursor-pointer hover:underline bg-transparent border-0 p-0 shrink-0"
                style={{ color: token.colorTextSecondary }}
                title={t('graph.expandTitle')}
                onClick={(e) => {
                  e.stopPropagation();
                  onToggleExpand(instanceKey);
                }}
              >
                <Maximize2 className="w-3 h-3" />
                {t('graph.expand')}
              </button>
            )}
            <button
              type="button"
              className="nodrag inline-flex items-center gap-0.5 text-[11px] font-medium cursor-pointer hover:underline bg-transparent border-0 p-0 shrink-0"
              style={{ color: accent }}
              onClick={(e) => {
                e.stopPropagation();
                onDrillIn(subGraph.id);
              }}
            >
              {t('graph.enterCanvas')}
              <ChevronRight className="w-3 h-3" />
            </button>
          </div>
        )}
      </div>
      <Handle type="source" position={sourcePosition} style={{ backgroundColor: isFailedNode ? token.colorError : accent }} />
    </div>
  );

  if (rawError) {
    return <div title={formatNodeErrorTitle(rawError, t)}>{cardBody}</div>;
  }
  return cardBody;
};

const ExpandedSubGraphView: React.FC<NodeProps<Node<ExpandedSubGraphData>>> = ({
  data,
  selected,
}) => {
  const { token } = useThemeToken();
  const { t } = useI18n();
  const {
    canvasNode,
    subGraph,
    subState,
    displayName,
    isLBParent,
    isActiveBranch,
    isTraced,
    isDark,
    instanceKey,
    onToggleExpand,
    onDrillIn,
    testStatus,
    targetPosition = Position.Left,
    sourcePosition = Position.Right,
  } = data;
  const isChain = subGraph.kind === 'chain';
  const accent = isChain ? '#722ed1' : '#0891b2';
  const tState = testStatus?.status;
  const isTestingNode = tState === 'testing';
  const isPassedNode = tState === 'passed';
  const isFailedNode = tState === 'failed';
  const lat = isPassedNode && (testStatus?.latency || 0) > 0 ? testStatus!.latency! : subState?.latency ?? 0;

  const borderColor = isFailedNode
    ? token.colorError
    : isTestingNode
    ? token.colorPrimary
    : isPassedNode || isTraced
    ? token.colorSuccess
    : selected
    ? accent
    : isActiveBranch
    ? token.colorSuccessBorder
    : accent;

  const tintBg = isChain
    ? isDark
      ? 'rgba(114,46,209,0.09)'
      : 'rgba(114,46,209,0.035)'
    : isDark
    ? 'rgba(8,145,178,0.09)'
    : 'rgba(8,145,178,0.035)';

  const headerBg = isChain
    ? isDark
      ? 'rgba(114,46,209,0.16)'
      : 'rgba(114,46,209,0.08)'
    : isDark
    ? 'rgba(8,145,178,0.16)'
    : 'rgba(8,145,178,0.08)';

  const isHorizontalTarget = targetPosition === Position.Left || targetPosition === Position.Right;
  const isHorizontalSource = sourcePosition === Position.Left || sourcePosition === Position.Right;

  return (
    <div
      className={`w-full h-full rounded-[12px] border-2 flex flex-col overflow-hidden transition-shadow ${
        isTestingNode ? 'graph-node-testing' : isFailedNode ? 'graph-node-failed' : ''
      }`}
      style={{
        backgroundColor: tintBg,
        borderColor,
        borderStyle: isFailedNode || isTestingNode || isPassedNode || isTraced ? 'solid' : 'dashed',
        opacity: canvasNode.disabled ? 0.55 : 1,
        boxShadow: isFailedNode
          ? '0 0 0 3px color-mix(in srgb, var(--destructive) 22%, transparent)'
          : isPassedNode || isTraced
          ? '0 0 0 3px color-mix(in srgb, var(--success) 24%, transparent)'
          : selected
          ? `0 0 0 2px ${accent}38`
          : undefined,
      }}
    >
      <Handle
        type="target"
        position={targetPosition}
        style={{ backgroundColor: isFailedNode ? token.colorError : accent, ...(isHorizontalTarget ? { top: '50%' } : { left: '50%' }) }}
      />
      <div
        className="shrink-0 flex items-center justify-between gap-2 px-3 border-b"
        style={{
          height: SUB_HEADER_H,
          backgroundColor: isFailedNode ? token.colorErrorBg : headerBg,
          borderColor: isFailedNode ? token.colorErrorBorder : `${accent}30`,
        }}
      >
        <div className="flex items-center gap-1.5 min-w-0">
          {isTestingNode ? (
            <Loader2 className="w-3.5 h-3.5 shrink-0 animate-spin" style={{ color: token.colorPrimary }} />
          ) : isFailedNode ? (
            <AlertCircle className="w-3.5 h-3.5 shrink-0" style={{ color: token.colorError }} />
          ) : isPassedNode ? (
            <CheckCircle2 className="w-3.5 h-3.5 shrink-0" style={{ color: token.colorSuccess }} />
          ) : isChain ? (
            <GitBranch className="w-3.5 h-3.5 shrink-0" style={{ color: accent }} />
          ) : (
            <Scale className="w-3.5 h-3.5 shrink-0" style={{ color: accent }} />
          )}
          <span
            className="text-[12px] font-semibold truncate"
            style={{ color: isFailedNode ? token.colorErrorText : token.colorText }}
            title={displayName}
          >
            {displayName}
          </span>
          <Tag
            color={isChain ? 'purple' : 'cyan'}
            style={{ margin: 0, fontSize: 10, lineHeight: '16px', paddingInline: 5 }}
          >
            {isChain ? t('graph.chainShort') : t('graph.lbShort')}
          </Tag>
          <Tag
            color={subState?.ready ? 'success' : 'warning'}
            style={{ margin: 0, fontSize: 10, lineHeight: '16px', paddingInline: 4 }}
          >
            {subState?.ready ? t('common.readyShort') : t('common.draft')}
          </Tag>
          {isLBParent && (canvasNode.weight || 1) > 1 && (
            <Tag color="geekblue" style={{ margin: 0, fontSize: 10, lineHeight: '16px', paddingInline: 4 }}>
              ×{canvasNode.weight}
            </Tag>
          )}
          <span className="text-[11px] font-mono tabular-nums opacity-75 shrink-0">
            {t('proxies.nodeCount', { n: subGraph.nodes.length })}{lat > 0 ? ` · ${lat}ms` : lat < 0 ? ` · ${t('common.timeout')}` : ''}
          </span>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            className="nodrag inline-flex items-center gap-0.5 text-[11px] font-medium cursor-pointer hover:underline bg-transparent border-0 p-0"
            style={{ color: token.colorTextSecondary }}
            onClick={(e) => {
              e.stopPropagation();
              onToggleExpand(instanceKey);
            }}
          >
            <Minimize2 className="w-3 h-3" />
            {t('graph.collapse')}
          </button>
          <button
            type="button"
            className="nodrag inline-flex items-center gap-0.5 text-[11px] font-medium cursor-pointer hover:underline bg-transparent border-0 p-0"
            style={{ color: accent }}
            onClick={(e) => {
              e.stopPropagation();
              onDrillIn(subGraph.id);
            }}
          >
            {t('graph.enterCanvas')}
            <ChevronRight className="w-3 h-3" />
          </button>
        </div>
      </div>
      <div className="flex-1 min-h-0" />
      <Handle
        type="source"
        position={sourcePosition}
        style={{ backgroundColor: isFailedNode ? token.colorError : accent, ...(isHorizontalSource ? { top: '50%' } : { left: '50%' }) }}
      />
    </div>
  );
};

const SubEntryPortNode: React.FC<NodeProps<Node<PortNodeData>>> = ({ data }) => {
  const { token } = useThemeToken();
  const { t } = useI18n();
  return (
    <div
      className="rounded-full border flex items-center justify-center text-[10px] font-semibold select-none"
      style={{
        width: SUB_PORT_W,
        height: SUB_PORT_H,
        backgroundColor: token.colorSuccessBg,
        borderColor: token.colorSuccess,
        color: token.colorSuccessText,
      }}
    >
      {t('graph.in')}
      <Handle
        type="source"
        position={data.sourcePosition ?? Position.Right}
        style={{
          width: 7,
          height: 7,
          backgroundColor: token.colorSuccess,
          borderColor: token.colorBgContainer,
        }}
      />
    </div>
  );
};

const SubExitPortNode: React.FC<NodeProps<Node<PortNodeData>>> = ({ data }) => {
  const { token } = useThemeToken();
  const { t } = useI18n();
  return (
    <div
      className="rounded-full border flex items-center justify-center text-[10px] font-semibold select-none"
      style={{
        width: SUB_PORT_W,
        height: SUB_PORT_H,
        backgroundColor: token.colorInfoBg,
        borderColor: token.colorPrimary,
        color: token.colorInfoText,
      }}
    >
      <Handle
        type="target"
        position={data.targetPosition ?? Position.Left}
        style={{
          width: 7,
          height: 7,
          backgroundColor: token.colorPrimary,
          borderColor: token.colorBgContainer,
        }}
      />
      {t('graph.out')}
    </div>
  );
};

const InnerProxyCardView: React.FC<NodeProps<Node<InnerProxyCardData>>> = ({ data }) => {
  const { token } = useThemeToken();
  const { t } = useI18n();
  const {
    canvasNode,
    displayName,
    subtitle,
    protocol,
    latency,
    lastError,
    missing,
    isLBParent,
    isActiveBranch,
    isTraced,
    testStatus,
    targetPosition = Position.Left,
    sourcePosition = Position.Right,
  } = data;
  const isSpecialDirect = canvasNode.targetId === 'DIRECT';
  const isSpecialReject = canvasNode.targetId === 'REJECT';

  const tState = testStatus?.status;
  const isTestingNode = tState === 'testing';
  const isPassedNode = tState === 'passed';
  const isFailedNode = tState === 'failed';
  const isActiveHighlight = isActiveBranch && !canvasNode.disabled && !isFailedNode && !missing;
  const isTimedOut =
    !isTestingNode &&
    !isPassedNode &&
    !isFailedNode &&
    !missing &&
    !isSpecialDirect &&
    !isSpecialReject &&
    latency !== undefined &&
    latency < 0;
  const rawError = isFailedNode
    ? (testStatus?.error || lastError || '').trim()
    : isTimedOut
    ? (lastError || '').trim()
    : '';
  const errorShortLabel = rawError ? latencyErrorLabel(rawError, t) : t('common.timeout');

  const borderColor = isFailedNode
    ? token.colorError
    : isTestingNode
    ? token.colorPrimary
    : isActiveHighlight
    ? token.colorSuccess
    : isPassedNode || isTraced
    ? token.colorSuccess
    : missing
    ? token.colorError
    : isTimedOut
    ? token.colorBorderSecondary
    : token.colorBorder;

  const cardBody = (
    <div
      className={`rounded-[8px] border px-2.5 py-1.5 flex flex-col justify-center select-none ${
        isTestingNode ? 'graph-node-testing' : isFailedNode ? 'graph-node-failed' : ''
      }`}
      style={{
        width: INNER_PROXY_W,
        height: INNER_PROXY_H,
        backgroundColor:
          missing || isFailedNode
            ? token.colorErrorBg
            : isActiveHighlight
            ? token.colorSuccessBg
            : isTimedOut
            ? token.colorFillAlter
            : token.colorBgContainer,
        borderColor,
        borderWidth: isFailedNode || isTestingNode || isActiveHighlight || isPassedNode || isTraced ? 1.5 : 1,
        opacity: canvasNode.disabled ? 0.5 : isTimedOut ? 0.55 : 1,
        boxShadow: isActiveHighlight
          ? '0 0 0 2px color-mix(in srgb, var(--success) 28%, transparent)'
          : isPassedNode || isTraced
          ? '0 0 0 2px color-mix(in srgb, var(--success) 22%, transparent)'
          : undefined,
      }}
    >
      <Handle
        type="target"
        position={targetPosition}
        style={{ width: 6, height: 6, borderWidth: 1.5 }}
      />
      <div className="flex items-center justify-between gap-1.5 min-w-0">
        <div className="flex items-center gap-1 min-w-0">
          {isTestingNode ? (
            <Loader2 className="w-2.5 h-2.5 shrink-0 animate-spin" style={{ color: token.colorPrimary }} />
          ) : isFailedNode ? (
            <AlertCircle className="w-2.5 h-2.5 shrink-0" style={{ color: token.colorError }} />
          ) : isPassedNode ? (
            <CheckCircle2 className="w-2.5 h-2.5 shrink-0" style={{ color: token.colorSuccess }} />
          ) : isActiveBranch && !canvasNode.disabled ? (
            <span
              className="w-1.5 h-1.5 rounded-full shrink-0"
              style={{ backgroundColor: token.colorSuccess }}
            />
          ) : null}
          <span
            className="text-[11px] font-medium truncate"
            style={{ color: missing || isFailedNode ? token.colorErrorText : token.colorText }}
            title={displayName}
          >
            {displayName}
          </span>
        </div>
        <div className="flex items-center gap-1 shrink-0">
          {isLBParent && (canvasNode.weight || 1) > 1 && (
            <span className="text-[9px] font-mono px-1 rounded bg-black/5 dark:bg-white/10">
              ×{canvasNode.weight}
            </span>
          )}
          {isPassedNode && (testStatus?.latency || 0) > 0 ? (
            <span className={`font-mono text-[10px] font-semibold tabular-nums ${latencyColorClass(testStatus!.latency!)}`}>
              {testStatus!.latency}ms
            </span>
          ) : isFailedNode ? (
            <span className="font-mono text-[10px] font-semibold" style={{ color: token.colorError }}>
              {t('graph.statusFailed')}
            </span>
          ) : !missing && !isSpecialDirect && !isSpecialReject && latency !== undefined ? (
            <span
              className={`font-mono text-[10px] tabular-nums ${latencyColorClass(latency)} ${
                latency < 0 && rawError ? 'underline decoration-dotted underline-offset-2' : ''
              }`}
            >
              {latency > 0 ? `${latency}ms` : latency < 0 ? errorShortLabel : '—'}
            </span>
          ) : null}
        </div>
      </div>
      <div className="flex items-center justify-between gap-1.5 mt-0.5 min-w-0">
        <span
          className="text-[10px] font-mono truncate opacity-75"
          style={{ color: missing || isFailedNode ? token.colorErrorText : token.colorTextSecondary }}
          title={isFailedNode && testStatus?.error ? testStatus.error : subtitle}
        >
          {missing ? t('graph.nodeInvalid') : isFailedNode && testStatus?.error ? testStatus.error : subtitle}
        </span>
        <div className="flex items-center gap-1 shrink-0">
          {canvasNode.disabled && (
            <span className="text-[9px] px-1 rounded bg-black/5 dark:bg-white/10 opacity-75">
              {t('graph.disableShort')}
            </span>
          )}
          {protocol && !missing && (
            <Tag
              color={protocolColor(protocol)}
              style={{ margin: 0, fontSize: 9, lineHeight: '14px', paddingInline: 4 }}
            >
              {protocol}
            </Tag>
          )}
        </div>
      </div>
      <Handle
        type="source"
        position={sourcePosition}
        style={{ width: 6, height: 6, borderWidth: 1.5 }}
      />
    </div>
  );

  if ((isFailedNode || isTimedOut) && rawError) {
    return <div title={formatNodeErrorTitle(rawError, t)}>{cardBody}</div>;
  }
  return cardBody;
};

const NODE_TYPES = {
  entryPort: React.memo(EntryPortNode),
  exitPort: React.memo(ExitPortNode),
  proxyNode: React.memo(ProxyCanvasNodeView),
  subGraphNode: React.memo(SubGraphCanvasNodeView),
  expandedSubGraph: React.memo(ExpandedSubGraphView),
  subEntryPort: React.memo(SubEntryPortNode),
  subExitPort: React.memo(SubExitPortNode),
  innerProxyCard: React.memo(InnerProxyCardView),
};

// ---------- Workspace Props ----------

export interface ProxyGraphWorkspaceProps {
  graph: ProxyGraph;
  breadcrumbs: { id: string; name: string; kind: string }[];
  allGraphs: ProxyGraph[];
  proxies: ProxyNode[];
  subscriptions: Subscription[];
  runtimeStates: Record<string, GraphRuntimeState>;
  defaultTestUrl: string;
  testUrls: string[];
  onSaveGraph: (graph: ProxyGraph) => Promise<ProxyGraph>;
  onForkGraph?: (graph: ProxyGraph) => Promise<void>;
  onTestGraph: (id: string) => Promise<GraphTestResult>;
  onTestGraphWithOptions?: (id: string, opts: GraphTestOptions) => Promise<GraphTestResult>;
  onCancelGraphTest?: (runId: string) => Promise<void>;
  onNavigateBack: () => void;
  onNavigateToBreadcrumb: (index: number) => void;
  onDrillIntoGraph: (graphId: string) => void;
  onExitWorkspace: () => void;
}

const ProxyGraphWorkspaceInner: React.FC<ProxyGraphWorkspaceProps> = ({
  graph,
  breadcrumbs,
  allGraphs,
  proxies,
  subscriptions,
  runtimeStates,
  defaultTestUrl,
  testUrls,
  onSaveGraph,
  onForkGraph,
  onTestGraph,
  onTestGraphWithOptions,
  onCancelGraphTest,
  onNavigateBack,
  onNavigateToBreadcrumb,
  onDrillIntoGraph,
  onExitWorkspace,
}) => {
  const { token } = useThemeToken();
  const { message } = useApp();
  const { t } = useI18n();
  const reactFlow = useReactFlow();
  const updateNodeInternals = useUpdateNodeInternals();
  const canvasWrapRef = useRef<HTMLDivElement | null>(null);
  const lastHandleSigRef = useRef('');

  const [isDark, setIsDark] = useState(
    () => typeof document !== 'undefined' && document.documentElement.dataset.theme === 'dark'
  );
  useEffect(() => {
    const obs = new MutationObserver(() => {
      setIsDark(document.documentElement.dataset.theme === 'dark');
    });
    obs.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
    return () => obs.disconnect();
  }, []);

  // Local editable draft of the active graph
  const [draft, setDraft] = useState<ProxyGraph>(graph);
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [lastTest, setLastTest] = useState<GraphTestResult | null>(null);
  const [testPickerOpen, setTestPickerOpen] = useState(false);
  const [testMode, setTestMode] = useState<'full' | 'stop-at' | 'custom'>('full');
  const [testStopNodeId, setTestStopNodeId] = useState('');
  const [testSelectedNodeIds, setTestSelectedNodeIds] = useState<string[]>([]);
  const [testBranchOverrides, setTestBranchOverrides] = useState<Record<string, string>>({});
  const [testProgress, setTestProgress] = useState<GraphTestProgress | null>(null);
  const [nodeTestMap, setNodeTestMap] = useState<Record<string, GraphNodeTestStatus>>({});
  const [edgeTestMap, setEdgeTestMap] = useState<Record<string, GraphEdgeTestStatus>>({});
  const activeRunIdRef = useRef<string | null>(null);

  const [leftOpen, setLeftOpen] = useState(true);
  const [rightOpen, setRightOpen] = useState(true);
  const [assetTab, setAssetTab] = useState<'graphs' | 'proxies'>('graphs');
  const [assetSearch, setAssetSearch] = useState('');
  const [proxySourceFilter, setProxySourceFilter] = useState('ALL');
  const [checkedProxyIds, setCheckedProxyIds] = useState<string[]>([]);
  const [selectedNodeIds, setSelectedNodeIds] = useState<string[]>([]);
  const [selectMode, setSelectMode] = useState(false);
  const selectedNodeId = selectedNodeIds.length === 1 ? selectedNodeIds[0] : null;
  const [expandedKeys, setExpandedKeys] = useState<Set<string>>(() => new Set());

  // Quick-create sub-canvas modal
  const [subCreateOpen, setSubCreateOpen] = useState(false);
  const [subCreateKind, setSubCreateKind] = useState<ProxyGraphKind>('load-balance');
  const [subCreateName, setSubCreateName] = useState('');
  const [subCreating, setSubCreating] = useState(false);

  // Port positions for Entry / Exit
  const initialPorts = useMemo(() => {
    const hasCoords = graph.nodes.some((n) => (n.x || 0) !== 0 || (n.y || 0) !== 0);
    return hasCoords ? computePortPositionsFromNodes(graph) : computeAutoLayout(graph);
  }, [graph.id]);
  const [entryPos, setEntryPos] = useState(initialPorts.entryPos);
  const [exitPos, setExitPos] = useState(initialPorts.exitPos);

  const [rfNodes, setRfNodes, onRfNodesChange] = useNodesState<Node>([]);
  const [rfEdges, setRfEdges, onRfEdgesChange] = useEdgesState<Edge>([]);

  // Subscribe to live progressive test updates
  useEffect(() => {
    if (!isWailsRuntime()) return;
    return api.subscribeGraphTestProgress((ev) => {
      if (!activeRunIdRef.current || ev.runId !== activeRunIdRef.current) return;
      setTestProgress(ev);
      if (Array.isArray(ev.nodes) && ev.nodes.length > 0) {
        setNodeTestMap((prev) => {
          const next = { ...prev };
          for (const st of ev.nodes) {
            next[st.nodeKey] = st;
          }
          return next;
        });
      }
      if (Array.isArray(ev.edges) && ev.edges.length > 0) {
        setEdgeTestMap((prev) => {
          const next = { ...prev };
          for (const st of ev.edges!) {
            next[st.edgeKey] = st;
          }
          return next;
        });
      }
      if (ev.phase === 'done' && ev.result) {
        setLastTest(ev.result);
        if (Array.isArray(ev.result.edgeResults) && ev.result.edgeResults.length > 0) {
          setEdgeTestMap((prev) => {
            const next = { ...prev };
            for (const st of ev.result!.edgeResults!) {
              next[st.edgeKey] = st;
            }
            return next;
          });
        }
      }
    });
  }, []);

  // Sync draft when switching active graph ID (drill down / breadcrumb jump)
  useEffect(() => {
    const hasCoords = graph.nodes.some((n) => (n.x || 0) !== 0 || (n.y || 0) !== 0);
    const layout = computeAutoLayout(graph);
    const ports = hasCoords ? computePortPositionsFromNodes(graph) : { entryPos: layout.entryPos, exitPos: layout.exitPos };
    setDraft({
      ...graph,
      nodes: hasCoords ? graph.nodes : layout.nodes,
    });
    setEntryPos(ports.entryPos);
    setExitPos(ports.exitPos);
    setDirty(false);
    setSelectedNodeIds([]);
    setExpandedKeys(new Set());
    setLastTest(null);
    setTestProgress(null);
    setNodeTestMap({});
    setEdgeTestMap({});
    if (activeRunIdRef.current) {
      if (onCancelGraphTest) {
        void onCancelGraphTest(activeRunIdRef.current);
      }
      activeRunIdRef.current = null;
    }
    setTesting(false);
    setTestPickerOpen(false);
    setTestMode('full');
    setTestStopNodeId('');
    setTestSelectedNodeIds([]);
    setTestBranchOverrides({});
    setCheckedProxyIds([]);
    window.requestAnimationFrame(() => {
      reactFlow.fitView({ padding: 0.22, duration: 200 });
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [graph.id]);

  const proxyMap = useMemo(() => {
    const m = new Map<string, ProxyNode>();
    proxies.forEach((p) => m.set(p.id, p));
    return m;
  }, [proxies]);

  const graphMap = useMemo(() => {
    const m = new Map<string, ProxyGraph>();
    allGraphs.forEach((g) => m.set(g.id, g));
    m.set(draft.id, draft);
    return m;
  }, [allGraphs, draft]);

  const subGroupLookup = useMemo(() => {
    const m = new Map<string, { label: string; subtitle: string; protocol: string }>();
    subscriptions.forEach((sub) => {
      m.set(`sub-group:${sub.id}`, {
        label: t('target.subPoolNamed', { name: sub.name }),
        subtitle: t('graph.subPoolSubtitle', { count: sub.nodeCount }),
        protocol: 'LB',
      });
      (sub.proxyGroups || []).forEach((g) => {
        m.set(`sub-pg:${sub.id}:${g.name}`, {
          label: `${sub.name} · ${g.name}`,
          subtitle: t('graph.clashGroupSubtitle', { type: g.type, count: g.proxies.length }),
          protocol: g.type.toUpperCase(),
        });
      });
    });
    return m;
  }, [subscriptions, t]);

  const wiringStatus = useMemo(() => inspectGraphWiring(draft), [draft]);
  const tracedSet = useMemo(() => new Set(lastTest?.traceNodes || []), [lastTest]);
  const currentState = runtimeStates[draft.id];
  const isLB = draft.kind === 'load-balance';
  const isReadOnly = Boolean(draft.subscriptionId);

  const handleDrillIn = useCallback(
    async (targetGraphId: string) => {
      if (dirty && !isReadOnly) {
        try {
          setSaving(true);
          await onSaveGraph(draft);
          setDirty(false);
        } catch {
          return;
        } finally {
          setSaving(false);
        }
      }
      onDrillIntoGraph(targetGraphId);
    },
    [dirty, isReadOnly, draft, onSaveGraph, onDrillIntoGraph]
  );

  const handleToggleExpand = useCallback(
    (instanceKey: string) => {
      setExpandedKeys((prev) => {
        const next = new Set(prev);
        if (next.has(instanceKey)) {
          // Also collapse any descendants belonging to this expanded instance
          const prefix = `${instanceKey}__`;
          for (const k of Array.from(next)) {
            if (k.startsWith(prefix)) next.delete(k);
          }
          next.delete(instanceKey);
        } else {
          next.add(instanceKey);
        }
        return next;
      });
      window.setTimeout(() => {
        reactFlow.fitView({ padding: 0.16, duration: 260 });
      }, 40);
    },
    [reactFlow]
  );

  const hasSubGraphsOnCanvas = useMemo(
    () => draft.nodes.some((n) => n.kind === 'graph' && allGraphs.some((g) => g.id === n.targetId)),
    [draft.nodes, allGraphs]
  );

  const anyExpanded = expandedKeys.size > 0;

  const handleToggleExpandAll = useCallback(() => {
    if (expandedKeys.size > 0) {
      setExpandedKeys(new Set());
    } else {
      const next = new Set<string>();
      const gMap = new Map(allGraphs.map((g) => [g.id, g]));
      const collect = (nodes: GraphCanvasNode[], prefix: string, depth: number) => {
        if (depth >= MAX_EXPAND_DEPTH) return;
        for (const n of nodes) {
          if (n.kind !== 'graph') continue;
          const sg = gMap.get(n.targetId);
          if (!sg || sg.nodes.length === 0) continue;
          const key = prefix ? `${prefix}__${n.id}` : n.id;
          next.add(key);
          collect(sg.nodes, key, depth + 1);
        }
      };
      collect(draft.nodes, '', 0);
      setExpandedKeys(next);
    }
    window.setTimeout(() => {
      reactFlow.fitView({ padding: 0.16, duration: 280 });
    }, 40);
  }, [expandedKeys.size, allGraphs, draft.nodes, reactFlow]);

  // Helper to recursively measure & build internal read-only React Flow nodes/edges for an expanded sub-graph
  const buildExpandedSubFlow = useCallback(
    (
      containerNodeId: string,
      sg: ProxyGraph,
      instanceKey: string,
      depth: number,
      seenGraphIds: Set<string>
    ): { width: number; height: number; nodes: Node[]; edges: Edge[] } => {
      const sgIsLB = sg.kind === 'load-balance';
      const sgState = runtimeStates[sg.id];
      const sgWiring = inspectGraphWiring(sg);
      const sgWiredSet = new Set(sgWiring.wiredIds);

      const childSpecs: Array<{
        cn: GraphCanvasNode;
        innerKey: string;
        nodeId: string;
        w: number;
        h: number;
        expanded?: { width: number; height: number; nodes: Node[]; edges: Edge[] };
        nestedSub?: ProxyGraph;
      }> = [];

      for (const cn of sg.nodes) {
        const innerKey = `${instanceKey}__${cn.id}`;
        const nodeId = `sub__${innerKey}`;
        if (cn.kind === 'graph') {
          const nestedSub = allGraphs.find((g) => g.id === cn.targetId);
          const shouldExpand =
            Boolean(nestedSub) &&
            nestedSub!.nodes.length > 0 &&
            depth < MAX_EXPAND_DEPTH &&
            expandedKeys.has(innerKey) &&
            !seenGraphIds.has(nestedSub!.id);
          if (shouldExpand && nestedSub) {
            const nextSeen = new Set(seenGraphIds);
            nextSeen.add(nestedSub.id);
            const exp = buildExpandedSubFlow(nodeId, nestedSub, innerKey, depth + 1, nextSeen);
            childSpecs.push({ cn, innerKey, nodeId, w: exp.width, h: exp.height, expanded: exp, nestedSub });
          } else {
            childSpecs.push({ cn, innerKey, nodeId, w: INNER_SUB_W, h: INNER_SUB_H, nestedSub });
          }
        } else {
          childSpecs.push({ cn, innerKey, nodeId, w: INNER_PROXY_W, h: INNER_PROXY_H });
        }
      }

      const specByOrigId = new Map(childSpecs.map((s) => [s.cn.id, s]));
      const innerNodes: Node[] = [];
      const innerEdges: Edge[] = [];
      const entryNodeId = `sub__${instanceKey}__entry`;
      const exitNodeId = `sub__${instanceKey}__exit`;

      let contentW = 200;
      let contentH = 80;
      let entryX = SUB_PAD_X;
      let entryY = SUB_HEADER_H + SUB_PAD_Y + 20;
      let exitX = SUB_PAD_X + SUB_PORT_W + 100;
      let exitY = entryY;

      const nodePositions = new Map<string, { x: number; y: number }>();

      if (sg.nodes.length === 0) {
        contentW = SUB_PORT_W * 2 + 120;
        contentH = 60;
        entryX = SUB_PAD_X;
        entryY = SUB_HEADER_H + SUB_PAD_Y + (contentH - SUB_PORT_H) / 2;
        exitX = SUB_PAD_X + contentW - SUB_PORT_W;
        exitY = entryY;
      } else if (sg.kind === 'chain') {
        const wiredOrdered = sgWiring.wiredIds
          .map((id) => specByOrigId.get(id))
          .filter((s): s is (typeof childSpecs)[number] => Boolean(s));
        const unwired = childSpecs.filter((s) => !sgWiredSet.has(s.cn.id));
        const mainRowY = SUB_HEADER_H + SUB_PAD_Y;

        const cols = chainColumnCount(wiredOrdered.length);
        const colWidths: number[] = Array(cols).fill(INNER_PROXY_W);
        const rowCount = Math.max(1, Math.ceil(wiredOrdered.length / cols));
        const rowHeights: number[] = Array(rowCount).fill(INNER_PROXY_H);

        wiredOrdered.forEach((s, idx) => {
          const r = Math.floor(idx / cols);
          const colInRow = idx % cols;
          const c = r % 2 === 0 ? colInRow : cols - 1 - colInRow;
          colWidths[c] = Math.max(colWidths[c], s.w);
          rowHeights[r] = Math.max(rowHeights[r], s.h);
        });

        const colOffsets: number[] = [];
        let accX = SUB_PAD_X + SUB_PORT_W + SUB_GAP_X;
        for (let c = 0; c < cols; c++) {
          colOffsets.push(accX);
          accX += colWidths[c] + SUB_GAP_X;
        }
        const gridRight = accX;
        const rowOffsets: number[] = [];
        let accY = mainRowY;
        for (let r = 0; r < rowCount; r++) {
          rowOffsets.push(accY);
          accY += rowHeights[r] + (rowCount > 1 ? 26 : 0);
        }

        wiredOrdered.forEach((s, idx) => {
          const r = Math.floor(idx / cols);
          const colInRow = idx % cols;
          const c = r % 2 === 0 ? colInRow : cols - 1 - colInRow;
          nodePositions.set(s.cn.id, {
            x: colOffsets[c] + (colWidths[c] - s.w) / 2,
            y: rowOffsets[r] + (rowHeights[r] - s.h) / 2,
          });
        });

        const totalMainH = Math.max(INNER_PROXY_H, accY - (rowCount > 1 ? 26 : 0) - mainRowY);
        const unwiredH = unwired.reduce((m, s) => Math.max(m, s.h), 0);
        let unwiredEnd = 0;
        if (unwired.length > 0) {
          let ux = SUB_PAD_X + SUB_PORT_W + SUB_GAP_X;
          const uy = mainRowY + totalMainH + 22;
          for (const s of unwired) {
            nodePositions.set(s.cn.id, { x: ux, y: uy });
            ux += s.w + SUB_GAP_X;
          }
          unwiredEnd = ux;
        }

        entryX = SUB_PAD_X;
        entryY = rowOffsets[0] + (rowHeights[0] - SUB_PORT_H) / 2;
        const lastIdx = Math.max(0, wiredOrdered.length - 1);
        const lastRow = Math.floor(lastIdx / cols);
        if (lastRow % 2 === 0) {
          exitX = Math.max(gridRight, unwiredEnd);
        } else {
          exitX = SUB_PAD_X;
        }
        exitY = rowOffsets[lastRow] + (rowHeights[lastRow] - SUB_PORT_H) / 2;
        const rightEdge = Math.max(gridRight + (lastRow % 2 === 0 ? SUB_PORT_W : 0), unwiredEnd);
        contentW = rightEdge - SUB_PAD_X;
        contentH = totalMainH + (unwired.length > 0 ? 22 + unwiredH : 0);
      } else {
        // Load-balance: single column up to 12 nodes (zero crossings), compact multi-column grid for large subscription pools
        const cols = childSpecs.length > 36 ? 4 : childSpecs.length > 12 ? 2 : 1;
        const maxChildW = childSpecs.reduce((m, s) => Math.max(m, s.w), INNER_PROXY_W);
        const startX = SUB_PAD_X + SUB_PORT_W + SUB_GAP_X;
        const colGap = 24;
        const rowHeights: number[] = [];
        const rows = Math.ceil(childSpecs.length / cols);
        for (let r = 0; r < rows; r++) {
          let rh = INNER_PROXY_H;
          for (let c = 0; c < cols; c++) {
            const item = childSpecs[r * cols + c];
            if (item) rh = Math.max(rh, item.h);
          }
          rowHeights.push(rh);
        }
        let curY = SUB_HEADER_H + SUB_PAD_Y;
        for (let r = 0; r < rows; r++) {
          const rh = rowHeights[r];
          for (let c = 0; c < cols; c++) {
            const s = childSpecs[r * cols + c];
            if (!s) continue;
            nodePositions.set(s.cn.id, {
              x: startX + c * (maxChildW + colGap) + (maxChildW - s.w) / 2,
              y: curY + (rh - s.h) / 2,
            });
          }
          curY += rh + SUB_GAP_Y;
        }
        const gridW = cols * maxChildW + (cols - 1) * colGap;
        contentH = Math.max(SUB_PORT_H, curY - SUB_GAP_Y - (SUB_HEADER_H + SUB_PAD_Y));
        entryX = SUB_PAD_X;
        entryY = SUB_HEADER_H + SUB_PAD_Y + (contentH - SUB_PORT_H) / 2;
        exitX = startX + gridW + SUB_GAP_X;
        exitY = entryY;
        contentW = exitX + SUB_PORT_W - SUB_PAD_X;
      }

      const width = contentW + SUB_PAD_X * 2;
      const height = SUB_HEADER_H + contentH + SUB_PAD_Y * 2;

      const subPosMap = new Map<string, { x: number; y: number }>();
      const subSizeMap = new Map<string, { w: number; h: number }>();
      subPosMap.set(GRAPH_ENTRY_NODE_ID, { x: entryX, y: entryY });
      subSizeMap.set(GRAPH_ENTRY_NODE_ID, { w: SUB_PORT_W, h: SUB_PORT_H });
      subPosMap.set(GRAPH_EXIT_NODE_ID, { x: exitX, y: exitY });
      subSizeMap.set(GRAPH_EXIT_NODE_ID, { w: SUB_PORT_W, h: SUB_PORT_H });
      for (const s of childSpecs) {
        const pos = nodePositions.get(s.cn.id) || { x: SUB_PAD_X, y: SUB_HEADER_H + SUB_PAD_Y };
        subPosMap.set(s.cn.id, pos);
        subSizeMap.set(s.cn.id, { w: s.w, h: s.h });
      }
      const subHandles =
        sg.kind === 'chain' ? computeChainHandleOrientations(sg.edges, subPosMap, subSizeMap) : null;

      // Mini entry/exit ports inside the container
      innerNodes.push(
        {
          id: entryNodeId,
          parentId: containerNodeId,
          type: 'subEntryPort',
          position: { x: entryX, y: entryY },
          draggable: false,
          selectable: false,
          deletable: false,
          connectable: false,
          zIndex: depth * 10 + 5,
          data: {
            label: t('graph.in'),
            sourcePosition: subHandles?.get(GRAPH_ENTRY_NODE_ID)?.sourcePosition ?? Position.Right,
          },
        },
        {
          id: exitNodeId,
          parentId: containerNodeId,
          type: 'subExitPort',
          position: { x: exitX, y: exitY },
          draggable: false,
          selectable: false,
          deletable: false,
          connectable: false,
          zIndex: depth * 10 + 5,
          data: {
            label: t('graph.out'),
            targetPosition: subHandles?.get(GRAPH_EXIT_NODE_ID)?.targetPosition ?? Position.Left,
          },
        }
      );

      for (const s of childSpecs) {
        const pos = nodePositions.get(s.cn.id) || { x: SUB_PAD_X, y: SUB_HEADER_H + SUB_PAD_Y };
        const nodeKey = `${sg.id}:${s.cn.id}`;
        const isTraced = tracedSet.has(nodeKey);
        const isActiveBranch = sgIsLB && sgState?.activeNodeId === s.cn.id;
        const tStatus = nodeTestMap[nodeKey];
        const h = subHandles?.get(s.cn.id);

        if (s.cn.kind === 'graph') {
          if (s.expanded && s.nestedSub) {
            innerNodes.push({
              id: s.nodeId,
              parentId: containerNodeId,
              type: 'expandedSubGraph',
              position: pos,
              draggable: false,
              selectable: false,
              deletable: false,
              connectable: false,
              zIndex: depth * 10 + 4,
              style: { width: s.expanded.width, height: s.expanded.height },
              data: {
                canvasNode: s.cn,
                subGraph: s.nestedSub,
                subState: runtimeStates[s.nestedSub.id],
                displayName: s.cn.label || s.nestedSub.name,
                isLBParent: sgIsLB,
                isActiveBranch,
                isTraced,
                isDark,
                instanceKey: s.innerKey,
                onToggleExpand: handleToggleExpand,
                onDrillIn: handleDrillIn,
                testStatus: tStatus,
                targetPosition: h?.targetPosition,
                sourcePosition: h?.sourcePosition,
              } satisfies ExpandedSubGraphData,
            });
            // Children MUST come after parentId node
            innerNodes.push(...s.expanded.nodes);
            innerEdges.push(...s.expanded.edges);
          } else {
            innerNodes.push({
              id: s.nodeId,
              parentId: containerNodeId,
              type: 'subGraphNode',
              position: pos,
              draggable: false,
              selectable: false,
              deletable: false,
              connectable: false,
              zIndex: depth * 10 + 5,
              data: {
                canvasNode: s.cn,
                subGraph: s.nestedSub,
                subState: s.nestedSub ? runtimeStates[s.nestedSub.id] : undefined,
                displayName: s.cn.label || s.nestedSub?.name || t('graphUtil.deletedSubGraph'),
                missing: !s.nestedSub,
                isLBParent: sgIsLB,
                isActiveBranch,
                isTraced,
                instanceKey: s.innerKey,
                canExpand: depth < MAX_EXPAND_DEPTH,
                onToggleExpand: handleToggleExpand,
                onDrillIn: handleDrillIn,
                testStatus: tStatus,
                targetPosition: h?.targetPosition,
                sourcePosition: h?.sourcePosition,
              } satisfies CanvasGraphNodeData,
            });
          }
        } else {
          const p = proxyMap.get(s.cn.targetId);
          const subInfo = subGroupLookup.get(s.cn.targetId);
          const isDirect = s.cn.targetId === 'DIRECT';
          const isReject = s.cn.targetId === 'REJECT';
          const missing = !p && !subInfo && !isDirect && !isReject;
          innerNodes.push({
            id: s.nodeId,
            parentId: containerNodeId,
            type: 'innerProxyCard',
            position: pos,
            draggable: false,
            selectable: false,
            deletable: false,
            connectable: false,
            zIndex: depth * 10 + 5,
            data: {
              canvasNode: s.cn,
              displayName:
                s.cn.label ||
                (isDirect
                  ? t('common.direct')
                  : isReject
                  ? t('common.reject')
                  : p?.name || subInfo?.label || s.cn.targetId),
              subtitle: isDirect
                ? t('graph.directExit')
                : isReject
                ? t('graph.rejectConn')
                : p
                ? `${p.host}:${p.port}`
                : subInfo?.subtitle || t('graphUtil.missingNode'),
              protocol: isDirect ? 'DIRECT' : isReject ? 'REJECT' : p?.protocol || subInfo?.protocol,
              latency: p?.latency,
              lastError: p?.lastError,
              missing,
              isLBParent: sgIsLB,
              isActiveBranch,
              isTraced,
              testStatus: tStatus,
              targetPosition: h?.targetPosition,
              sourcePosition: h?.sourcePosition,
            } satisfies InnerProxyCardData,
          });
        }
      }

      const mapPort = (id: string) => {
        if (id === GRAPH_ENTRY_NODE_ID) return entryNodeId;
        if (id === GRAPH_EXIT_NODE_ID) return exitNodeId;
        return specByOrigId.get(id)?.nodeId || id;
      };

      for (const e of sg.edges) {
        const edgeStatus = edgeTestMap[`${sg.id}:${e.source}->${e.target}`];
        const srcStatus = e.source === GRAPH_ENTRY_NODE_ID ? undefined : nodeTestMap[`${sg.id}:${e.source}`]?.status;
        const dstStatus = e.target === GRAPH_EXIT_NODE_ID ? undefined : nodeTestMap[`${sg.id}:${e.target}`]?.status;
        const srcTraced =
          e.source === GRAPH_ENTRY_NODE_ID || tracedSet.has(`${sg.id}:${e.source}`);
        const dstTraced =
          e.target === GRAPH_EXIT_NODE_ID || tracedSet.has(`${sg.id}:${e.target}`);
        const isEdgeFailed = edgeStatus ? edgeStatus.status === 'failed' : dstStatus === 'failed';
        const isEdgeTesting = edgeStatus ? edgeStatus.status === 'testing' : dstStatus === 'testing';
        const isEdgePassed = edgeStatus
          ? edgeStatus.status === 'passed'
          : (srcStatus === 'passed' || e.source === GRAPH_ENTRY_NODE_ID) && dstStatus === 'passed';
        const isEdgeSkipped = edgeStatus?.status === 'skipped';
        const isEdgeTraced = Boolean(lastTest && lastTest.latency > 0 && srcTraced && dstTraced);
        const isWired =
          (e.source === GRAPH_ENTRY_NODE_ID || sgWiredSet.has(e.source)) &&
          (e.target === GRAPH_EXIT_NODE_ID || sgWiredSet.has(e.target));
        const stroke = isEdgeFailed
          ? 'var(--destructive)'
          : isEdgeTesting
          ? 'var(--primary)'
          : isEdgePassed || isEdgeTraced
          ? 'var(--success)'
          : isWired
          ? sgIsLB
            ? '#0891b2'
            : '#722ed1'
          : 'var(--border)';

        const edgeLabel = isEdgeTesting
          ? t('graph.connecting')
          : isEdgeFailed
          ? t('graph.statusFailed')
          : isEdgePassed && edgeStatus?.latency && edgeStatus.latency > 0
          ? `${edgeStatus.latency} ms`
          : undefined;
        const latColor =
          edgeStatus?.latency && edgeStatus.latency >= 800
            ? isDark
              ? '#f87171'
              : '#b91c1c'
            : edgeStatus?.latency && edgeStatus.latency >= 300
            ? isDark
              ? '#fbbf24'
              : '#b45309'
            : isDark
            ? '#34d399'
            : '#047857';

        innerEdges.push({
          id: `sube__${instanceKey}__${e.id}`,
          source: mapPort(e.source),
          target: mapPort(e.target),
          type: sgIsLB ? 'default' : 'smoothstep',
          animated: isEdgeFailed || isEdgeTesting || isEdgeTraced || (testing && isEdgePassed),
          selectable: false,
          deletable: false,
          focusable: false,
          zIndex: depth * 10 + 2,
          label: edgeLabel,
          labelStyle: edgeLabel
            ? {
                fontSize: 10,
                fontWeight: 700,
                fontFamily: isEdgePassed ? 'ui-monospace, SFMono-Regular, Menlo, monospace' : undefined,
                fill: isEdgeTesting
                  ? isDark
                    ? '#93c5fd'
                    : '#1d4ed8'
                  : isEdgeFailed
                  ? isDark
                    ? '#fca5a5'
                    : '#b91c1c'
                  : latColor,
              }
            : undefined,
          labelBgStyle: edgeLabel
            ? {
                fill: isEdgeTesting
                  ? isDark
                    ? '#172554'
                    : '#eff6ff'
                  : isEdgeFailed
                  ? isDark
                    ? '#450a0a'
                    : '#fef2f2'
                  : isDark
                  ? '#0f172a'
                  : '#ffffff',
                stroke: isEdgeTesting
                  ? isDark
                    ? '#2563eb'
                    : '#93c5fd'
                  : isEdgeFailed
                  ? isDark
                    ? '#ef4444'
                    : '#fca5a5'
                  : isDark
                  ? '#10b981'
                  : '#86efac',
                strokeWidth: 1,
                fillOpacity: 0.96,
              }
            : undefined,
          labelBgPadding: [4, 2] as [number, number],
          labelBgBorderRadius: 4,
          style: {
            stroke,
            strokeWidth: isEdgeFailed || isEdgeTesting || isEdgePassed || isEdgeTraced ? 2.2 : 1.5,
            opacity: isEdgeSkipped ? 0.45 : 1,
          },
          markerEnd: {
            type: MarkerType.ArrowClosed,
            color: stroke,
            width: 12,
            height: 12,
          },
        });
      }

      return { width, height, nodes: innerNodes, edges: innerEdges };
    },
    [allGraphs, runtimeStates, expandedKeys, tracedSet, lastTest, nodeTestMap, edgeTestMap, testing, proxyMap, subGroupLookup, isDark, handleToggleExpand, handleDrillIn]
  );

  // Project draft nodes/edges -> React Flow nodes/edges whenever draft, expansion, or live data changes
  useEffect(() => {
    const wiredSet = new Set(wiringStatus.wiredIds);

    // Pre-build any expanded top-level sub-graphs so we can compute collision-free visual positions
    const expandedMap = new Map<string, { width: number; height: number; nodes: Node[]; edges: Edge[] }>();
    const sizes = new Map<string, { w: number; h: number }>();

    for (const cn of draft.nodes) {
      if (cn.kind === 'graph') {
        const sg = allGraphs.find((g) => g.id === cn.targetId);
        if (sg && sg.nodes.length > 0 && expandedKeys.has(cn.id)) {
          const seen = new Set<string>([draft.id, sg.id]);
          const built = buildExpandedSubFlow(cn.id, sg, cn.id, 1, seen);
          expandedMap.set(cn.id, built);
          sizes.set(cn.id, { w: built.width, h: built.height });
        } else {
          sizes.set(cn.id, { w: TOP_SUB_W, h: TOP_SUB_H });
        }
      } else {
        sizes.set(cn.id, { w: TOP_PROXY_W, h: TOP_PROXY_H });
      }
    }

    const useExpandedLayout = expandedMap.size > 0;
    let projEntryPos = entryPos;
    let projExitPos = exitPos;
    const projPositions = new Map<string, { x: number; y: number }>();

    if (useExpandedLayout) {
      if (!isLB) {
        const wiredOrdered = wiringStatus.wiredIds
          .map((id) => draft.nodes.find((n) => n.id === id))
          .filter((n): n is GraphCanvasNode => Boolean(n));
        const unwired = draft.nodes.filter((n) => !wiredSet.has(n.id));
        const cols = chainColumnCount(wiredOrdered.length);
        const colWidths: number[] = Array(cols).fill(TOP_PROXY_W);
        const rowCount = Math.max(1, Math.ceil(wiredOrdered.length / cols));
        const rowHeights: number[] = Array(rowCount).fill(TOP_PROXY_H);

        wiredOrdered.forEach((cn, idx) => {
          const r = Math.floor(idx / cols);
          const colInRow = idx % cols;
          const c = r % 2 === 0 ? colInRow : cols - 1 - colInRow;
          const sz = sizes.get(cn.id) || { w: TOP_PROXY_W, h: TOP_PROXY_H };
          colWidths[c] = Math.max(colWidths[c], sz.w);
          rowHeights[r] = Math.max(rowHeights[r], sz.h);
        });

        const colOffsets: number[] = [];
        let accX = 30 + ENTRY_W + 76;
        for (let c = 0; c < cols; c++) {
          colOffsets.push(accX);
          accX += colWidths[c] + 72;
        }
        const rowOffsets: number[] = [];
        let accY = 60;
        for (let r = 0; r < rowCount; r++) {
          rowOffsets.push(accY);
          accY += rowHeights[r] + (rowCount > 1 ? 64 : 0);
        }

        wiredOrdered.forEach((cn, idx) => {
          const r = Math.floor(idx / cols);
          const colInRow = idx % cols;
          const c = r % 2 === 0 ? colInRow : cols - 1 - colInRow;
          const sz = sizes.get(cn.id) || { w: TOP_PROXY_W, h: TOP_PROXY_H };
          projPositions.set(cn.id, {
            x: colOffsets[c] + (colWidths[c] - sz.w) / 2,
            y: rowOffsets[r] + (rowHeights[r] - sz.h) / 2,
          });
        });

        const totalMainH = Math.max(ENTRY_H, accY - (rowCount > 1 ? 64 : 0) - 60);
        if (unwired.length > 0) {
          let ux = 30 + ENTRY_W + 76;
          const uy = 60 + totalMainH + 48;
          for (const cn of unwired) {
            const sz = sizes.get(cn.id) || { w: TOP_PROXY_W, h: TOP_PROXY_H };
            projPositions.set(cn.id, { x: ux, y: uy });
            ux += sz.w + 48;
          }
        }

        projEntryPos = { x: 30, y: rowOffsets[0] + (rowHeights[0] - ENTRY_H) / 2 };
        const lastIdx = Math.max(0, wiredOrdered.length - 1);
        const lastRow = Math.floor(lastIdx / cols);
        projExitPos =
          lastRow % 2 === 0
            ? { x: accX, y: rowOffsets[lastRow] + (rowHeights[lastRow] - ENTRY_H) / 2 }
            : { x: 30, y: rowOffsets[lastRow] + (rowHeights[lastRow] - ENTRY_H) / 2 };
      } else {
        const maxW = draft.nodes.reduce((m, n) => Math.max(m, sizes.get(n.id)?.w || TOP_PROXY_W), TOP_PROXY_W);
        let curY = 40;
        const centerX = 30 + ENTRY_W + 84;
        for (const cn of draft.nodes) {
          const sz = sizes.get(cn.id) || { w: TOP_PROXY_W, h: TOP_PROXY_H };
          projPositions.set(cn.id, { x: centerX + (maxW - sz.w) / 2, y: curY });
          curY += sz.h + 28;
        }
        const totalH = Math.max(ENTRY_H, curY - 28 - 40);
        const midY = 40 + totalH / 2;
        projEntryPos = { x: 30, y: midY - ENTRY_H / 2 };
        projExitPos = { x: centerX + maxW + 84, y: midY - ENTRY_H / 2 };
      }
    }

    const topPosMap = new Map<string, { x: number; y: number }>();
    const topSizeMap = new Map<string, { w: number; h: number }>();
    topPosMap.set(GRAPH_ENTRY_NODE_ID, projEntryPos);
    topSizeMap.set(GRAPH_ENTRY_NODE_ID, { w: ENTRY_W, h: ENTRY_H });
    topPosMap.set(GRAPH_EXIT_NODE_ID, projExitPos);
    topSizeMap.set(GRAPH_EXIT_NODE_ID, { w: ENTRY_W, h: ENTRY_H });
    for (const cn of draft.nodes) {
      topPosMap.set(
        cn.id,
        useExpandedLayout
          ? projPositions.get(cn.id) || { x: cn.x || 300, y: cn.y || 140 }
          : { x: cn.x || 300, y: cn.y || 140 }
      );
      topSizeMap.set(cn.id, sizes.get(cn.id) || { w: TOP_PROXY_W, h: TOP_PROXY_H });
    }
    const topHandles = !isLB
      ? computeChainHandleOrientations(draft.edges, topPosMap, topSizeMap)
      : null;

    const nodes: Node[] = [
      {
        id: GRAPH_ENTRY_NODE_ID,
        type: 'entryPort',
        position: projEntryPos,
        draggable: !useExpandedLayout,
        selectable: false,
        deletable: false,
        data: {
          label: t('graph.entry'),
          sourcePosition: topHandles?.get(GRAPH_ENTRY_NODE_ID)?.sourcePosition ?? Position.Right,
        },
      },
      {
        id: GRAPH_EXIT_NODE_ID,
        type: 'exitPort',
        position: projExitPos,
        draggable: !useExpandedLayout,
        selectable: false,
        deletable: false,
        data: {
          label: t('graph.exit'),
          targetPosition: topHandles?.get(GRAPH_EXIT_NODE_ID)?.targetPosition ?? Position.Left,
          testStatus: (() => {
            const exitEdges = draft.edges
              .filter((e) => e.target === GRAPH_EXIT_NODE_ID)
              .map((e) => edgeTestMap[`${draft.id}:${e.source}->${e.target}`]);
            if (exitEdges.some((es) => es?.status === 'testing')) return 'testing' as const;
            if (exitEdges.some((es) => es?.status === 'passed')) return 'passed' as const;
            if (exitEdges.some((es) => es?.status === 'failed')) return 'failed' as const;
            return undefined;
          })(),
        },
      },
    ];

    const extraEdges: Edge[] = [];

    for (const cn of draft.nodes) {
      const nodeKey = `${draft.id}:${cn.id}`;
      const isTraced = tracedSet.has(nodeKey);
      const isActiveBranch = isLB && currentState?.activeNodeId === cn.id;
      const tStatus = nodeTestMap[nodeKey];
      const h = topHandles?.get(cn.id);
      const pos = topPosMap.get(cn.id) || { x: cn.x || 300, y: cn.y || 140 };

      if (cn.kind === 'graph') {
        const sg = allGraphs.find((g) => g.id === cn.targetId);
        const st = sg ? runtimeStates[sg.id] : undefined;
        const expanded = expandedMap.get(cn.id);
        if (expanded && sg) {
          nodes.push({
            id: cn.id,
            type: 'expandedSubGraph',
            position: pos,
            draggable: false,
            selected: selectedNodeId === cn.id,
            zIndex: 1,
            style: { width: expanded.width, height: expanded.height },
            data: {
              canvasNode: cn,
              subGraph: sg,
              subState: st,
              displayName: cn.label || sg.name,
              isLBParent: isLB,
              isActiveBranch,
              isTraced,
              isDark,
              instanceKey: cn.id,
              onToggleExpand: handleToggleExpand,
              onDrillIn: handleDrillIn,
              testStatus: tStatus,
              targetPosition: h?.targetPosition,
              sourcePosition: h?.sourcePosition,
            } satisfies ExpandedSubGraphData,
          });
          // Child nodes MUST follow their parent node
          nodes.push(...expanded.nodes);
          extraEdges.push(...expanded.edges);
        } else {
          nodes.push({
            id: cn.id,
            type: 'subGraphNode',
            position: pos,
            draggable: !useExpandedLayout,
            selected: selectedNodeId === cn.id,
            data: {
              canvasNode: cn,
              subGraph: sg,
              subState: st,
              displayName: cn.label || sg?.name || t('graphUtil.deletedSubGraph'),
              missing: !sg,
              isLBParent: isLB,
              isActiveBranch,
              isTraced,
              instanceKey: cn.id,
              canExpand: true,
              onToggleExpand: handleToggleExpand,
              onDrillIn: handleDrillIn,
              testStatus: tStatus,
              targetPosition: h?.targetPosition,
              sourcePosition: h?.sourcePosition,
            } satisfies CanvasGraphNodeData,
          });
        }
      } else {
        const p = proxyMap.get(cn.targetId);
        const subInfo = subGroupLookup.get(cn.targetId);
        const isDirect = cn.targetId === 'DIRECT';
        const isReject = cn.targetId === 'REJECT';
        const missing = !p && !subInfo && !isDirect && !isReject;
        nodes.push({
          id: cn.id,
          type: 'proxyNode',
          position: pos,
          draggable: !useExpandedLayout,
          selected: selectedNodeId === cn.id,
          data: {
            canvasNode: cn,
            proxy: p,
            displayName:
              cn.label ||
              (isDirect
                ? t('common.direct')
                : isReject
                ? t('common.reject')
                : p?.name || subInfo?.label || cn.targetId),
            subtitle: isDirect
              ? t('graph.directExitChain')
              : isReject
              ? t('graph.rejectConn')
              : p
              ? `${p.source === '手动添加' ? t('proxies.sourceManual') : p.source} · ${p.host}:${p.port}`
              : subInfo?.subtitle || t('graphUtil.missingNode'),
            protocol: isDirect ? 'DIRECT' : isReject ? 'REJECT' : p?.protocol || subInfo?.protocol,
            latency: p?.latency,
            missing,
            isLBParent: isLB,
            isActiveBranch,
            isTraced,
            testStatus: tStatus,
            targetPosition: h?.targetPosition,
            sourcePosition: h?.sourcePosition,
          } satisfies CanvasProxyNodeData,
        });
      }
    }

    const edges: Edge[] = draft.edges.map((e) => {
      const edgeStatus = edgeTestMap[`${draft.id}:${e.source}->${e.target}`];
      const srcStatus = e.source === GRAPH_ENTRY_NODE_ID ? undefined : nodeTestMap[`${draft.id}:${e.source}`]?.status;
      const dstStatus = e.target === GRAPH_EXIT_NODE_ID ? undefined : nodeTestMap[`${draft.id}:${e.target}`]?.status;
      const srcTraced =
        e.source === GRAPH_ENTRY_NODE_ID || tracedSet.has(`${draft.id}:${e.source}`);
      const dstTraced =
        e.target === GRAPH_EXIT_NODE_ID || tracedSet.has(`${draft.id}:${e.target}`);
      const isEdgeFailed = edgeStatus ? edgeStatus.status === 'failed' : dstStatus === 'failed';
      const isEdgeTesting = edgeStatus ? edgeStatus.status === 'testing' : dstStatus === 'testing';
      const isEdgePassed = edgeStatus
        ? edgeStatus.status === 'passed'
        : (e.source === GRAPH_ENTRY_NODE_ID && dstStatus === 'passed') ||
          (srcStatus === 'passed' && dstStatus === 'passed') ||
          (srcStatus === 'passed' && e.target === GRAPH_EXIT_NODE_ID && Boolean(lastTest && lastTest.latency > 0));
      const isEdgeSkipped = edgeStatus?.status === 'skipped';
      const isEdgeTraced = Boolean(lastTest && lastTest.latency > 0 && srcTraced && dstTraced);
      const isWired =
        (e.source === GRAPH_ENTRY_NODE_ID || wiredSet.has(e.source)) &&
        (e.target === GRAPH_EXIT_NODE_ID || wiredSet.has(e.target));

      if (isLB) {
        const branchNodeId = e.source === GRAPH_ENTRY_NODE_ID ? e.target : e.source;
        const isActiveEdge = Boolean(currentState?.activeNodeId) && branchNodeId === currentState?.activeNodeId;
        const branchCanvasNode = draft.nodes.find((n) => n.id === branchNodeId);
        const branchProxy = branchCanvasNode?.kind === 'proxy' ? proxyMap.get(branchCanvasNode.targetId) : undefined;
        const branchSubState = branchCanvasNode?.kind === 'graph' ? runtimeStates[branchCanvasNode.targetId] : undefined;
        const isBranchTimedOut =
          isEdgeFailed ||
          (!isEdgeTesting &&
            !isEdgePassed &&
            ((branchProxy?.latency !== undefined && branchProxy.latency < 0) ||
              (branchSubState?.latency !== undefined && branchSubState.latency < 0)));

        const lbStroke = isEdgeTesting
          ? 'var(--primary)'
          : isActiveEdge
          ? 'var(--success)'
          : isBranchTimedOut
          ? 'var(--border)'
          : isWired
          ? '#0891b2'
          : 'var(--border)';

        return {
          id: e.id,
          source: e.source,
          target: e.target,
          type: 'default',
          animated: isEdgeTesting || isActiveEdge,
          style: {
            stroke: lbStroke,
            strokeWidth: isEdgeTesting ? 3 : isActiveEdge ? 2.8 : isBranchTimedOut ? 1.5 : 1.8,
            opacity: isEdgeSkipped || isBranchTimedOut ? 0.42 : 1,
          },
          markerEnd: {
            type: MarkerType.ArrowClosed,
            color: lbStroke,
            width: 16,
            height: 16,
          },
        };
      }

      const stroke = isEdgeFailed
        ? 'var(--destructive)'
        : isEdgeTesting
        ? 'var(--primary)'
        : isEdgePassed || isEdgeTraced
        ? 'var(--success)'
        : isWired
        ? isLB
          ? '#0891b2'
          : '#722ed1'
        : 'var(--border)';

      const edgeLabel = isEdgeTesting
        ? t('graph.connecting')
        : isEdgeFailed
        ? t('graph.connFailed')
        : isEdgePassed && edgeStatus?.latency && edgeStatus.latency > 0
        ? `${edgeStatus.latency} ms`
        : undefined;
      const latColor =
        edgeStatus?.latency && edgeStatus.latency >= 800
          ? isDark
            ? '#f87171'
            : '#b91c1c'
          : edgeStatus?.latency && edgeStatus.latency >= 300
          ? isDark
            ? '#fbbf24'
            : '#b45309'
          : isDark
          ? '#34d399'
          : '#047857';

      return {
        id: e.id,
        source: e.source,
        target: e.target,
        type: isLB ? 'default' : 'smoothstep',
        animated: isEdgeFailed || isEdgeTesting || isEdgeTraced || (testing && isEdgePassed),
        label: edgeLabel,
        labelStyle: edgeLabel
          ? {
              fontSize: 11,
              fontWeight: 700,
              fontFamily: isEdgePassed ? 'ui-monospace, SFMono-Regular, Menlo, monospace' : undefined,
              fill: isEdgeTesting
                ? isDark
                  ? '#93c5fd'
                  : '#1d4ed8'
                : isEdgeFailed
                ? isDark
                  ? '#fca5a5'
                  : '#b91c1c'
                : latColor,
            }
          : undefined,
        labelBgStyle: edgeLabel
          ? {
              fill: isEdgeTesting
                ? isDark
                  ? '#172554'
                  : '#eff6ff'
                : isEdgeFailed
                ? isDark
                  ? '#450a0a'
                  : '#fef2f2'
                : isDark
                ? '#0f172a'
                : '#ffffff',
              stroke: isEdgeTesting
                ? isDark
                  ? '#2563eb'
                  : '#93c5fd'
                : isEdgeFailed
                ? isDark
                  ? '#ef4444'
                  : '#fca5a5'
                : isDark
                ? '#10b981'
                : '#86efac',
              strokeWidth: 1,
              fillOpacity: 0.96,
            }
          : undefined,
        labelBgPadding: [6, 3] as [number, number],
        labelBgBorderRadius: 6,
        style: {
          stroke,
          strokeWidth: isEdgeTesting ? 3.2 : isEdgeFailed || isEdgePassed || isEdgeTraced ? 2.8 : 2,
          opacity: isEdgeSkipped ? 0.45 : 1,
        },
        markerEnd: {
          type: MarkerType.ArrowClosed,
          color: stroke,
          width: 16,
          height: 16,
        },
      };
    });

    const shallowEqualRecord = (
      a: Record<string, unknown> | undefined,
      b: Record<string, unknown> | undefined
    ): boolean => {
      if (a === b) return true;
      if (!a || !b) return false;
      const keysA = Object.keys(a);
      const keysB = Object.keys(b);
      if (keysA.length !== keysB.length) return false;
      for (const k of keysA) {
        if (!Object.is(a[k], b[k])) return false;
      }
      return true;
    };

    setRfNodes((prev) => {
      const prevById = new Map(prev.map((n) => [n.id, n]));
      let anyChanged = prev.length !== nodes.length;
      const next = nodes.map((n) => {
        const prevNode = prevById.get(n.id);
        if (!prevNode) {
          anyChanged = true;
          return n;
        }
        const keepSelected = Boolean(prevNode.selected) && n.selectable !== false;
        const keepMeasured = prevNode.type === n.type ? prevNode.measured : undefined;
        const sameData = shallowEqualRecord(
          prevNode.data as Record<string, unknown>,
          n.data as Record<string, unknown>
        );
        if (
          sameData &&
          prevNode.type === n.type &&
          prevNode.position.x === n.position.x &&
          prevNode.position.y === n.position.y &&
          Boolean(prevNode.draggable) === Boolean(n.draggable) &&
          Boolean(prevNode.selectable) === Boolean(n.selectable) &&
          Boolean(prevNode.deletable) === Boolean(n.deletable) &&
          prevNode.parentId === n.parentId &&
          Boolean(prevNode.selected) === keepSelected &&
          prevNode.measured === keepMeasured &&
          prevNode.zIndex === n.zIndex
        ) {
          return prevNode;
        }
        anyChanged = true;
        return {
          ...n,
          data: sameData ? prevNode.data : n.data,
          ...(keepMeasured ? { measured: keepMeasured } : {}),
          ...(prevNode.dragging ? { dragging: true } : {}),
          ...(keepSelected ? { selected: true } : {}),
        };
      });
      return anyChanged ? next : prev;
    });
    setRfEdges([...edges, ...extraEdges]);

    if (topHandles) {
      const sig = Array.from(topHandles.entries())
        .map(([id, h]) => `${id}:${h.targetPosition}:${h.sourcePosition}`)
        .join('|');
      if (sig !== lastHandleSigRef.current) {
        lastHandleSigRef.current = sig;
        const ids = Array.from(topHandles.keys());
        window.requestAnimationFrame(() => {
          updateNodeInternals(ids);
        });
      }
    }
  }, [
    draft,
    entryPos,
    exitPos,
    allGraphs,
    proxyMap,
    subGroupLookup,
    runtimeStates,
    currentState,
    wiringStatus.wiredIds,
    tracedSet,
    lastTest,
    nodeTestMap,
    edgeTestMap,
    testing,
    isLB,
    isDark,
    expandedKeys,
    buildExpandedSubFlow,
    handleToggleExpand,
    handleDrillIn,
    setRfNodes,
    setRfEdges,
    updateNodeInternals,
  ]);

  // Persist dragged positions back into draft state (ignored while sub-graphs are expanded or read-only)
  const handleNodeDragStop: OnNodeDrag<Node> = useCallback(
    (_evt, node, draggedNodes) => {
      if (expandedKeys.size > 0 || isReadOnly) return;
      const moved = draggedNodes && draggedNodes.length > 0 ? draggedNodes : [node];
      const posUpdates = new Map<string, { x: number; y: number }>();
      for (const m of moved) {
        if (m.id === GRAPH_ENTRY_NODE_ID) {
          setEntryPos(m.position);
        } else if (m.id === GRAPH_EXIT_NODE_ID) {
          setExitPos(m.position);
        } else if (!m.id.startsWith('sub__') && !m.id.startsWith('sube__')) {
          posUpdates.set(m.id, {
            x: Math.round(m.position.x),
            y: Math.round(m.position.y),
          });
        }
      }
      if (posUpdates.size === 0) return;
      setDraft((prev) => ({
        ...prev,
        nodes: prev.nodes.map((n) => {
          const nextPos = posUpdates.get(n.id);
          return nextPos ? { ...n, x: nextPos.x, y: nextPos.y } : n;
        }),
      }));
      setDirty(true);
    },
    [expandedKeys.size, isReadOnly]
  );

  const handleSelectionChange: OnSelectionChangeFunc = useCallback(({ nodes }) => {
    const nextIds = nodes
      .map((n) => n.id)
      .filter(
        (id) =>
          id !== GRAPH_ENTRY_NODE_ID &&
          id !== GRAPH_EXIT_NODE_ID &&
          !id.startsWith('sub__') &&
          !id.startsWith('sube__')
      );
    setSelectedNodeIds((prev) => {
      if (prev.length === nextIds.length && prev.every((id, idx) => id === nextIds[idx])) {
        return prev;
      }
      return nextIds;
    });
  }, []);

  const clearSelection = useCallback(() => {
    setSelectedNodeIds([]);
    setRfNodes((prev) => prev.map((n) => (n.selected ? { ...n, selected: false } : n)));
  }, [setRfNodes]);

  const selectOnlyNode = useCallback(
    (nodeId: string) => {
      setSelectedNodeIds([nodeId]);
      setRfNodes((prev) => prev.map((n) => ({ ...n, selected: n.id === nodeId })));
    },
    [setRfNodes]
  );

  const handleConnect: OnConnect = useCallback(
    (conn: Connection) => {
      if (isReadOnly) return;
      if (!conn.source || !conn.target || conn.source === conn.target) return;
      if (conn.source === GRAPH_EXIT_NODE_ID || conn.target === GRAPH_ENTRY_NODE_ID) return;

      let cycleWarn = false;
      let changed = false;
      setDraft((prev) => {
        if (prev.kind === 'chain') {
          if (chainEdgeCreatesLoop(prev.edges, conn.source!, conn.target!)) {
            cycleWarn = true;
            return prev;
          }
          // Enforce single outgoing per source and single incoming per target
          const filtered = prev.edges.filter(
            (e) => e.source !== conn.source && e.target !== conn.target
          );
          const nextEdge: GraphEdge = {
            id: `e-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
            source: conn.source!,
            target: conn.target!,
          };
          changed = true;
          return { ...prev, edges: [...filtered, nextEdge] };
        }
        // LB canvas: deduplicate exact edge
        if (prev.edges.some((e) => e.source === conn.source && e.target === conn.target)) {
          return prev;
        }
        const nextEdge: GraphEdge = {
          id: `e-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          source: conn.source!,
          target: conn.target!,
        };
        changed = true;
        return { ...prev, edges: [...prev.edges, nextEdge] };
      });
      if (cycleWarn) {
        message.warning(t('graph.chainCycleWarn'));
      } else if (changed) {
        setDirty(true);
      }
    },
    [isReadOnly, message, t]
  );

  const handleEdgesDelete: OnEdgesDelete = useCallback((deleted) => {
    if (isReadOnly) return;
    const delIds = new Set(deleted.map((e) => e.id));
    setDraft((prev) => ({
      ...prev,
      edges: prev.edges.filter((e) => !delIds.has(e.id)),
    }));
    setDirty(true);
  }, [isReadOnly]);

  const handleNodesDelete: OnNodesDelete = useCallback((deleted) => {
    if (isReadOnly) return;
    const delIds = new Set(
      deleted
        .map((n) => n.id)
        .filter((id) => id !== GRAPH_ENTRY_NODE_ID && id !== GRAPH_EXIT_NODE_ID)
    );
    if (delIds.size === 0) return;
    setDraft((prev) => ({
      ...prev,
      nodes: prev.nodes.filter((n) => !delIds.has(n.id)),
      edges: prev.edges.filter((e) => !delIds.has(e.source) && !delIds.has(e.target)),
    }));
    setSelectedNodeIds((cur) => cur.filter((id) => !delIds.has(id)));
    setDirty(true);
  }, [isReadOnly]);

  const addCanvasNodes = useCallback(
    (
      items: { kind: 'proxy' | 'graph'; targetId: string; label?: string }[],
      basePos?: { x: number; y: number }
    ) => {
      if (items.length === 0) return;
      const existingKeys = new Set(draft.nodes.map((n) => `${n.kind}:${n.targetId}`));
      const uniqueItems: { kind: 'proxy' | 'graph'; targetId: string; label?: string }[] = [];
      for (const item of items) {
        const key = `${item.kind}:${item.targetId}`;
        if (existingKeys.has(key)) continue;
        existingKeys.add(key);
        uniqueItems.push(item);
      }
      if (uniqueItems.length === 0) return;

      const addedProxyIds = new Set(
        uniqueItems.filter((it) => it.kind === 'proxy').map((it) => it.targetId)
      );
      if (addedProxyIds.size > 0) {
        setCheckedProxyIds((prev) => prev.filter((id) => !addedProxyIds.has(id)));
      }

      setDraft((prev) => {
        const prevKeys = new Set(prev.nodes.map((n) => `${n.kind}:${n.targetId}`));
        const nextNodes = [...prev.nodes];
        const nextEdges = [...prev.edges];
        let added = 0;
        uniqueItems.forEach((item, idx) => {
          const key = `${item.kind}:${item.targetId}`;
          if (prevKeys.has(key)) return;
          prevKeys.add(key);
          const nid = `n-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}-${idx}`;
          const totalIdx = nextNodes.length;
          let x: number;
          let y: number;
          if (basePos) {
            x = Math.round(basePos.x + (prev.kind === 'chain' ? added * 250 : 0));
            y = Math.round(basePos.y + (prev.kind === 'load-balance' ? added * 108 : 0));
          } else if (prev.kind === 'chain') {
            const cols = Math.max(3, chainColumnCount(totalIdx + 1));
            const row = Math.floor(totalIdx / cols);
            const colInRow = totalIdx % cols;
            const col = row % 2 === 0 ? colInRow : cols - 1 - colInRow;
            x = 210 + col * 286;
            y = 70 + row * 172;
          } else {
            x = 280;
            y = 60 + totalIdx * 108;
          }
          nextNodes.push({
            id: nid,
            kind: item.kind,
            targetId: item.targetId,
            label: item.label || '',
            disabled: false,
            weight: 1,
            x,
            y,
          });
          // LB canvases auto-wire Entry -> node -> Exit
          if (prev.kind === 'load-balance') {
            nextEdges.push(
              {
                id: `e-in-${nid}`,
                source: GRAPH_ENTRY_NODE_ID,
                target: nid,
              },
              {
                id: `e-out-${nid}`,
                source: nid,
                target: GRAPH_EXIT_NODE_ID,
              }
            );
          }
          added++;
        });
        if (added === 0) return prev;
        return { ...prev, nodes: nextNodes, edges: nextEdges };
      });
      setDirty(true);
    },
    [draft.nodes]
  );

  // Drag & drop from left Asset Pool onto canvas
  const handleDragOver = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
  }, []);

  const handleDrop = useCallback(
    (e: React.DragEvent) => {
      e.preventDefault();
      if (isReadOnly) return;
      const raw = e.dataTransfer.getData('application/proxydeck-node');
      if (!raw) return;
      try {
        const item = JSON.parse(raw) as { kind: 'proxy' | 'graph'; targetId: string; label?: string };
        if (item.kind === 'graph' && wouldCreateCycle(allGraphs, draft.id, item.targetId)) {
          message.warning(t('graph.refCycleWarn'));
          return;
        }
        if (draft.nodes.some((n) => n.kind === item.kind && n.targetId === item.targetId)) {
          message.info(t('graph.alreadyInCanvas'));
          return;
        }
        const pos = reactFlow.screenToFlowPosition({ x: e.clientX, y: e.clientY });
        addCanvasNodes([item], pos);
      } catch {
        // ignore invalid drag payload
      }
    },
    [allGraphs, draft.id, draft.nodes, isReadOnly, message, reactFlow, addCanvasNodes, t]
  );

  const handleSave = useCallback(async () => {
    if (!draft.name.trim()) {
      message.warning(t('graph.nameRequired'));
      return;
    }
    setSaving(true);
    try {
      const saved = await onSaveGraph(draft);
      setDraft(saved);
      setDirty(false);
    } catch {
      // error toast handled by caller
    } finally {
      setSaving(false);
    }
  }, [draft, message, onSaveGraph, t]);

  const handleAutoLayout = useCallback(() => {
    const layout = computeAutoLayout(draft);
    setDraft((prev) => ({ ...prev, nodes: layout.nodes }));
    setEntryPos(layout.entryPos);
    setExitPos(layout.exitPos);
    if (!isReadOnly) {
      setDirty(true);
    }
    window.requestAnimationFrame(() => {
      reactFlow.fitView({ padding: 0.22, duration: 220 });
    });
  }, [draft, isReadOnly, reactFlow]);

  const handleAutoConnectChain = useCallback(() => {
    if (draft.kind !== 'chain') return;
    const edges = buildSequentialChainEdges(draft.nodes);
    setDraft((prev) => ({ ...prev, edges }));
    setDirty(true);
    message.success(t('graph.autoChained'));
  }, [draft.kind, draft.nodes, message, t]);

  const nodeDisplayLabel = useCallback(
    (cn: GraphCanvasNode) => {
      if (cn.label) return cn.label;
      if (cn.kind === 'graph') return allGraphs.find((g) => g.id === cn.targetId)?.name || t('graphUtil.deletedSubGraph');
      if (cn.targetId === 'DIRECT') return 'DIRECT';
      if (cn.targetId === 'REJECT') return 'REJECT';
      return proxyMap.get(cn.targetId)?.name || subGroupLookup.get(cn.targetId)?.label || cn.targetId;
    },
    [allGraphs, proxyMap, subGroupLookup, t]
  );

  const effectiveProbe = useMemo<GraphProbeConfig>(() => {
    if (draft.probe) {
      return {
        method: draft.probe.method === 'tcp' ? 'tcp' : 'http',
        url: draft.probe.url || '',
        intervalSec: draft.probe.intervalSec ?? 0,
        timeoutSec: draft.probe.timeoutSec ?? 0,
        concurrency: draft.probe.concurrency ?? 8,
      };
    }
    return {
      method: draft.loadBalance?.probeMethod === 'tcp' ? 'tcp' : 'http',
      url: draft.loadBalance?.probeUrl || '',
      intervalSec: draft.loadBalance?.probeIntervalSec ?? 0,
      timeoutSec: 0,
      concurrency: 8,
    };
  }, [draft.probe, draft.loadBalance]);

  const updateProbeConfig = useCallback(
    (patch: Partial<GraphProbeConfig>) => {
      setDraft((prev) => {
        const current: GraphProbeConfig = prev.probe
          ? { ...prev.probe }
          : {
              method: prev.loadBalance?.probeMethod === 'tcp' ? 'tcp' : 'http',
              url: prev.loadBalance?.probeUrl || '',
              intervalSec: prev.loadBalance?.probeIntervalSec ?? 0,
              timeoutSec: 0,
              concurrency: 8,
            };
        const next: GraphProbeConfig = { ...current, ...patch };
        return {
          ...prev,
          probe: next,
          loadBalance:
            prev.kind === 'load-balance'
              ? {
                  ...(prev.loadBalance || { strategy: 'lowest-latency' }),
                  probeMethod: next.method || 'http',
                  probeUrl: next.url || '',
                  probeIntervalSec: next.intervalSec ?? 0,
                }
              : prev.loadBalance,
        };
      });
      setDirty(true);
    },
    []
  );

  const wiredEnabledNodes = useMemo(() => {
    const byId = new Map(draft.nodes.map((n) => [n.id, n]));
    return wiringStatus.wiredIds
      .map((id) => byId.get(id))
      .filter((n): n is GraphCanvasNode => Boolean(n && !n.disabled));
  }, [draft.nodes, wiringStatus.wiredIds]);

  const runGraphTest = useCallback(
    async (overrideOpts?: Partial<GraphTestOptions>) => {
      if (dirty && !isReadOnly) {
        try {
          setSaving(true);
          const saved = await onSaveGraph(draft);
          setDraft(saved);
          setDirty(false);
        } catch {
          setSaving(false);
          return;
        } finally {
          setSaving(false);
        }
      }

      const runId = `run-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
      activeRunIdRef.current = runId;
      setTestPickerOpen(false);
      setTesting(true);
      setLastTest(null);
      setTestProgress(null);
      setNodeTestMap({});
      setEdgeTestMap({});

      const branchOverrides: Record<string, string> = {};
      for (const [k, v] of Object.entries(testBranchOverrides)) {
        if (k && v) branchOverrides[k] = v;
      }

      const opts: GraphTestOptions = {
        runId,
        stepByStep: true,
        ...(Object.keys(branchOverrides).length > 0 ? { branchOverrides } : {}),
        ...overrideOpts,
      };

      if (!overrideOpts && !isLB) {
        if (testMode === 'stop-at' && testStopNodeId) {
          opts.stopAtNodeId = testStopNodeId;
        } else if (testMode === 'custom' && testSelectedNodeIds.length > 0) {
          opts.selectedNodeIds = testSelectedNodeIds;
        }
      }

      try {
        const res = onTestGraphWithOptions
          ? await onTestGraphWithOptions(draft.id, opts)
          : await onTestGraph(draft.id);
        if (activeRunIdRef.current !== runId) return;
        setLastTest(res);
        if (Array.isArray(res.nodeResults) && res.nodeResults.length > 0) {
          const map: Record<string, GraphNodeTestStatus> = {};
          for (const st of res.nodeResults) {
            map[st.nodeKey] = st;
          }
          setNodeTestMap(map);
        }
        if (Array.isArray(res.edgeResults) && res.edgeResults.length > 0) {
          const eMap: Record<string, GraphEdgeTestStatus> = {};
          for (const st of res.edgeResults) {
            eMap[st.edgeKey] = st;
          }
          setEdgeTestMap(eMap);
        }
        if (res.latency > 0) {
          message.success(t('graph.testPassed', { latency: res.latency }));
        } else {
          message.warning(res.error ? t('graph.testFailed', { error: res.error }) : t('graph.testTimeout'));
        }
      } catch (err) {
        if (activeRunIdRef.current !== runId) return;
        message.error(t('graph.testFailed', { error: String(err) }));
      } finally {
        if (activeRunIdRef.current === runId) {
          setTesting(false);
          activeRunIdRef.current = null;
        }
      }
    },
    [
      dirty,
      isReadOnly,
      draft,
      isLB,
      testMode,
      testStopNodeId,
      testSelectedNodeIds,
      testBranchOverrides,
      wiredEnabledNodes,
      message,
      onSaveGraph,
      onTestGraph,
      onTestGraphWithOptions,
      t,
    ]
  );

  const handleCancelTest = useCallback(() => {
    const rid = activeRunIdRef.current;
    if (rid && onCancelGraphTest) {
      void onCancelGraphTest(rid);
    }
  }, [onCancelGraphTest]);

  const handleFocusNode = useCallback(
    (nodeId: string) => {
      if (!nodeId) return;
      const rfNode = rfNodes.find((n) => n.id === nodeId);
      if (!rfNode) return;
      const w = typeof rfNode.style?.width === 'number' ? rfNode.style.width : 220;
      const h = typeof rfNode.style?.height === 'number' ? rfNode.style.height : 92;
      reactFlow.setCenter(rfNode.position.x + w / 2, rfNode.position.y + h / 2, {
        zoom: 1,
        duration: 320,
      });
      selectOnlyNode(nodeId);
    },
    [rfNodes, reactFlow, selectOnlyNode]
  );

  const handleCreateSubGraph = async () => {
    const name = subCreateName.trim();
    if (!name) return;
    setSubCreating(true);
    try {
      const created = await onSaveGraph({
        id: '',
        name,
        kind: subCreateKind,
        remark: '',
        loadBalance:
          subCreateKind === 'load-balance'
            ? {
                strategy: 'lowest-latency',
                probeIntervalSec: 300,
                probeMethod: 'http',
                probeUrl: '',
                toleranceMs: 0,
              }
            : undefined,
        probe: {
          method: 'http',
          url: '',
          intervalSec: subCreateKind === 'load-balance' ? 300 : 0,
          timeoutSec: 0,
        },
        nodes: [],
        edges: [],
      });
      addCanvasNodes([{ kind: 'graph', targetId: created.id }]);
      setSubCreateOpen(false);
      setSubCreateName('');
      message.success(t('graph.subCreated', { name: created.name }));
    } catch {
      // toast shown by parent
    } finally {
      setSubCreating(false);
    }
  };

  const navigateWithAutoSave = async (fn: () => void) => {
    if (dirty && !isReadOnly) {
      try {
        setSaving(true);
        await onSaveGraph(draft);
        setDirty(false);
      } catch {
        return;
      } finally {
        setSaving(false);
      }
    }
    fn();
  };

  // Filtered asset pool lists
  const sourceOptions = useMemo(() => {
    const counts = new Map<string, number>();
    proxies.forEach((p) => counts.set(p.source, (counts.get(p.source) || 0) + 1));
    return Array.from(counts.entries()).map(([name, count]) => ({ name, count }));
  }, [proxies]);

  const filteredGraphs = useMemo(() => {
    const q = assetSearch.trim().toLowerCase();
    return allGraphs.filter((g) => {
      if (g.id === draft.id) return false;
      if (!q) return true;
      return g.name.toLowerCase().includes(q) || (g.remark || '').toLowerCase().includes(q);
    });
  }, [allGraphs, draft.id, assetSearch]);

  const filteredProxies = useMemo(() => {
    const q = assetSearch.trim().toLowerCase();
    return proxies
      .filter((p) => {
        const okSrc = proxySourceFilter === 'ALL' || p.source === proxySourceFilter;
        const okQ =
          !q ||
          p.name.toLowerCase().includes(q) ||
          p.host.toLowerCase().includes(q) ||
          p.protocol.toLowerCase().includes(q);
        return okSrc && okQ;
      })
      .sort((a, b) => {
        const ra = a.latency > 0 ? a.latency : a.latency === 0 ? 999999 : 1000000;
        const rb = b.latency > 0 ? b.latency : b.latency === 0 ? 999999 : 1000000;
        return ra - rb || zhCollator.compare(a.name, b.name);
      });
  }, [proxies, proxySourceFilter, assetSearch]);

  const canvasTargetSet = useMemo(() => {
    const set = new Set<string>();
    for (const n of draft.nodes) {
      set.add(`${n.kind}:${n.targetId}`);
    }
    return set;
  }, [draft.nodes]);

  const effectiveCheckedProxyIds = useMemo(
    () => checkedProxyIds.filter((id) => !canvasTargetSet.has(`proxy:${id}`)),
    [checkedProxyIds, canvasTargetSet]
  );

  const checkedProxySet = useMemo(() => new Set(effectiveCheckedProxyIds), [effectiveCheckedProxyIds]);

  const addableVisibleProxies = useMemo(
    () => filteredProxies.filter((p) => !canvasTargetSet.has(`proxy:${p.id}`)),
    [filteredProxies, canvasTargetSet]
  );

  const allVisibleProxiesChecked = useMemo(
    () => addableVisibleProxies.length > 0 && addableVisibleProxies.every((p) => checkedProxySet.has(p.id)),
    [addableVisibleProxies, checkedProxySet]
  );

  const toggleSelectAllVisibleProxies = useCallback(() => {
    if (addableVisibleProxies.length === 0) return;
    if (allVisibleProxiesChecked) {
      const visibleSet = new Set(addableVisibleProxies.map((p) => p.id));
      setCheckedProxyIds((prev) => prev.filter((id) => !visibleSet.has(id)));
    } else {
      setCheckedProxyIds((prev) => {
        const next = new Set(prev.filter((id) => !canvasTargetSet.has(`proxy:${id}`)));
        for (const p of addableVisibleProxies) next.add(p.id);
        return Array.from(next);
      });
    }
  }, [addableVisibleProxies, allVisibleProxiesChecked, canvasTargetSet]);

  const selectedNodes = useMemo(() => {
    if (selectedNodeIds.length === 0) return [];
    const idSet = new Set(selectedNodeIds);
    return draft.nodes.filter((n) => idSet.has(n.id));
  }, [draft.nodes, selectedNodeIds]);

  const selectedNode = useMemo(
    () => (selectedNodes.length === 1 ? selectedNodes[0] : null),
    [selectedNodes]
  );

  const updateSelectedNode = useCallback(
    (patch: Partial<GraphCanvasNode>) => {
      if (!selectedNodeId) return;
      setDraft((prev) => ({
        ...prev,
        nodes: prev.nodes.map((n) => (n.id === selectedNodeId ? { ...n, ...patch } : n)),
      }));
      setDirty(true);
    },
    [selectedNodeId]
  );

  const deleteSelectedNode = useCallback(() => {
    if (!selectedNodeId) return;
    setDraft((prev) => ({
      ...prev,
      nodes: prev.nodes.filter((n) => n.id !== selectedNodeId),
      edges: prev.edges.filter((e) => e.source !== selectedNodeId && e.target !== selectedNodeId),
    }));
    clearSelection();
    setDirty(true);
  }, [selectedNodeId, clearSelection]);

  const deleteSelectedNodes = useCallback(() => {
    if (isReadOnly || selectedNodeIds.length === 0) return;
    const delIds = new Set(selectedNodeIds);
    const count = delIds.size;
    setDraft((prev) => ({
      ...prev,
      nodes: prev.nodes.filter((n) => !delIds.has(n.id)),
      edges: prev.edges.filter((e) => !delIds.has(e.source) && !delIds.has(e.target)),
    }));
    clearSelection();
    setDirty(true);
    if (count > 1) {
      message.success(t('graph.nodesRemoved', { count }));
    }
  }, [isReadOnly, selectedNodeIds, clearSelection, message, t]);

  const setSelectedNodesDisabled = useCallback(
    (disabled: boolean) => {
      if (isReadOnly || selectedNodeIds.length === 0) return;
      const idSet = new Set(selectedNodeIds);
      setDraft((prev) => ({
        ...prev,
        nodes: prev.nodes.map((n) => (idSet.has(n.id) ? { ...n, disabled } : n)),
      }));
      setDirty(true);
    },
    [isReadOnly, selectedNodeIds]
  );

  const invalidNodeIds = useMemo(() => {
    const graphIdSet = new Set(allGraphs.map((g) => g.id));
    return draft.nodes
      .filter((cn) => {
        if (cn.kind === 'graph') {
          return !graphIdSet.has(cn.targetId);
        }
        return (
          !proxyMap.has(cn.targetId) &&
          !subGroupLookup.has(cn.targetId) &&
          cn.targetId !== 'DIRECT' &&
          cn.targetId !== 'REJECT'
        );
      })
      .map((cn) => cn.id);
  }, [draft.nodes, allGraphs, proxyMap, subGroupLookup]);

  const handleCleanInvalidNodes = useCallback(() => {
    if (isReadOnly || invalidNodeIds.length === 0) return;
    const delIds = new Set(invalidNodeIds);
    const count = delIds.size;
    setDraft((prev) => ({
      ...prev,
      nodes: prev.nodes.filter((n) => !delIds.has(n.id)),
      edges: prev.edges.filter((e) => !delIds.has(e.source) && !delIds.has(e.target)),
    }));
    setSelectedNodeIds((cur) => cur.filter((id) => !delIds.has(id)));
    setRfNodes((prev) =>
      prev.map((n) => (n.selected && delIds.has(n.id) ? { ...n, selected: false } : n))
    );
    setDirty(true);
    message.success(t('graph.invalidCleaned', { count }));
  }, [isReadOnly, invalidNodeIds, setRfNodes, message, t]);

  const urlOptions = useMemo(() => {
    const list = Array.from(
      new Set([defaultTestUrl, ...testUrls, effectiveProbe.url || ''].filter(Boolean))
    );
    return [
      { value: '', label: t('graph.followGlobal', { url: defaultTestUrl }) },
      ...list.map((u) => ({ value: u, label: u })),
    ];
  }, [defaultTestUrl, testUrls, effectiveProbe.url, t]);

  const openSubCreate = (kind: ProxyGraphKind) => {
    setSubCreateKind(kind);
    const prefix = kind === 'chain' ? t('proxies.chainProxy') : t('proxies.loadBalance');
    const count = allGraphs.filter((g) => g.kind === kind).length + 1;
    setSubCreateName(`${prefix} ${count}`);
    setSubCreateOpen(true);
  };

  return (
    <div className="flex flex-col h-full min-h-0 w-full">
      {/* Top Breadcrumb & Toolbar */}
      <div
        className="shrink-0 flex items-stretch border-b"
        style={{ backgroundColor: token.colorBgContainer, borderColor: token.colorBorderSecondary }}
      >
        <div
          className={`shrink-0 py-2 flex items-center ${
            leftOpen && !isReadOnly ? 'w-[276px] px-3 border-r justify-between' : 'pl-3 gap-1.5'
          }`}
          style={leftOpen && !isReadOnly ? { borderColor: token.colorBorderSecondary } : undefined}
        >
          <Button
            size="small"
            icon={<ArrowLeft className="w-3.5 h-3.5" />}
            onClick={() => navigateWithAutoSave(breadcrumbs.length > 1 ? onNavigateBack : onExitWorkspace)}
          >
            {breadcrumbs.length > 1 ? t('graph.backParent') : t('graph.backList')}
          </Button>
          {!isReadOnly && (
            <Button
              type="text"
              size="small"
              title={leftOpen ? t('graph.collapsePool') : t('graph.expandPool')}
              icon={leftOpen ? <PanelLeftClose className="w-4 h-4" /> : <PanelLeftOpen className="w-4 h-4" />}
              onClick={() => setLeftOpen((v) => !v)}
            />
          )}
        </div>

        <div className="flex-1 min-w-0 flex items-center justify-between gap-3 px-3 py-2 flex-wrap">
        <div className="flex items-center gap-2 min-w-0 flex-wrap">
          <div className="flex items-center gap-1.5 text-sm min-w-0 flex-wrap">
            <button
              type="button"
              className="opacity-65 hover:opacity-100 cursor-pointer bg-transparent border-0 p-0"
              style={{ color: token.colorText }}
              onClick={() => navigateWithAutoSave(onExitWorkspace)}
            >
              {t('graph.tabGraphs')}
            </button>
            {breadcrumbs.map((b, idx) => {
              const isLast = idx === breadcrumbs.length - 1;
              return (
                <React.Fragment key={`${b.id}-${idx}`}>
                  <ChevronRight className="w-3.5 h-3.5 opacity-40 shrink-0" />
                  <button
                    type="button"
                    disabled={isLast}
                    className={`inline-flex items-center gap-1.5 bg-transparent border-0 p-0 max-w-[220px] truncate ${
                      isLast ? 'font-semibold cursor-default' : 'opacity-70 hover:opacity-100 cursor-pointer'
                    }`}
                    style={{ color: isLast ? token.colorText : token.colorTextSecondary }}
                    onClick={() => !isLast && navigateWithAutoSave(() => onNavigateToBreadcrumb(idx))}
                  >
                    {b.kind === 'chain' ? (
                      <GitBranch className="w-4 h-4 text-[#722ed1] shrink-0" />
                    ) : (
                      <Scale className="w-4 h-4 text-[#0891b2] shrink-0" />
                    )}
                    <span className="truncate">{isLast ? draft.name : b.name}</span>
                  </button>
                </React.Fragment>
              );
            })}
          </div>
          <Tag
            color={wiringStatus.ready ? 'success' : 'warning'}
            style={{ margin: 0 }}
            title={wiringStatus.ready ? t('graph.wiringReadyTip') : wiringStatus.reason}
          >
            {wiringStatus.ready ? t('common.ready') : t('graph.draftNotWired')}
          </Tag>
          {isReadOnly && (
            <Tag color="geekblue" style={{ margin: 0 }}>
              {t('graph.subReadonly', { source: draft.source || t('common.readOnly') })}
            </Tag>
          )}
          {dirty && !isReadOnly && (
            <Tag color="processing" style={{ margin: 0 }}>
              {t('graph.unsaved')}
            </Tag>
          )}
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          {hasSubGraphsOnCanvas && (
            <Button
              size="small"
              type={anyExpanded ? 'primary' : 'default'}
              title={anyExpanded ? t('graph.collapseAllTip') : t('graph.expandAllTip')}
              icon={anyExpanded ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
              onClick={handleToggleExpandAll}
            >
              {anyExpanded ? t('graph.collapseInner') : t('graph.showInner')}
            </Button>
          )}
          {!isLB && !isReadOnly && (
            <Button
              size="small"
              icon={<Workflow className="w-3.5 h-3.5" />}
              disabled={draft.nodes.length === 0}
              onClick={handleAutoConnectChain}
            >
              {t('graph.autoChain')}
            </Button>
          )}
          {!isReadOnly && invalidNodeIds.length > 0 && (
            <Button
              size="small"
              danger
              title={t('graph.cleanInvalidTip', { count: invalidNodeIds.length })}
              icon={<Trash2 className="w-3.5 h-3.5" />}
              onClick={handleCleanInvalidNodes}
            >
              {t('graph.cleanInvalid', { count: invalidNodeIds.length })}
            </Button>
          )}
          <Button
            size="small"
            type={selectMode ? 'primary' : 'default'}
            title={
              selectMode
                ? t('graph.boxSelectOnTip')
                : t('graph.boxSelectOffTip')
            }
            icon={<BoxSelect className="w-3.5 h-3.5" />}
            onClick={() => setSelectMode((v) => !v)}
          >
            {t('graph.boxSelect')}
          </Button>
          <Button
            size="small"
            icon={<LayoutGrid className="w-3.5 h-3.5" />}
            onClick={handleAutoLayout}
          >
            {t('graph.autoLayout')}
          </Button>
          {testing ? (
            <Button
              size="small"
              danger
              icon={<Square className="w-3 h-3 fill-current" />}
              onClick={handleCancelTest}
            >
              {t('graph.stopTest')}
            </Button>
          ) : isLB ? (
            <Button
              size="small"
              icon={<Play className="w-3.5 h-3.5" />}
              disabled={!wiringStatus.ready}
              onClick={() => void runGraphTest()}
            >
              {t('graph.testAllNodes')}
            </Button>
          ) : (
            <div className="inline-flex items-center">
              <Button
                size="small"
                icon={<Play className="w-3.5 h-3.5" />}
                disabled={!wiringStatus.ready}
                style={{ borderTopRightRadius: 0, borderBottomRightRadius: 0 }}
                onClick={() => void runGraphTest()}
              >
                {testMode === 'stop-at'
                  ? t('graph.testStopAt')
                  : testMode === 'custom'
                  ? t('graph.testCustomNodes')
                  : t('graph.testChain')}
              </Button>
              <Popover
                open={testPickerOpen}
                onOpenChange={setTestPickerOpen}
                align="end"
                className="w-[320px] p-3"
                content={
                  <div className="space-y-3 text-xs">
                    <div className="font-semibold text-[12px]">
                      {t('graph.chainTestOptions')}
                    </div>

                    <Segmented
                      block
                      size="small"
                      value={testMode}
                      onChange={(v) => setTestMode(v as typeof testMode)}
                      options={[
                        { value: 'full', label: t('graph.modeFull') },
                        { value: 'stop-at', label: t('graph.modeStopAt') },
                        { value: 'custom', label: t('graph.modeCustom') },
                      ]}
                    />

                    {testMode === 'stop-at' && (
                      <div>
                        <div className="mb-1 opacity-70">{t('graph.stopAtLabel')}</div>
                        <Select
                          size="small"
                          className="w-full"
                          value={testStopNodeId || wiredEnabledNodes[wiredEnabledNodes.length - 1]?.id || ''}
                          onChange={setTestStopNodeId}
                          options={wiredEnabledNodes.map((n, idx) => ({
                            value: n.id,
                            label: t('graph.hopLabel', { index: idx + 1, name: nodeDisplayLabel(n) }),
                          }))}
                        />
                      </div>
                    )}

                    {testMode === 'custom' && (
                      <div className="space-y-1.5 max-h-[160px] overflow-y-auto pr-1">
                        <div className="opacity-70">{t('graph.customNodesLabel')}</div>
                        {wiredEnabledNodes.map((n, idx) => {
                          const checked = testSelectedNodeIds.includes(n.id);
                          return (
                            <label
                              key={n.id}
                              className="flex items-center gap-2 py-1 px-1.5 rounded hover:bg-black/5 dark:hover:bg-white/5 cursor-pointer"
                            >
                              <Checkbox
                                checked={checked}
                                onChange={() =>
                                  setTestSelectedNodeIds((prev) =>
                                    prev.includes(n.id) ? prev.filter((id) => id !== n.id) : [...prev, n.id]
                                  )
                                }
                              />
                              <span className="truncate">
                                <span className="opacity-55 mr-1">#{idx + 1}</span>
                                {nodeDisplayLabel(n)}
                              </span>
                            </label>
                          );
                        })}
                      </div>
                    )}

                    {/* Nested LB branch selectors for Chain graphs */}
                    {wiredEnabledNodes
                      .filter((n) => {
                        if (n.kind !== 'graph') return false;
                        const sg = allGraphs.find((g) => g.id === n.targetId);
                        return sg?.kind === 'load-balance';
                      })
                      .map((n) => {
                        const sg = allGraphs.find((g) => g.id === n.targetId)!;
                        const lbChoices = sg.nodes.filter((sn) => !sn.disabled);
                        return (
                          <div key={n.id} className="pt-2 border-t space-y-1" style={{ borderColor: token.colorBorderSecondary }}>
                            <div className="opacity-70 truncate">
                              {t('graph.subBranchLabel', { name: sg.name })}
                            </div>
                            <Select
                              size="small"
                              className="w-full"
                              value={testBranchOverrides[sg.id] || ''}
                              onChange={(v) =>
                                setTestBranchOverrides((prev) => ({ ...prev, [sg.id]: v }))
                              }
                              options={[
                                { value: '', label: t('graph.autoBySubStrategy') },
                                ...lbChoices.map((sn) => ({
                                  value: sn.id,
                                  label: nodeDisplayLabel(sn),
                                })),
                              ]}
                            />
                          </div>
                        );
                      })}

                    <div
                      className="rounded-[6px] border px-2 py-1.5 text-[10px] space-y-0.5 opacity-80"
                      style={{
                        backgroundColor: token.colorFillAlter,
                        borderColor: token.colorBorderSecondary,
                      }}
                    >
                      <div>
                        {t('graph.testSummaryMethod', {
                          method: (effectiveProbe.method || 'http').toUpperCase(),
                          timeout: effectiveProbe.timeoutSec ? `${effectiveProbe.timeoutSec}s` : t('graph.followGlobalShort'),
                        })}
                      </div>
                      <div className="font-mono truncate" title={effectiveProbe.url || defaultTestUrl}>
                        {t('graph.testSummaryUrl', {
                          url: effectiveProbe.url || t('graph.globalUrl', { url: defaultTestUrl }),
                        })}
                      </div>
                    </div>

                    <div className="flex justify-end gap-1.5">
                      <Button size="small" onClick={() => setTestPickerOpen(false)}>
                        {t('common.cancel')}
                      </Button>
                      <Button
                        type="primary"
                        size="small"
                        icon={<Play className="w-3 h-3" />}
                        disabled={!wiringStatus.ready || (testMode === 'custom' && testSelectedNodeIds.length === 0)}
                        onClick={() => void runGraphTest()}
                      >
                        {t('graph.startTest')}
                      </Button>
                    </div>
                  </div>
                }
              >
                <Button
                  size="small"
                  disabled={!wiringStatus.ready}
                  style={{ borderTopLeftRadius: 0, borderBottomLeftRadius: 0, marginLeft: -1, paddingInline: 6 }}
                  icon={<ChevronDown className="w-3.5 h-3.5" />}
                />
              </Popover>
            </div>
          )}
          {isReadOnly ? (
            onForkGraph && (
              <Button
                type="primary"
                size="small"
                icon={<Copy className="w-3.5 h-3.5" />}
                onClick={() => void onForkGraph(draft)}
              >
                {t('proxies.duplicateAsCustom')}
              </Button>
            )
          ) : (
            <Button
              type="primary"
              size="small"
              icon={<Save className="w-3.5 h-3.5" />}
              loading={saving}
              onClick={handleSave}
            >
              {t('common.save')}
            </Button>
          )}
          <Button
            type="text"
            size="small"
            title={rightOpen ? t('graph.collapseProps') : t('graph.expandProps')}
            icon={rightOpen ? <PanelRightClose className="w-4 h-4" /> : <PanelRightOpen className="w-4 h-4" />}
            onClick={() => setRightOpen((v) => !v)}
          />
        </div>
        </div>
      </div>

      {/* Live Trace & Testing Progress Banner */}
      {testing ? (
        <div
          className="shrink-0 px-3 py-1.5 border-b text-xs flex items-center justify-between gap-3"
          style={{
            backgroundColor: token.colorInfoBg,
            borderColor: token.colorInfoBorder,
            color: token.colorInfoText,
          }}
        >
          <div className="flex items-center gap-2 min-w-0 flex-1">
            <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
            <span className="truncate font-medium">
              {(() => {
                if (testProgress?.activeEdge) {
                  const colonIdx = testProgress.activeEdge.indexOf(':');
                  const pair = colonIdx >= 0 ? testProgress.activeEdge.slice(colonIdx + 1) : testProgress.activeEdge;
                  const [srcId, dstId] = pair.split('->');
                  const labelOf = (id: string) => {
                    if (id === GRAPH_ENTRY_NODE_ID) return t('graph.entry');
                    if (id === GRAPH_EXIT_NODE_ID) return t('graph.exit');
                    const found = draft.nodes.find((n) => n.id === id);
                    return found ? nodeDisplayLabel(found) : id;
                  };
                  if (srcId && dstId) {
                    return t('graph.progressConnecting', {
                      step: testProgress.stepIndex,
                      total: testProgress.totalSteps,
                      src: labelOf(srcId),
                      dst: labelOf(dstId),
                    });
                  }
                }
                if (testProgress?.activeNodeId) {
                  const found = draft.nodes.find((n) => n.id === testProgress.activeNodeId);
                  return t('graph.progressHop', {
                    step: testProgress.stepIndex,
                    total: testProgress.totalSteps,
                    name: found ? nodeDisplayLabel(found) : testProgress.activeNodeId,
                  });
                }
                return t('graph.progressGeneric');
              })()}
            </span>
          </div>
          {testProgress && testProgress.totalSteps > 0 && (
            <div className="w-28 h-1.5 rounded-full overflow-hidden shrink-0 bg-black/10 dark:bg-white/15">
              <div
                className="h-full rounded-full transition-all duration-300"
                style={{
                  width: `${Math.round((testProgress.stepIndex / testProgress.totalSteps) * 100)}%`,
                  backgroundColor: token.colorPrimary,
                }}
              />
            </div>
          )}
          <button
            type="button"
            className="text-[11px] opacity-80 hover:opacity-100 cursor-pointer bg-transparent border-0 p-0 shrink-0 font-medium"
            style={{ color: 'inherit' }}
            onClick={handleCancelTest}
          >
            {t('graph.stop')}
          </button>
        </div>
      ) : lastTest ? (
        <div
          className="shrink-0 px-3 py-1.5 border-b text-xs flex items-center justify-between gap-3"
          style={{
            backgroundColor: lastTest.latency > 0 ? token.colorSuccessBg : token.colorErrorBg,
            borderColor: lastTest.latency > 0 ? token.colorSuccessBorder : token.colorErrorBorder,
            color: lastTest.latency > 0 ? token.colorSuccessText : token.colorErrorText,
          }}
        >
          <div className="min-w-0 truncate flex items-center gap-1.5">
            {lastTest.latency > 0 ? (
              <>
                <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                <span className="font-semibold">{t('graph.bannerPassed', { latency: lastTest.latency })}</span>
                {lastTest.tracePath && (
                  <span className="ml-1 font-mono opacity-90 truncate">{lastTest.tracePath}</span>
                )}
              </>
            ) : (
              <>
                <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                <span className="truncate">{t('graph.bannerFailed', { error: lastTest.error || t('common.timeout') })}</span>
              </>
            )}
          </div>
          <div className="flex items-center gap-2.5 shrink-0">
            {lastTest.latency <= 0 && lastTest.failedNodeId && (
              <button
                type="button"
                className="inline-flex items-center gap-1 text-[11px] font-medium cursor-pointer hover:underline bg-transparent border-0 p-0"
                style={{ color: 'inherit' }}
                onClick={() => handleFocusNode(lastTest.failedNodeId!)}
              >
                <Crosshair className="w-3 h-3" />
                {t('graph.locateFailed')}
              </button>
            )}
            <button
              type="button"
              className="text-[11px] opacity-75 hover:opacity-100 cursor-pointer bg-transparent border-0 p-0"
              style={{ color: 'inherit' }}
              onClick={() => {
                setLastTest(null);
                setNodeTestMap({});
                setEdgeTestMap({});
                setTestProgress(null);
              }}
            >
              {t('common.close')}
            </button>
          </div>
        </div>
      ) : null}

      {/* Main 3-Pane Studio */}
      <div className="flex-1 min-h-0 flex overflow-hidden">
        {/* Left Asset Pool */}
        {leftOpen && !isReadOnly && (
          <aside
            className="w-[276px] shrink-0 border-r flex flex-col min-h-0"
            style={{ backgroundColor: token.colorBgContainer, borderColor: token.colorBorderSecondary }}
          >
            {/* Header: Tab Switcher + Search + Contextual Controls */}
            <div className="p-2.5 border-b space-y-2 shrink-0" style={{ borderColor: token.colorBorderSecondary }}>
              <Segmented
                block
                size="middle"
                value={assetTab}
                onChange={(v) => setAssetTab(v as 'graphs' | 'proxies')}
                options={[
                  {
                    value: 'graphs',
                    label: (
                      <span className="inline-flex items-center gap-1 text-[12px]">
                        <span>{t('graph.tabGraphs')}</span>
                        <span className="text-[10px] opacity-60 font-mono">
                          {Math.max(0, allGraphs.length - 1)}
                        </span>
                      </span>
                    ),
                  },
                  {
                    value: 'proxies',
                    label: (
                      <span className="inline-flex items-center gap-1 text-[12px]">
                        <span>{t('graph.tabNodes')}</span>
                        <span className="text-[10px] opacity-60 font-mono">{proxies.length}</span>
                      </span>
                    ),
                  },
                ]}
              />

              <Input
                size="small"
                prefix={<Search className="w-3.5 h-3.5 opacity-45" />}
                value={assetSearch}
                onChange={(e) => setAssetSearch(e.target.value)}
                placeholder={assetTab === 'graphs' ? t('graph.searchGraphs') : t('graph.searchNodes')}
                allowClear
              />

              {assetTab === 'graphs' ? (
                <div className="grid grid-cols-2 gap-1.5">
                  <Button
                    size="small"
                    className="w-full"
                    title={t('graph.newLbTip')}
                    icon={<Scale className="w-3 h-3 text-[#0891b2]" />}
                    onClick={() => openSubCreate('load-balance')}
                  >
                    {t('graph.newLb')}
                  </Button>
                  <Button
                    size="small"
                    className="w-full"
                    title={t('graph.newChainTip')}
                    icon={<GitBranch className="w-3 h-3 text-[#722ed1]" />}
                    onClick={() => openSubCreate('chain')}
                  >
                    {t('graph.newChain')}
                  </Button>
                </div>
              ) : (
                <div className="space-y-1.5">
                  <Select
                    size="small"
                    className="w-full"
                    value={proxySourceFilter}
                    onChange={setProxySourceFilter}
                    options={[
                      { value: 'ALL', label: t('graph.allSources', { n: proxies.length }) },
                      ...sourceOptions.map((s) => ({
                        value: s.name,
                        label: `${s.name === '手动添加' ? t('proxies.sourceManual') : s.name} (${s.count})`,
                      })),
                    ]}
                  />
                  <div className="flex items-center justify-between text-[11px] px-0.5">
                    <span className="opacity-55">
                      {assetSearch.trim() || proxySourceFilter !== 'ALL'
                        ? t('graph.matchedNodes', { n: filteredProxies.length })
                        : t('graph.totalNodes', { n: filteredProxies.length })}
                    </span>
                    {addableVisibleProxies.length > 0 ? (
                      <button
                        type="button"
                        onClick={toggleSelectAllVisibleProxies}
                        className="text-[11px] cursor-pointer bg-transparent border-0 p-0 hover:opacity-100 opacity-80 transition-opacity"
                        style={{ color: token.colorPrimary }}
                      >
                        {allVisibleProxiesChecked ? t('graph.unselectAll') : t('graph.selectVisible')}
                      </button>
                    ) : filteredProxies.length > 0 ? (
                      <span className="text-[11px] opacity-45">{t('graph.allAdded')}</span>
                    ) : null}
                  </div>
                </div>
              )}
            </div>

            {/* Scrollable Asset List */}
            <div className="flex-1 min-h-0 overflow-y-auto p-2 space-y-1.5">
              {assetTab === 'graphs' ? (
                filteredGraphs.length === 0 ? (
                  <div className="text-[11px] opacity-55 text-center py-8 px-3 space-y-1.5">
                    <div>{assetSearch.trim() ? t('graph.noMatchedSubGraphs') : t('graph.noGraphsAvailable')}</div>
                    {!assetSearch.trim() && (
                      <div className="text-[10px] opacity-75">{t('graph.createHint')}</div>
                    )}
                  </div>
                ) : (
                  filteredGraphs.map((g) => {
                    const cyclic = wouldCreateCycle(allGraphs, draft.id, g.id);
                    const isChain = g.kind === 'chain';
                    const st = runtimeStates[g.id];
                    const inCanvas = canvasTargetSet.has(`graph:${g.id}`);
                    const disabled = cyclic || inCanvas;
                    return (
                      <div
                        key={g.id}
                        draggable={!disabled}
                        onDragStart={(e) => {
                          if (disabled) {
                            e.preventDefault();
                            return;
                          }
                          e.dataTransfer.setData(
                            'application/proxydeck-node',
                            JSON.stringify({ kind: 'graph', targetId: g.id })
                          );
                          e.dataTransfer.effectAllowed = 'copy';
                        }}
                        className={`group rounded-[8px] border p-2 text-xs transition-all ${
                          cyclic
                            ? 'opacity-45 cursor-not-allowed'
                            : inCanvas
                            ? 'cursor-default'
                            : 'cursor-grab hover:shadow-xs'
                        }`}
                        style={{
                          borderColor: inCanvas ? token.colorInfoBorder : token.colorBorderSecondary,
                          backgroundColor: token.colorFillAlter,
                        }}
                        title={
                          cyclic
                            ? t('graph.refCycleWarn')
                            : inCanvas
                            ? t('graph.alreadyInCanvas')
                            : t('graph.dragOrClickAdd')
                        }
                      >
                        <div className="flex items-center gap-2">
                          <div
                            className="w-6 h-6 rounded-[6px] flex items-center justify-center shrink-0"
                            style={{
                              backgroundColor: isChain
                                ? 'rgba(114, 46, 209, 0.10)'
                                : 'rgba(8, 145, 178, 0.10)',
                            }}
                          >
                            {isChain ? (
                              <GitBranch className="w-3.5 h-3.5 text-[#722ed1]" />
                            ) : (
                              <Scale className="w-3.5 h-3.5 text-[#0891b2]" />
                            )}
                          </div>
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center gap-1 min-w-0">
                              <span className="font-medium text-[12px] truncate">{g.name}</span>
                              {inCanvas && (
                                <span
                                  className="shrink-0 text-[9px] px-1 py-0 rounded font-medium leading-[14px]"
                                  style={{
                                    backgroundColor: token.colorInfoBg,
                                    color: token.colorPrimary,
                                  }}
                                >
                                  {t('graph.added')}
                                </span>
                              )}
                            </div>
                            <div className="flex items-center gap-1.5 mt-0.5 text-[10px] opacity-65 flex-wrap">
                              <span
                                className="w-1.5 h-1.5 rounded-full shrink-0"
                                style={{
                                  backgroundColor: st?.ready ? '#22c55e' : token.colorTextTertiary,
                                }}
                              />
                              <span>{t('proxies.nodeCount', { n: g.nodes.length })}</span>
                              {g.subscriptionId && (
                                <span
                                  className="px-1 rounded text-[9px] leading-[13px]"
                                  style={{
                                    backgroundColor: token.colorFillSecondary,
                                    color: token.colorTextSecondary,
                                  }}
                                >
                                  {t('graph.subBadge')}
                                </span>
                              )}
                              {st?.latency && st.latency > 0 ? (
                                <span className={`font-mono ${latencyColorClass(st.latency)}`}>
                                  {st.latency}ms
                                </span>
                              ) : null}
                              {cyclic && <span className="text-[#cf1322] ml-auto font-medium">{t('graph.wouldCycle')}</span>}
                            </div>
                          </div>
                          <Button
                            type="text"
                            size="small"
                            disabled={disabled}
                            className="shrink-0 opacity-60 group-hover:opacity-100"
                            icon={inCanvas ? <Check className="w-3.5 h-3.5" /> : <Plus className="w-3.5 h-3.5" />}
                            onClick={() => addCanvasNodes([{ kind: 'graph', targetId: g.id }])}
                          />
                        </div>
                      </div>
                    );
                  })
                )
              ) : filteredProxies.length === 0 ? (
                <div className="text-[11px] opacity-55 text-center py-8 px-3 space-y-2">
                  <div>{t('graph.noMatchedNodes')}</div>
                  {(assetSearch.trim() || proxySourceFilter !== 'ALL') && (
                    <button
                      type="button"
                      onClick={() => {
                        setAssetSearch('');
                        setProxySourceFilter('ALL');
                      }}
                      className="text-[11px] cursor-pointer bg-transparent border-0 p-0"
                      style={{ color: token.colorPrimary }}
                    >
                      {t('graph.resetFilters')}
                    </button>
                  )}
                </div>
              ) : (
                filteredProxies.map((p) => {
                  const inCanvas = canvasTargetSet.has(`proxy:${p.id}`);
                  const stagedChecked = checkedProxySet.has(p.id);
                  const checked = inCanvas || stagedChecked;
                  return (
                    <div
                      key={p.id}
                      draggable={!inCanvas}
                      onDragStart={(e) => {
                        if (inCanvas) {
                          e.preventDefault();
                          return;
                        }
                        e.dataTransfer.setData(
                          'application/proxydeck-node',
                          JSON.stringify({ kind: 'proxy', targetId: p.id })
                        );
                      }}
                      className={`group flex items-center gap-2 px-2 py-1.5 rounded-[7px] border text-xs transition-all ${
                        inCanvas ? 'cursor-default' : 'cursor-grab hover:shadow-xs'
                      }`}
                      style={{
                        borderColor: stagedChecked
                          ? token.colorPrimary
                          : inCanvas
                          ? token.colorInfoBorder
                          : token.colorBorderSecondary,
                        backgroundColor: stagedChecked ? token.colorInfoBg : token.colorFillAlter,
                      }}
                      title={inCanvas ? t('graph.alreadyInCanvas') : t('graph.dragOrClickAdd')}
                    >
                      <Checkbox
                        checked={checked}
                        disabled={inCanvas}
                        onChange={() => {
                          if (inCanvas) return;
                          setCheckedProxyIds((prev) =>
                            prev.includes(p.id) ? prev.filter((x) => x !== p.id) : [...prev, p.id]
                          );
                        }}
                      />
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1 min-w-0">
                          <span className="truncate font-medium text-[11.5px] leading-snug">
                            {p.name}
                          </span>
                          {inCanvas && (
                            <span
                              className="shrink-0 text-[9px] px-1 rounded font-medium leading-[14px]"
                              style={{
                                backgroundColor: token.colorInfoBg,
                                color: token.colorPrimary,
                              }}
                            >
                              {t('graph.added')}
                            </span>
                          )}
                        </div>
                        <div className="flex items-center justify-between gap-1.5 mt-0.5 text-[10px]">
                          <div className="flex items-center gap-1 min-w-0 opacity-60">
                            <span className="shrink-0 uppercase tracking-tight">{p.protocol}</span>
                            {proxySourceFilter === 'ALL' && p.source && (
                              <>
                                <span className="opacity-50">·</span>
                                <span className="truncate">{p.source === '手动添加' ? t('proxies.sourceManual') : p.source}</span>
                              </>
                            )}
                          </div>
                          {p.latency > 0 ? (
                            <span className={`font-mono shrink-0 ${latencyColorClass(p.latency)}`}>
                              {p.latency}ms
                            </span>
                          ) : p.latency < 0 ? (
                            <span className="text-[#cf1322] opacity-75 shrink-0">{t('common.timeout')}</span>
                          ) : null}
                        </div>
                      </div>
                      <Button
                        type="text"
                        size="small"
                        disabled={inCanvas}
                        className="shrink-0 opacity-50 group-hover:opacity-100"
                        icon={inCanvas ? <Check className="w-3.5 h-3.5" /> : <Plus className="w-3.5 h-3.5" />}
                        onClick={() => addCanvasNodes([{ kind: 'proxy', targetId: p.id }])}
                      />
                    </div>
                  );
                })
              )}
            </div>

            {/* Footer: Sticky Batch Action Bar or Subtle Hint */}
            {assetTab === 'proxies' && effectiveCheckedProxyIds.length > 0 ? (
              <div
                className="shrink-0 border-t px-2.5 py-2 flex items-center justify-between gap-2"
                style={{
                  backgroundColor: token.colorBgContainer,
                  borderColor: token.colorBorderSecondary,
                }}
              >
                <div className="flex items-center gap-2 text-[11px] min-w-0">
                  <span className="font-medium">{t('graph.selectedCount', { n: effectiveCheckedProxyIds.length })}</span>
                  <button
                    type="button"
                    onClick={() => setCheckedProxyIds([])}
                    className="text-[11px] opacity-60 hover:opacity-100 cursor-pointer bg-transparent border-0 p-0"
                    style={{ color: token.colorTextSecondary }}
                  >
                    {t('common.clear')}
                  </button>
                </div>
                <Button
                  size="small"
                  type="primary"
                  icon={<Plus className="w-3.5 h-3.5" />}
                  onClick={() => {
                    addCanvasNodes(
                      effectiveCheckedProxyIds.map((id) => ({ kind: 'proxy' as const, targetId: id }))
                    );
                    setCheckedProxyIds([]);
                  }}
                >
                  {t('graph.addToCanvas')}
                </Button>
              </div>
            ) : (
              <div
                className="shrink-0 border-t px-2.5 py-1.5 text-[10px] opacity-50 text-center"
                style={{ borderColor: token.colorBorderSecondary }}
              >
                {t('graph.dragOrClickHint')}
              </div>
            )}
          </aside>
        )}

        {/* Center React Flow Canvas */}
        <div
          ref={canvasWrapRef}
          className="flex-1 min-w-0 min-h-0 h-full relative proxydeck-flow"
          style={{ backgroundColor: token.colorBgLayout }}
          onDragOver={handleDragOver}
          onDrop={handleDrop}
        >
          <ReactFlow
            nodes={rfNodes}
            edges={rfEdges}
            nodeTypes={NODE_TYPES}
            nodesDraggable={!isReadOnly && !anyExpanded}
            nodesConnectable={!isReadOnly}
            onNodesChange={onRfNodesChange}
            onEdgesChange={onRfEdgesChange}
            onNodeDragStop={handleNodeDragStop}
            onConnect={handleConnect}
            onEdgesDelete={handleEdgesDelete}
            onNodesDelete={handleNodesDelete}
            onSelectionChange={handleSelectionChange}
            selectionOnDrag={selectMode}
            selectionMode={SelectionMode.Partial}
            selectionKeyCode="Shift"
            multiSelectionKeyCode={['Meta', 'Control', 'Shift']}
            panOnDrag={selectMode ? [1, 2] : true}
            onNodeDoubleClick={(_evt, node) => {
              if (node.id.startsWith('sub__')) return;
              const cn = draft.nodes.find((n) => n.id === node.id);
              if (cn?.kind === 'graph' && allGraphs.some((g) => g.id === cn.targetId)) {
                void handleDrillIn(cn.targetId);
              }
            }}
            deleteKeyCode={isReadOnly ? null : ['Backspace', 'Delete']}
            fitView
            fitViewOptions={{ padding: 0.22 }}
            proOptions={{ hideAttribution: true }}
          >
            <Background
              variant={BackgroundVariant.Dots}
              gap={18}
              size={1.2}
              color={isDark ? 'rgba(255,255,255,0.12)' : 'rgba(15,23,42,0.12)'}
            />
            <Controls position="bottom-left" />
            <MiniMap
              position="bottom-right"
              pannable
              zoomable
              style={{ width: 140, height: 92 }}
              nodeColor={(n) => {
                if (n.id === GRAPH_ENTRY_NODE_ID) return '#16a34a';
                if (n.id === GRAPH_EXIT_NODE_ID) return '#1677ff';
                const tState = nodeTestMap[`${draft.id}:${n.id}`]?.status;
                if (tState === 'testing') return '#1677ff';
                if (isLB && currentState?.activeNodeId === n.id) return '#16a34a';
                if (tState === 'failed') return isLB ? '#cbd5e1' : '#ef4444';
                if (tState === 'passed') return isLB ? '#64748b' : '#22c55e';
                const nodeData = n.data as { latency?: number; subState?: { latency?: number } } | undefined;
                if ((nodeData?.latency !== undefined && nodeData.latency < 0) || (nodeData?.subState?.latency !== undefined && nodeData.subState.latency < 0)) {
                  return '#cbd5e1';
                }
                if (n.type === 'expandedSubGraph') return 'rgba(114, 46, 209, 0.25)';
                if (n.type === 'subGraphNode') return '#722ed1';
                return '#64748b';
              }}
            />
          </ReactFlow>

          {selectedNodes.length > 1 && (
            <div
              className="absolute bottom-4 left-1/2 -translate-x-1/2 z-20 flex items-center gap-2 px-3 py-1.5 rounded-full border shadow-lg text-xs"
              style={{
                backgroundColor: token.colorBgContainer,
                borderColor: token.colorBorderSecondary,
              }}
            >
              <span className="font-medium whitespace-nowrap">
                {t('graph.selectedNodesCount', { n: selectedNodes.length })}
              </span>
              {!isReadOnly && (
                <Button
                  danger
                  size="small"
                  icon={<Trash2 className="w-3.5 h-3.5" />}
                  onClick={deleteSelectedNodes}
                >
                  {t('graph.batchDelete')}
                </Button>
              )}
              <Button size="small" type="text" onClick={clearSelection}>
                {t('common.cancel')}
              </Button>
            </div>
          )}

          {draft.nodes.length === 0 && (
            <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
              <div
                className="px-4 py-3 rounded-[10px] border text-center max-w-xs shadow-sm"
                style={{
                  backgroundColor: token.colorBgContainer,
                  borderColor: token.colorBorderSecondary,
                }}
              >
                <div className="text-xs font-medium">
                  {isLB ? t('graph.lbEmptyTitle') : t('graph.chainEmptyTitle')}
                </div>
                <div className="text-[11px] opacity-60 mt-1">
                  {isLB ? t('graph.lbEmptyDesc') : t('graph.chainEmptyDesc')}
                </div>
              </div>
            </div>
          )}
        </div>

        {/* Right Inspector Panel */}
        {rightOpen && (
          <aside
            className="w-[272px] shrink-0 border-l p-3 overflow-y-auto space-y-4 text-xs"
            style={{ backgroundColor: token.colorBgContainer, borderColor: token.colorBorderSecondary }}
          >
            {selectedNodes.length > 1 ? (
              <>
                <div className="flex items-center justify-between gap-2">
                  <span className="font-semibold text-[13px] flex items-center gap-1.5">
                    <BoxSelect className="w-4 h-4" style={{ color: token.colorPrimary }} />
                    {t('graph.batchOps')}
                  </span>
                  <button
                    type="button"
                    className="text-[11px] opacity-65 hover:opacity-100 cursor-pointer bg-transparent border-0 p-0"
                    style={{ color: token.colorText }}
                    onClick={clearSelection}
                  >
                    {t('graph.deselect')}
                  </button>
                </div>

                <div
                  className="p-2.5 rounded-[8px] border space-y-1 text-[11px]"
                  style={{
                    backgroundColor: token.colorFillQuaternary,
                    borderColor: token.colorBorderSecondary,
                  }}
                >
                  <div className="font-medium text-xs">
                    {t('graph.selectedNodesCount', { n: selectedNodes.length })}
                  </div>
                  <div className="opacity-65">
                    {t('graph.batchStatsKind', {
                      nodes: selectedNodes.filter((n) => n.kind !== 'graph').length,
                      graphs: selectedNodes.filter((n) => n.kind === 'graph').length,
                    })}
                  </div>
                  <div className="opacity-65">
                    {t('graph.batchStatsState', {
                      enabled: selectedNodes.filter((n) => !n.disabled).length,
                      disabled: selectedNodes.filter((n) => n.disabled).length,
                    })}
                  </div>
                </div>

                {!isReadOnly && (
                  <div className="space-y-2">
                    <div className="grid grid-cols-2 gap-2">
                      <Button
                        size="small"
                        onClick={() => setSelectedNodesDisabled(false)}
                      >
                        {t('graph.enableAll')}
                      </Button>
                      <Button
                        size="small"
                        onClick={() => setSelectedNodesDisabled(true)}
                      >
                        {t('graph.disableAll')}
                      </Button>
                    </div>
                    <Button
                      danger
                      size="small"
                      className="w-full"
                      icon={<Trash2 className="w-3.5 h-3.5" />}
                      onClick={deleteSelectedNodes}
                    >
                      {t('graph.batchRemove', { n: selectedNodes.length })}
                    </Button>
                  </div>
                )}

                <div
                  className="p-2.5 rounded-[8px] border text-[11px] opacity-70 space-y-1"
                  style={{
                    backgroundColor: token.colorFillQuaternary,
                    borderColor: token.colorBorderSecondary,
                  }}
                >
                  <div>{t('graph.tipDeleteKey')}</div>
                  <div>{t('graph.tipMultiClick')}</div>
                </div>
              </>
            ) : !selectedNode ? (
              <>
                <div className="flex items-center gap-2 font-semibold text-[13px]">
                  {isReadOnly ? (
                    <Lock className="w-4 h-4 opacity-70" />
                  ) : (
                    <Layers className="w-4 h-4 opacity-70" />
                  )}
                  {isReadOnly ? t('graph.propsSubReadonly') : t('graph.propsCanvas')}
                </div>
                {isReadOnly && (
                  <div
                    className="p-2.5 rounded-[8px] border text-[11px] space-y-2"
                    style={{
                      backgroundColor: token.colorInfoBg,
                      borderColor: token.colorInfoBorder,
                      color: token.colorInfoText,
                    }}
                  >
                    <div>{t('graph.subSyncNotice', { source: draft.source })}</div>
                    {onForkGraph && (
                      <Button
                        type="primary"
                        size="small"
                        className="w-full"
                        icon={<Copy className="w-3.5 h-3.5" />}
                        onClick={() => void onForkGraph(draft)}
                      >
                        {t('proxies.duplicateAsCustom')}
                      </Button>
                    )}
                  </div>
                )}
                <div className="space-y-3">
                  <div>
                    <div className="mb-1 opacity-70">{t('graph.canvasType')}</div>
                    <Tag color={isLB ? 'cyan' : 'purple'} style={{ margin: 0 }}>
                      {isLB ? t('graph.lbTypeName') : t('graph.chainTypeName')}
                    </Tag>
                  </div>
                  <div>
                    <div className="mb-1 opacity-70">{t('graph.nameLabel')}</div>
                    <Input
                      disabled={isReadOnly}
                      value={draft.name}
                      onChange={(e) => {
                        setDraft((prev) => ({ ...prev, name: e.target.value }));
                        setDirty(true);
                      }}
                    />
                  </div>
                  <div>
                    <div className="mb-1 opacity-70">{t('graph.remarkLabel')}</div>
                    <Input
                      disabled={isReadOnly}
                      value={draft.remark || ''}
                      placeholder={t('common.optional')}
                      onChange={(e) => {
                        setDraft((prev) => ({ ...prev, remark: e.target.value }));
                        setDirty(true);
                      }}
                    />
                  </div>

                  {/* Unified Per-Graph Connectivity Probe Settings (Chain & LB) */}
                  <div className="pt-2 border-t space-y-3" style={{ borderColor: token.colorBorderSecondary }}>
                    <div className="font-medium text-[12px]">{t('graph.probeConfigTitle')}</div>
                    <div>
                      <div className="mb-1 opacity-70">{t('graph.probeMethod')}</div>
                      <Select
                        disabled={isReadOnly}
                        className="w-full"
                        value={effectiveProbe.method || 'http'}
                        onChange={(v) => updateProbeConfig({ method: v })}
                        options={[
                          { value: 'http', label: t('graph.probeHttp') },
                          { value: 'tcp', label: t('graph.probeTcp') },
                        ]}
                      />
                    </div>
                    <div>
                      <div className="mb-1 opacity-70 flex items-center justify-between">
                        <span>{t('graph.probeUrl')}</span>
                        {effectiveProbe.url && !isReadOnly && (
                          <button
                            type="button"
                            className="text-[10px] opacity-70 hover:opacity-100 cursor-pointer bg-transparent border-0 p-0"
                            style={{ color: token.colorPrimary }}
                            onClick={() => updateProbeConfig({ url: '' })}
                          >
                            {t('graph.resetGlobal')}
                          </button>
                        )}
                      </div>
                      <Select
                        disabled={isReadOnly}
                        className="w-full font-mono text-[12px]"
                        value={effectiveProbe.url || ''}
                        onChange={(v) => updateProbeConfig({ url: v ?? '' })}
                        options={urlOptions}
                      />
                    </div>
                    <div className="grid grid-cols-2 gap-2">
                      <div>
                        <div className="mb-1 opacity-70">{t('graph.probeInterval')}</div>
                        <InputNumber
                          disabled={isReadOnly}
                          min={0}
                          max={86400}
                          className="w-full font-mono"
                          value={effectiveProbe.intervalSec ?? 0}
                          onChange={(v) => updateProbeConfig({ intervalSec: Math.max(0, Number(v) || 0) })}
                        />
                      </div>
                      <div>
                        <div className="mb-1 opacity-70">{t('graph.probeTimeout')}</div>
                        <InputNumber
                          disabled={isReadOnly}
                          min={0}
                          max={120}
                          className="w-full font-mono"
                          value={effectiveProbe.timeoutSec ?? 0}
                          onChange={(v) => updateProbeConfig({ timeoutSec: Math.min(120, Math.max(0, Number(v) || 0)) })}
                        />
                      </div>
                    </div>
                    {isLB && (
                      <div>
                        <div className="mb-1 opacity-70">{t('graph.probeConcurrency')}</div>
                        <InputNumber
                          disabled={isReadOnly}
                          min={1}
                          max={32}
                          className="w-full font-mono"
                          value={effectiveProbe.concurrency && effectiveProbe.concurrency > 0 ? effectiveProbe.concurrency : 8}
                          onChange={(v) => updateProbeConfig({ concurrency: Math.min(32, Math.max(1, Math.floor(Number(v) || 8))) })}
                        />
                      </div>
                    )}
                    <div className="text-[10px] opacity-55 leading-tight">
                      {t('graph.probeHint')}
                    </div>
                  </div>

                  {isLB && draft.loadBalance && (
                    <>
                      <div className="pt-2 border-t space-y-3" style={{ borderColor: token.colorBorderSecondary }}>
                        <div>
                          <div className="mb-1 opacity-70">{t('graph.lbStrategy')}</div>
                          <Select
                            disabled={isReadOnly}
                            className="w-full"
                            value={draft.loadBalance.strategy}
                            onChange={(v) => {
                              setDraft((prev) => ({
                                ...prev,
                                loadBalance: {
                                  ...(prev.loadBalance || { strategy: 'lowest-latency' }),
                                  strategy: v,
                                },
                              }));
                              setDirty(true);
                            }}
                            options={[
                              { value: 'lowest-latency', label: t('lb.lowestLatency') },
                              { value: 'round-robin', label: t('lb.roundRobin') },
                              { value: 'least-conn', label: t('lb.leastConn') },
                              { value: 'random', label: t('lb.random') },
                            ]}
                          />
                        </div>

                        {draft.loadBalance.strategy === 'lowest-latency' && (
                          <div>
                            <div className="mb-1 opacity-70">{t('graph.lbTolerance')}</div>
                            <InputNumber
                              disabled={isReadOnly}
                              min={0}
                              max={5000}
                              className="w-full font-mono"
                              value={draft.loadBalance.toleranceMs || 0}
                              onChange={(v) => {
                                setDraft((prev) => ({
                                  ...prev,
                                  loadBalance: {
                                    ...(prev.loadBalance || { strategy: 'lowest-latency' }),
                                    toleranceMs: Math.max(0, Number(v) || 0),
                                  },
                                }));
                                setDirty(true);
                              }}
                            />
                            <div className="text-[10px] opacity-55 mt-0.5">
                              {t('graph.lbToleranceHint')}
                            </div>
                          </div>
                        )}
                      </div>
                    </>
                  )}
                </div>

                <div
                  className="p-2.5 rounded-[8px] border text-[11px] space-y-1 opacity-80"
                  style={{
                    backgroundColor: token.colorFillAlter,
                    borderColor: token.colorBorderSecondary,
                  }}
                >
                  <div>{t('graph.summaryCounts', { nodes: draft.nodes.length, edges: draft.edges.length })}</div>
                  <div>{t('graph.tipDoubleClick')}</div>
                  <div>{t('graph.tipBoxSelect')}</div>
                  <div>{t('graph.tipRemoveKey')}</div>
                </div>
              </>
            ) : (
              <>
                <div className="flex items-center justify-between gap-2">
                  <span className="font-semibold text-[13px] flex items-center gap-1.5">
                    {selectedNode.kind === 'graph' ? (
                      <Link2 className="w-4 h-4 text-[#722ed1]" />
                    ) : (
                      <Globe className="w-4 h-4" style={{ color: token.colorPrimary }} />
                    )}
                    {t('graph.nodeProps')}
                  </span>
                  <button
                    type="button"
                    className="text-[11px] opacity-65 hover:opacity-100 cursor-pointer bg-transparent border-0 p-0"
                    style={{ color: token.colorText }}
                    onClick={clearSelection}
                  >
                    {t('graph.backToCanvas')}
                  </button>
                </div>

                <div className="space-y-3">
                  <div>
                    <div className="mb-1 opacity-70">{t('graph.nodeAlias')}</div>
                    <Input
                      disabled={isReadOnly}
                      value={selectedNode.label || ''}
                      placeholder={t('graph.nodeAliasPlaceholder')}
                      onChange={(e) => updateSelectedNode({ label: e.target.value })}
                    />
                  </div>

                  <div className="flex items-center justify-between">
                    <div>
                      <div className="opacity-85">{t('graph.enableNode')}</div>
                      <div className="text-[10px] opacity-55">
                        {isLB ? t('graph.disableLbHint') : t('graph.disableChainHint')}
                      </div>
                    </div>
                    <Switch
                      disabled={isReadOnly}
                      checked={!selectedNode.disabled}
                      onChange={(checked) => updateSelectedNode({ disabled: !checked })}
                    />
                  </div>

                  {isLB && (
                    <div>
                      <div className="mb-1 opacity-70">{t('graph.branchWeight')}</div>
                      <InputNumber
                        disabled={isReadOnly}
                        min={1}
                        max={100}
                        className="w-full font-mono"
                        value={selectedNode.weight || 1}
                        onChange={(v) =>
                          updateSelectedNode({ weight: Math.min(100, Math.max(1, Number(v) || 1)) })
                        }
                      />
                      <div className="text-[10px] opacity-55 mt-0.5">
                        {t('graph.branchWeightHint')}
                      </div>
                    </div>
                  )}

                  {(() => {
                    const st = nodeTestMap[`${draft.id}:${selectedNode.id}`];
                    const p = selectedNode.kind !== 'graph' ? proxyMap.get(selectedNode.targetId) : undefined;
                    const sgState = selectedNode.kind === 'graph' ? runtimeStates[selectedNode.targetId] : undefined;
                    const errText =
                      st?.status === 'failed'
                        ? (st.error || p?.lastError || sgState?.error || '').trim()
                        : st?.status === 'passed' || st?.status === 'testing'
                        ? ''
                        : p && p.latency < 0
                        ? (p.lastError || '').trim()
                        : sgState && sgState.latency < 0
                        ? (sgState.error || '').trim()
                        : '';
                    if (!errText) return null;
                    return (
                      <div
                        className="p-2.5 rounded-[8px] border space-y-2"
                        style={{
                          backgroundColor: token.colorErrorBg,
                          borderColor: token.colorErrorBorder,
                          color: token.colorErrorText,
                        }}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-semibold inline-flex items-center gap-1">
                            <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                            {t('graph.troubleshoot')} · {latencyErrorLabel(errText, t)}
                          </span>
                          <CopyButton text={errText} label={t('graph.copyError')} />
                        </div>
                        <div className="font-mono text-[11px] break-all leading-relaxed select-text">
                          {errText}
                        </div>
                        <Button
                          size="small"
                          danger
                          className="w-full"
                          icon={<Play className="w-3 h-3" />}
                          disabled={testing || !wiringStatus.ready}
                          onClick={() =>
                            void runGraphTest(
                              isLB
                                ? { branchOverrides: { ...testBranchOverrides, [draft.id]: selectedNode.id } }
                                : { stopAtNodeId: selectedNode.id }
                            )
                          }
                        >
                          {t('graph.retryTest')}
                        </Button>
                      </div>
                    );
                  })()}

                  {!selectedNode.disabled && wiringStatus.wiredIds.includes(selectedNode.id) && (
                    <Button
                      size="small"
                      className="w-full"
                      icon={<Play className="w-3.5 h-3.5" />}
                      disabled={testing || !wiringStatus.ready}
                      onClick={() =>
                        void runGraphTest(
                          isLB
                            ? { branchOverrides: { ...testBranchOverrides, [draft.id]: selectedNode.id } }
                            : { stopAtNodeId: selectedNode.id }
                        )
                      }
                    >
                      {isLB ? t('graph.testThisNode') : t('graph.testToThisNode')}
                    </Button>
                  )}

                  {selectedNode.kind === 'graph' ? (
                    (() => {
                      const sg = allGraphs.find((g) => g.id === selectedNode.targetId);
                      return (
                        <div
                          className="p-2.5 rounded-[8px] border space-y-2"
                          style={{
                            backgroundColor: token.colorFillAlter,
                            borderColor: token.colorBorderSecondary,
                          }}
                        >
                          <div className="font-medium truncate">
                            {t('graph.refGraphLabel', { name: sg?.name || t('graph.refGraphMissing') })}
                          </div>
                          {sg ? (
                            <>
                              <div className="text-[11px] opacity-70">
                                {t('graph.refGraphSummary', {
                                  kind: sg.kind === 'chain' ? t('proxies.chainProxy') : t('proxies.loadBalance'),
                                  count: sg.nodes.length,
                                })}
                              </div>
                              {!isLB && sg.kind === 'load-balance' && (
                                <div className="space-y-1 pt-1">
                                  <div className="text-[10px] opacity-70">{t('graph.overrideBranch')}</div>
                                  <Select
                                    size="small"
                                    className="w-full"
                                    value={testBranchOverrides[sg.id] || ''}
                                    onChange={(v) =>
                                      setTestBranchOverrides((prev) => ({ ...prev, [sg.id]: v }))
                                    }
                                    options={[
                                      { value: '', label: t('graph.autoByStrategy') },
                                      ...sg.nodes
                                        .filter((sn) => !sn.disabled)
                                        .map((sn) => ({
                                          value: sn.id,
                                          label: nodeDisplayLabel(sn),
                                        })),
                                    ]}
                                  />
                                </div>
                              )}
                              {sg.nodes.length > 0 && (
                                <Button
                                  size="small"
                                  className="w-full"
                                  icon={
                                    expandedKeys.has(selectedNode.id) ? (
                                      <Minimize2 className="w-3.5 h-3.5" />
                                    ) : (
                                      <Maximize2 className="w-3.5 h-3.5" />
                                    )
                                  }
                                  onClick={() => handleToggleExpand(selectedNode.id)}
                                >
                                  {expandedKeys.has(selectedNode.id)
                                    ? t('graph.collapseInnerNodes')
                                    : t('graph.expandInnerNodes')}
                                </Button>
                              )}
                              <Button
                                type="primary"
                                size="small"
                                className="w-full"
                                icon={<ChevronRight className="w-3.5 h-3.5" />}
                                onClick={() => void handleDrillIn(sg.id)}
                              >
                                {t('graph.enterSubCanvas')}
                              </Button>
                            </>
                          ) : (
                            <div className="text-[11px]" style={{ color: token.colorErrorText }}>
                              {t('graph.missingSubGraphHint')}
                            </div>
                          )}
                        </div>
                      );
                    })()
                  ) : (
                    (() => {
                      const p = proxyMap.get(selectedNode.targetId);
                      const subInfo = subGroupLookup.get(selectedNode.targetId);
                      return (
                        <div
                          className="p-2.5 rounded-[8px] border space-y-1 text-[11px]"
                          style={{
                            backgroundColor: token.colorFillAlter,
                            borderColor: token.colorBorderSecondary,
                          }}
                        >
                          <div className="font-medium truncate">
                            {selectedNode.targetId === 'DIRECT'
                              ? t('common.direct')
                              : selectedNode.targetId === 'REJECT'
                              ? t('common.reject')
                              : p?.name || subInfo?.label || t('graph.nodeInvalid')}
                          </div>
                          {p && (
                            <>
                              <div className="font-mono opacity-70 truncate">
                                {p.host}:{p.port}
                              </div>
                              <div className="opacity-65">
                                {p.protocol} · {p.source === '手动添加' ? t('proxies.sourceManual') : p.source}
                              </div>
                            </>
                          )}
                        </div>
                      );
                    })()
                  )}

                  {!isReadOnly && (
                    <Button
                      danger
                      size="small"
                      className="w-full"
                      icon={<Trash2 className="w-3.5 h-3.5" />}
                      onClick={deleteSelectedNode}
                    >
                      {t('graph.removeFromCanvas')}
                    </Button>
                  )}
                </div>
              </>
            )}
          </aside>
        )}
      </div>

      {/* Inline Create Sub-Canvas Modal */}
      <Modal
        open={subCreateOpen}
        title={subCreateKind === 'chain' ? t('graph.newChainSubTitle') : t('graph.newLbSubTitle')}
        okText={t('graph.createAndAdd')}
        cancelText={t('common.cancel')}
        confirmLoading={subCreating}
        okButtonProps={{ disabled: !subCreateName.trim() }}
        onCancel={() => setSubCreateOpen(false)}
        onOk={handleCreateSubGraph}
        width={420}
        destroyOnHidden
      >
        <div className="space-y-3 mt-2 text-xs">
          <div>
            <div className="mb-1 opacity-75">{t('graph.subNameLabel')}</div>
            <Input
              autoFocus
              value={subCreateName}
              onChange={(e) => setSubCreateName(e.target.value)}
              placeholder={subCreateKind === 'chain' ? t('graph.subNameChainPlaceholder') : t('graph.subNameLbPlaceholder')}
            />
          </div>
          <div className="text-[11px] opacity-65">
            {t('graph.subCreateHint')}
          </div>
        </div>
      </Modal>
    </div>
  );
};

export const ProxyGraphWorkspace: React.FC<ProxyGraphWorkspaceProps> = (props) => (
  <ReactFlowProvider>
    <ProxyGraphWorkspaceInner {...props} />
  </ReactFlowProvider>
);
