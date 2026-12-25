'use client';

/** Requests: one's own, and those that wait for one's decision. */
import { WorkflowInboxItemSchema, type UserProfile, type WorkflowInboxItem } from '@cueq/contracts';
import { useTranslations } from 'next-intl';
import { useOptionalSessionContext } from '../../../components/AppWorkspace';
import { LoadingSpinner } from '../../../components/LoadingSpinner';
import { PageShell } from '../../../components/PageShell';
import { StatusBanner } from '../../../components/StatusBanner';
import { useNativeResource } from '../../../shared/native-hr/use-native-resource';
import { RequestDetail } from './request-detail';
import { RequestFilters } from './request-filters';
import { RequestList } from './request-list';
import { useRequests } from './use-requests';

export default function RequestsPage() {
  const profile = useOptionalSessionContext()?.profile;
  // The lists depend on the profile, so nothing is loaded before it is known.
  return profile ? <Requests key={profile.id} profile={profile} /> : null;
}

function Requests({ profile }: { profile: UserProfile }) {
  const t = useTranslations('pages.approvals');
  const { scopes, scope, filter, setFilter, selectedId, message, list, open, show, done } =
    useRequests(profile);
  return (
    <PageShell title={t('title')}>
      {scopes.length > 1 ? (
        <div className="cq-tabs" role="group" aria-label={t('lists')}>
          {scopes.map((name) => (
            <button
              key={name}
              type="button"
              aria-pressed={name === scope}
              onClick={() => show(name)}
            >
              {t(`scope.${name}`)}
            </button>
          ))}
        </div>
      ) : null}
      {scope === 'ALL' ? <RequestFilters value={filter} onChange={setFilter} /> : null}
      <StatusBanner message={message} error={list.error} />
      <div className="cq-split" data-open={selectedId ? true : undefined}>
        <section aria-label={t(`scope.${scope}`)}>
          {list.phase === 'loading' ? <LoadingSpinner label={t('loading')} /> : null}
          {list.data ? (
            <RequestList
              scope={scope}
              items={list.data.items}
              selectedId={selectedId}
              onSelect={open}
            />
          ) : null}
          {list.data?.nextCursor ? (
            <button
              type="button"
              className="cq-btn-secondary"
              disabled={list.refreshing}
              onClick={() => void list.more()}
            >
              {t('more')}
            </button>
          ) : null}
        </section>
        {selectedId ? (
          <section aria-label={t('details')}>
            <button type="button" className="cq-btn-link cq-split-back" onClick={() => open(null)}>
              {t('back')}
            </button>
            <OpenRequest
              key={selectedId}
              id={selectedId}
              personId={profile.id}
              onDone={(action) => done(t(`done.${action}`))}
              onOutOfDate={() => list.load()}
            />
          </section>
        ) : null}
      </div>
    </PageShell>
  );
}

function OpenRequest({
  id,
  personId,
  onDone,
  onOutOfDate,
}: {
  id: string;
  personId: string;
  onDone: (action: WorkflowInboxItem['availableActions'][number]) => Promise<unknown>;
  onOutOfDate: () => Promise<unknown>;
}) {
  const t = useTranslations('pages.approvals');
  const { data, phase, error, load } = useNativeResource(
    `/v1/workflows/${encodeURIComponent(id)}`,
    WorkflowInboxItemSchema,
  );
  if (phase === 'loading') return <LoadingSpinner label={t('loading')} />;
  if (!data) return <StatusBanner error={phase === 'restricted' ? t('gone') : error} />;
  return (
    <RequestDetail
      item={data}
      selfId={personId}
      onDone={(action) => Promise.all([load(), onDone(action)])}
      onOutOfDate={() => Promise.all([load(), onOutOfDate()])}
    />
  );
}
