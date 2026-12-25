import type { AuditEntryItem } from '@cueq/contracts';
import { useLocale, useTranslations } from 'next-intl';
import { formatDay, formatTime, formatValue } from '../../../shared/time/format';
import type { AuditFilter } from './use-audit';

type TranslationFn = ReturnType<typeof useTranslations>;

const RECORD_ID = /\bc[a-z0-9]{24}\b/g;

/** Days, times, roles and kinds of request in words; a database id says nothing to a reader. */
function useShown(t: TranslationFn) {
  const locale = useLocale();
  const roles = useTranslations('app.roles');
  const requests = useTranslations('pages.approvals.type');
  const words = (value: unknown): string => {
    if (Array.isArray(value) && value.length > 0) return value.map(words).join(', ');
    if (value && typeof value === 'object') return JSON.stringify(value);
    const text = formatValue(value, locale);
    if (/^[A-Z_]+$/.test(text)) {
      if (roles.has(text)) return roles(text);
      if (requests.has(text)) return requests(text);
    }
    return text;
  };
  return (value: unknown) => words(value).replace(RECORD_ID, t('reference'));
}

/** Values of configuration objects; for everything else only the names of the changed fields. */
function Changes({ t, entry }: { t: TranslationFn; entry: AuditEntryItem }) {
  const shown = useShown(t);
  const fields = useTranslations('pages.nativeHr.fields');
  const label = (name: string) =>
    t.has(`fields.${name}`) ? t(`fields.${name}`) : fields.has(name) ? fields(name) : name;
  if (entry.changedFields.length === 0) return null;
  const { values } = entry;
  if (!values) return <>{entry.changedFields.map(label).join(', ')}</>;
  return (
    <details>
      <summary>{t('changedFields', { count: entry.changedFields.length })}</summary>
      <ul>
        {entry.changedFields.map((name) => (
          <li key={name}>
            {t('changeOf', {
              name: label(name),
              before: shown(values.before?.[name]),
              after: shown(values.after?.[name]),
            })}
          </li>
        ))}
      </ul>
    </details>
  );
}

export function AuditTable({
  t,
  items,
  onFilter,
}: {
  t: TranslationFn;
  items: AuditEntryItem[];
  onFilter: (part: Partial<AuditFilter>) => void;
}) {
  const locale = useLocale();
  if (items.length === 0) return <p>{t('noEntries')}</p>;
  return (
    <div className="cq-table-scroll">
      <table className="cq-data-table">
        <thead>
          <tr>
            <th scope="col">{t('time')}</th>
            <th scope="col">{t('actor')}</th>
            <th scope="col">{t('action')}</th>
            <th scope="col">{t('object')}</th>
            <th scope="col">{t('change')}</th>
            <th scope="col">{t('reason')}</th>
          </tr>
        </thead>
        <tbody>
          {items.map((entry) => {
            const type = t.has(`objects.${entry.entityType}`)
              ? t(`objects.${entry.entityType}`)
              : entry.entityType;
            const actor = entry.actorName ?? t('unknownActor');
            return (
              <tr key={entry.id}>
                <td className="cq-nowrap">
                  {formatDay(entry.timestamp, locale)}
                  <small>{formatTime(entry.timestamp, locale)}</small>
                </td>
                <td>
                  <button
                    type="button"
                    className="cq-btn-link"
                    aria-label={t('onlyActor', { name: actor })}
                    onClick={() => onFilter({ actorId: entry.actorId, actorName: actor })}
                  >
                    {actor}
                  </button>
                  {entry.automatic ? <small>{t('automatic')}</small> : null}
                </td>
                <td>
                  {t.has(`actions.${entry.action}`) ? t(`actions.${entry.action}`) : entry.action}
                </td>
                <td>
                  <button
                    type="button"
                    className="cq-btn-link"
                    aria-label={t('onlyEntry', { object: type })}
                    onClick={() =>
                      onFilter({ entityType: entry.entityType, entityId: entry.entityId })
                    }
                  >
                    {type}
                  </button>
                </td>
                <td>
                  <Changes t={t} entry={entry} />
                </td>
                <td>{entry.reason}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
