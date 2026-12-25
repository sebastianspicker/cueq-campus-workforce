'use client';

import { useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import {
  CreatePersonnelRelationshipSchema,
  NamedPersonnelRelationshipPageSchema,
  PersonnelRelationshipSchema,
  type PersonnelRelationship,
} from '@cueq/contracts';
import { ConfirmDialog } from '../../../components/ConfirmDialog';
import { FormField } from '../../../components/FormField';
import { StatusBanner } from '../../../components/StatusBanner';
import { NativeForm } from '../../../shared/native-hr/native-form';
import { NativePanel } from '../../../shared/native-hr/native-panels';
import { useMe } from '../../../shared/native-hr/use-me';
import {
  useNativeCollection,
  useNativeMutation,
} from '../../../shared/native-hr/use-native-resource';

import { exclusiveEnd, lastDay } from '../../../shared/time/days';
import { formatDay } from '../../../shared/time/format';

type Named = PersonnelRelationship & { relatedPersonName: string };

export function RelationshipList({
  items,
  onEnd,
}: {
  items: Named[];
  onEnd?: (item: Named) => void;
}) {
  const t = useTranslations('pages.personnel');
  const common = useTranslations('pages.nativeHr');
  const locale = useLocale();
  const now = new Date().toISOString();
  return (
    <ul className="cq-list-stack">
      {items.map((item) => (
        <li key={item.id} className="cq-list-item">
          <strong>{item.relatedPersonName}</strong>
          <p>{common(`values.${item.kind}`)}</p>
          <p>
            {item.effectiveTo
              ? t('fromTo', {
                  from: formatDay(item.effectiveFrom, locale),
                  to: formatDay(lastDay(item.effectiveTo), locale),
                })
              : t('since', { from: formatDay(item.effectiveFrom, locale) })}
          </p>
          {onEnd && (!item.effectiveTo || item.effectiveTo > now) ? (
            <button type="button" className="cq-btn-link" onClick={() => onEnd(item)}>
              {t('endRelationshipOf', { name: item.relatedPersonName })}
            </button>
          ) : null}
        </li>
      ))}
    </ul>
  );
}

function EndDialog({
  item,
  onClose,
  onConfirm,
}: {
  item: Named;
  onClose: () => void;
  onConfirm: (effectiveTo: string) => unknown;
}) {
  const t = useTranslations('pages.personnel');
  const [day, setDay] = useState('');
  return (
    <ConfirmDialog
      title={t('endTitle', { name: item.relatedPersonName })}
      confirmLabel={t('endRelationship')}
      danger
      onClose={onClose}
      onConfirm={() => onConfirm(exclusiveEnd(day))}
    >
      <p>{t('endEffect')}</p>
      <FormField label={t('lastDay')} hint={t('lastDayHint')} required>
        <input
          type="date"
          required
          min={item.effectiveFrom.slice(0, 10)}
          value={day}
          onChange={(event) => setDay(event.target.value)}
        />
      </FormField>
    </ConfirmDialog>
  );
}

const RelationshipInput = {
  parse: (input: unknown) =>
    CreatePersonnelRelationshipSchema.parse({ effectiveTo: null, ...(input as object) }),
};

export function Relationships({ personId }: { personId: string }) {
  const t = useTranslations('pages.personnel');
  const me = useMe();
  const resource = useNativeCollection(
    `/v1/personnel/${personId}/relationships`,
    NamedPersonnelRelationshipPageSchema,
  );
  const mutation = useNativeMutation();
  const [ending, setEnding] = useState<Named | null>(null);
  const manage = me.can('personnel.manage');
  return (
    <NativePanel
      title="relationships"
      phase={resource.phase}
      refreshing={resource.refreshing}
      error={resource.error}
      reload={resource.load}
      more={resource.data?.nextCursor ? resource.more : undefined}
    >
      {resource.data?.items.length ? (
        <RelationshipList items={resource.data.items} onEnd={manage ? setEnding : undefined} />
      ) : (
        <p>{t('noRelationships')}</p>
      )}
      <StatusBanner error={mutation.error} message={mutation.message ? t('ended') : null} />
      {manage && personId !== me.id ? (
        <details>
          <summary>{t('addRelationship')}</summary>
          <NativeForm
            path="/v1/personnel/relationships"
            inputSchema={RelationshipInput}
            responseSchema={PersonnelRelationshipSchema}
            defaults={{ subjectPersonId: personId }}
            fields={[
              { key: 'relatedPersonId' },
              { key: 'kind', options: ['FUNCTIONAL_SUPERVISOR', 'PROJECT_CONTACT', 'MENTOR'] },
              { key: 'effectiveFrom', type: 'date', utcInstant: true },
              {
                key: 'effectiveTo',
                label: 'personnelLastDay',
                type: 'date',
                exclusiveEnd: true,
                nullable: true,
              },
            ]}
            submitLabel="personnelAddRelationship"
            after={resource.load}
          />
        </details>
      ) : null}
      {ending ? (
        <EndDialog
          item={ending}
          onClose={() => setEnding(null)}
          onConfirm={(effectiveTo) =>
            mutation.save(
              `/v1/personnel/relationships/${ending.id}/end`,
              { effectiveTo },
              PersonnelRelationshipSchema,
              resource.load,
            )
          }
        />
      ) : null}
    </NativePanel>
  );
}
