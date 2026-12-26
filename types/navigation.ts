/**
 * Navigation Types
 *
 * Centralized navigation types for consistent state-based navigation
 * across Dashboard, AICenter, AIManager, and redirect components.
 */

export type ViewKey =
  | 'dashboard'
  | 'favorites'
  | 'trades'
  | 'portfolio'
  | 'analysis'
  | 'news'
  | 'ai'
  | 'gold'
  | 'settings'
  | 'profile'
  | 'wallet'
  | 'tecp';

export type ArbitrageAgentSection =
  | 'overview'
  | 'candidates'
  | 'history'
  | 'profitRisk'
  | 'settings'
  | 'integration';

export type TrendAgentSection =
  | 'overview'
  | 'regimeStrength'
  | 'evidence'
  | 'weakeningReversal'
  | 'multiTimeframe'
  | 'history'
  | 'settings'
  | 'integration';

export type AgentWorkspaceSection = ArbitrageAgentSection | TrendAgentSection;

export type NavigationPayload = {
  view: ViewKey;
  settingsTab?: string;
  settingsSubtab?: string;
  provider?: string;
  section?: string;
  agentId?: string;
  agentSection?: AgentWorkspaceSection;
  runId?: string;
  /** AI Center tab id (`manager` | `agents` | `data_hub` | …). */
  aiTab?: string;
};

export type NavigationTarget = ViewKey | NavigationPayload;

export type OnNavigateHandler = (target: NavigationTarget) => void;
