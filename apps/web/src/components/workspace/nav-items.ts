import type { MeProfile, NavArea, NavItem, WorkspaceMessages } from './types';

const PLANNED_ROLES = ['EMPLOYEE', 'TEAM_LEAD', 'SHIFT_PLANNER', 'HR', 'ADMIN'] as const;

/** Areas follow what people come to do; the first visible item is where an area link leads. */
const NAVIGATION_AREAS: readonly NavArea[] = [
  {
    key: 'time',
    items: [
      { key: 'dashboard', path: 'dashboard' },
      { key: 'bookings', path: 'bookings' },
      {
        key: 'projects',
        path: 'projects',
        capabilities: ['projects.read', 'projects.manage', 'projects.allocate'],
      },
    ],
  },
  {
    key: 'absence',
    items: [
      { key: 'leave', path: 'leave' },
      {
        key: 'teamCalendar',
        path: 'team-calendar',
        roles: ['EMPLOYEE', 'TEAM_LEAD', 'SHIFT_PLANNER', 'HR'],
      },
    ],
  },
  {
    key: 'planning',
    items: [
      { key: 'roster', path: 'roster', roles: PLANNED_ROLES },
      { key: 'oncall', path: 'oncall', roles: PLANNED_ROLES },
    ],
  },
  {
    key: 'approvals',
    items: [
      { key: 'approvals', path: 'approvals' },
      {
        key: 'substitutes',
        path: 'substitutes',
        roles: ['TEAM_LEAD', 'SHIFT_PLANNER', 'HR', 'ADMIN'],
      },
    ],
  },
  {
    key: 'closing',
    items: [{ key: 'closing', path: 'closing', roles: ['TEAM_LEAD', 'HR', 'ADMIN', 'PAYROLL'] }],
  },
  {
    key: 'records',
    items: [
      {
        key: 'personnel',
        path: 'personnel',
        capabilities: ['personnel.read'],
      },
      {
        key: 'documents',
        path: 'documents',
        capabilities: ['documents.read', 'documents.manage'],
      },
      { key: 'tasks', path: 'tasks', capabilities: ['tasks.read', 'lifecycle.manage'] },
      { key: 'employment', path: 'employment', capabilities: ['personnel.read'] },
      { key: 'lifecycle', path: 'lifecycle', capabilities: ['lifecycle.manage'] },
      { key: 'hrAdmin', path: 'hr-admin', roles: ['ADMIN'], capabilities: ['hr.reconcile'] },
    ],
  },
  {
    key: 'insights',
    items: [
      {
        key: 'reports',
        path: 'reports',
        roles: ['TEAM_LEAD', 'HR', 'ADMIN', 'DATA_PROTECTION', 'WORKS_COUNCIL'],
      },
      { key: 'audit', path: 'audit', roles: ['HR', 'ADMIN', 'DATA_PROTECTION'] },
      { key: 'policyAdmin', path: 'policy-admin', roles: ['HR', 'ADMIN'] },
      { key: 'timeTypes', path: 'time-types', roles: ['HR', 'ADMIN'] },
      { key: 'integrations', path: 'integrations', roles: ['HR', 'ADMIN'] },
      {
        key: 'timeEngine',
        path: 'time-engine',
        roles: ['HR', 'ADMIN'],
      },
    ],
  },
];

export const INBOX_ITEM: NavItem = { key: 'inbox', path: 'inbox' };
export const SETTINGS_ITEM: NavItem = { key: 'settings', path: 'settings' };

function canView(item: NavItem, profile: MeProfile | null): boolean {
  if (!item.roles && !item.capabilities) return true;
  if (!profile) return false;
  return Boolean(
    item.roles?.includes(profile.role) ||
    item.capabilities?.some((name) => profile.capabilities.includes(name)),
  );
}

export function navItemHref(locale: string, item: NavItem): string {
  return `/${locale}/${item.path}`;
}

export function isNavItemActive(pathname: string, locale: string, item: NavItem): boolean {
  const href = navItemHref(locale, item);
  return pathname === href || pathname.startsWith(`${href}/`);
}

export function getVisibleNavAreas(profile: MeProfile | null): NavArea[] {
  return NAVIGATION_AREAS.flatMap((area) => {
    const items = area.items.filter((item) => canView(item, profile));
    return items.length > 0 ? [{ ...area, items }] : [];
  });
}

export function navItemLabel(item: NavItem, messages: WorkspaceMessages): string {
  return messages.nav[item.key] ?? item.key;
}
