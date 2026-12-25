import type { UserProfile } from '@cueq/contracts';

type CueqRole = UserProfile['role'];

export type MeProfile = UserProfile;

export type SessionPhase = 'loading' | 'ready' | 'error' | 'offline';

export interface SessionState {
  assignmentId: string | null;
  /** Name of the chosen appointment, if there is more than one to choose from. */
  assignmentLabel: string | null;
  phase: SessionPhase;
  profile: MeProfile | null;
  lastSuccessfulAt: number | null;
  refresh: () => void;
}

export interface WorkspaceMessages {
  assignmentLabel: string;
  assignmentRequired: string;
  assignmentLegacy: string;
  assignmentInactive: string;
  assignmentLoading: string;
  assignmentError: string;
  assignmentEmpty: string;
  assignmentMore: string;
  assignmentChooseTitle: string;
  assignmentChooseHint: string;
  assignmentInactiveHint: string;
  assignmentNone: string;
  assignmentReload: string;
  title: string;
  home: string;
  account: string;
  areas: Record<NavAreaKey, string>;
  skipLink: string;
  localeSwitch: string;
  errorTitle: string;
  errorRetry: string;
  openNavigation: string;
  closeNavigation: string;
  navigationMenu: string;
  sessionLoading: string;
  sessionReady: string;
  sessionOffline: string;
  sessionError: string;
  sessionRetry: string;
  signInTitle: string;
  signInHint: string;
  signIn: string;
  commandSearch: string;
  commandPlaceholder: string;
  commandNoResults: string;
  /** Follows the number of hits. */
  commandCount: string;
  commandOpen: string;
  commandClose: string;
  commandTheme: string;
  themeToDark: string;
  themeToLight: string;
  /** Both hold `{count}`. */
  waitingRequests: string;
  unreadMessages: string;
  nav: Record<string, string>;
  roles: Record<CueqRole, string>;
}

export interface AppWorkspaceProps {
  children: React.ReactNode;
  locale: string;
  altLocale: string;
  messages: WorkspaceMessages;
}

export interface NavItem {
  key: string;
  path: string;
  /** Shown to these roles, or to holders of one of the rights; to everyone if neither is set. */
  roles?: readonly CueqRole[];
  capabilities?: MeProfile['capabilities'];
}

type NavAreaKey =
  | 'time'
  | 'absence'
  | 'planning'
  | 'approvals'
  | 'closing'
  | 'records'
  | 'insights';

export interface NavArea {
  key: NavAreaKey;
  items: readonly NavItem[];
}
