'use client';

import type { InboxWaiting } from '@cueq/contracts';
import Link from 'next/link';
import { Suspense, useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { AssignmentSelector } from './AssignmentSelector';
import type { AssignmentContextState } from './use-assignment-context';
import { BrandMark } from '../BrandMark';
import { LocaleSwitchLink } from '../LocaleSwitchLink';
import {
  getStoredPreference,
  THEME_PREFERENCE_SLOT,
  useStoredPreference,
  toggleThemePreference,
  type ThemePreference,
} from '../../platform/browser/preferences';
import { ChromeGlyph } from './ChromeGlyph';
import { CommandPalette } from './CommandPalette';
import {
  getVisibleNavAreas,
  INBOX_ITEM,
  isNavItemActive,
  navItemHref,
  navItemLabel,
  SETTINGS_ITEM,
} from './nav-items';
import type { MeProfile, NavArea, NavItem, SessionPhase, WorkspaceMessages } from './types';
import { useFocusPanel } from './use-focus-panel';
import { sessionLabelFor } from './use-current-session';

interface WorkspaceChromeProps {
  assignment: AssignmentContextState;
  children: ReactNode;
  locale: string;
  altLocale: string;
  pathname: string;
  messages: WorkspaceMessages;
  phase: SessionPhase;
  profile: MeProfile | null;
  refresh: () => void;
  waiting: InboxWaiting;
}

interface NavContext {
  locale: string;
  pathname: string;
  messages: WorkspaceMessages;
  waiting: InboxWaiting;
}

/** The number behind "Requests" and "Inbox"; nothing when nothing waits. */
function WaitingCount({ of, nav }: { of: string; nav: NavContext }) {
  const requests = of === 'approvals';
  const count = requests ? nav.waiting.requests : of === 'inbox' ? nav.waiting.messages : 0;
  if (!count) return null;
  const label = requests ? nav.messages.waitingRequests : nav.messages.unreadMessages;
  return (
    <>
      <span className="cq-count" aria-hidden="true">
        {count > 99 ? '99+' : count}
      </span>
      <span className="cq-sr-only">{`, ${label.replace('{count}', String(count))}`}</span>
    </>
  );
}

function NavItemLink({
  item,
  nav,
  onNavigate,
}: {
  item: NavItem;
  nav: NavContext;
  onNavigate?: () => void;
}) {
  return (
    <Link
      href={navItemHref(nav.locale, item)}
      aria-current={isNavItemActive(nav.pathname, nav.locale, item) ? 'page' : undefined}
      onClick={onNavigate}
    >
      {navItemLabel(item, nav.messages)}
      <WaitingCount of={item.key} nav={nav} />
    </Link>
  );
}

function isAreaActive(area: NavArea, nav: NavContext): boolean {
  return area.items.some((item) => isNavItemActive(nav.pathname, nav.locale, item));
}

function AreaLinks({ areas, nav }: { areas: readonly NavArea[]; nav: NavContext }) {
  return (
    <nav className="cq-areas" aria-label={nav.messages.title}>
      {areas.map((area) => {
        const target = area.items[0];
        return target ? (
          <Link
            key={area.key}
            href={navItemHref(nav.locale, target)}
            data-active={isAreaActive(area, nav) || undefined}
            aria-current={isAreaActive(area, nav) ? 'true' : undefined}
          >
            {nav.messages.areas[area.key]}
            <WaitingCount of={area.key} nav={nav} />
          </Link>
        ) : null;
      })}
    </nav>
  );
}

/** Second level: only shown when an area really has more than one page. */
function AreaPages({ areas, nav }: { areas: readonly NavArea[]; nav: NavContext }) {
  const active = areas.find((area) => isAreaActive(area, nav));
  const bar = useRef<HTMLElement>(null);
  // On a phone the row is wider than the screen; the open page must not hide at its end.
  useEffect(() => {
    const current = bar.current?.querySelector<HTMLElement>('[aria-current]');
    if (bar.current && current)
      bar.current.scrollLeft =
        current.offsetLeft - (bar.current.clientWidth - current.offsetWidth) / 2;
  }, [nav.pathname]);
  if (!active || active.items.length < 2) return null;
  return (
    <nav ref={bar} className="cq-pages" aria-label={nav.messages.areas[active.key]}>
      {active.items.map((item) => (
        <NavItemLink key={item.path} item={item} nav={nav} />
      ))}
    </nav>
  );
}

function resolvedTheme(): 'light' | 'dark' {
  const stored = getStoredPreference(THEME_PREFERENCE_SLOT, 'system') as ThemePreference;
  if (stored !== 'system') return stored;
  return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

export function WorkspaceChrome({
  assignment,
  children,
  locale,
  altLocale,
  pathname,
  messages,
  phase,
  profile,
  refresh,
  waiting,
}: WorkspaceChromeProps) {
  const [panelOpen, setPanelOpen] = useState(false);
  const [commandOpen, setCommandOpen] = useState(false);
  useStoredPreference(THEME_PREFERENCE_SLOT, 'system');
  // Only read once a menu is open, which never happens on the server.
  const theme = panelOpen ? resolvedTheme() : 'light';
  const panelRef = useRef<HTMLDivElement>(null);
  const panelTriggerRef = useRef<HTMLButtonElement>(null);
  const commandTriggerRef = useRef<HTMLButtonElement>(null);
  const nav: NavContext = { locale, pathname, messages, waiting };
  const areas = getVisibleNavAreas(profile);
  const commandItems = [...areas.flatMap((area) => area.items), INBOX_ITEM, SETTINGS_ITEM];
  const sessionLabel = sessionLabelFor(phase, messages);
  const disconnected = phase === 'error' || phase === 'offline';

  const closePanel = useCallback(() => {
    setPanelOpen(false);
    panelTriggerRef.current?.focus();
  }, []);
  const closeCommand = useCallback(() => {
    setCommandOpen(false);
    commandTriggerRef.current?.focus();
  }, []);
  useFocusPanel(panelOpen, panelRef, closePanel);

  useEffect(() => setPanelOpen(false), [pathname]);
  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        if (commandOpen) closeCommand();
        else setCommandOpen(true);
      }
    };
    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [commandOpen, closeCommand]);

  return (
    <>
      <header className="cq-top">
        <BrandMark href={`/${locale}/dashboard`} label={messages.home} />
        <AreaLinks areas={areas} nav={nav} />
        <div className="cq-top-tools">
          <button
            ref={commandTriggerRef}
            type="button"
            className="cq-top-button"
            onClick={() => setCommandOpen(true)}
            aria-haspopup="dialog"
          >
            <ChromeGlyph name="search" />
            <span>{messages.commandOpen}</span>
          </button>
          <NavItemLink item={INBOX_ITEM} nav={nav} />
          <button
            ref={panelTriggerRef}
            type="button"
            className="cq-top-button cq-account-button"
            aria-expanded={panelOpen}
            aria-controls="workspace-panel"
            onClick={() => (panelOpen ? closePanel() : setPanelOpen(true))}
          >
            <span className="cq-account-name">
              {profile ? `${profile.firstName} ${profile.lastName}` : messages.account}
            </span>
            <span className="cq-account-menu">
              <ChromeGlyph name={panelOpen ? 'close' : 'menu'} />
              {messages.navigationMenu}
            </span>
          </button>
        </div>
      </header>
      {disconnected ? (
        <div className="cq-session-alert" role="alert">
          <span>{sessionLabel}</span>
          <button type="button" className="cq-btn-secondary" onClick={refresh}>
            {messages.sessionRetry}
          </button>
        </div>
      ) : null}
      {panelOpen ? (
        <>
          <div className="cq-panel-scrim" aria-hidden="true" onClick={closePanel} />
          <div
            ref={panelRef}
            id="workspace-panel"
            className="cq-side-panel"
            role="dialog"
            aria-modal="true"
            aria-label={messages.navigationMenu}
          >
            <nav className="cq-panel-areas" aria-label={messages.title}>
              {areas.map((area) => (
                <div key={area.key}>
                  <p>{messages.areas[area.key]}</p>
                  {area.items.map((item) => (
                    <NavItemLink key={item.path} item={item} nav={nav} onNavigate={closePanel} />
                  ))}
                </div>
              ))}
            </nav>
            <section className="cq-panel-account" aria-label={messages.account}>
              {profile ? (
                <p>
                  <strong>{`${profile.firstName} ${profile.lastName}`}</strong>
                  {messages.roles[profile.role]}
                </p>
              ) : (
                <p>{sessionLabel}</p>
              )}
              {profile ? <AssignmentSelector context={assignment} messages={messages} /> : null}
              <button type="button" className="cq-btn-secondary" onClick={toggleThemePreference}>
                {theme === 'dark' ? messages.themeToLight : messages.themeToDark}
              </button>
              <Suspense fallback={null}>
                <LocaleSwitchLink
                  locale={locale}
                  targetLocale={altLocale}
                  label={messages.localeSwitch}
                />
              </Suspense>
              <NavItemLink item={SETTINGS_ITEM} nav={nav} onNavigate={closePanel} />
            </section>
          </div>
        </>
      ) : null}
      <AreaPages areas={areas} nav={nav} />
      <main id="main-content" className="cq-main" tabIndex={-1} inert={panelOpen || undefined}>
        {children}
      </main>
      <CommandPalette
        locale={locale}
        messages={messages}
        items={commandItems}
        open={commandOpen}
        onClose={closeCommand}
        onToggleTheme={toggleThemePreference}
      />
    </>
  );
}
