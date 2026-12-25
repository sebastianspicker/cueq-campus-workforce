'use client';

import { useState } from 'react';
import { useTranslations } from 'next-intl';
import {
  CreateHrSourceSchema,
  HrSourcePageSchema,
  HrSourceSchema,
  PersonnelFieldKeySchema,
  type HrSource,
} from '@cueq/contracts';
import { NativeForm } from '../../../shared/native-hr/native-form';
import { NativePanel } from '../../../shared/native-hr/native-panels';
import { useNativeCollection } from '../../../shared/native-hr/use-native-resource';
import { HrSourceDetail } from './source-detail';

export function SourceList({
  sources,
  selected,
  onSelect,
}: {
  sources: HrSource[];
  selected: string | null;
  onSelect: (id: string) => void;
}) {
  const common = useTranslations('pages.nativeHr');
  return (
    <ul className="cq-list-stack">
      {sources.map((source) => (
        <li key={source.id} className="cq-list-item">
          <button
            type="button"
            className="cq-btn-link"
            aria-pressed={selected === source.id}
            onClick={() => onSelect(source.id)}
          >
            {source.name}
          </button>
          <dl className="cq-kv-grid">
            {PersonnelFieldKeySchema.options.map((key) => {
              const owner = source.ownershipProfile[key];
              return owner ? (
                <div key={key}>
                  <dt>{common(`fields.${key}`)}</dt>
                  <dd>{common(`values.${owner}`)}</dd>
                </div>
              ) : null;
            })}
          </dl>
        </li>
      ))}
    </ul>
  );
}

const SourceInput = {
  parse: (input: unknown) =>
    CreateHrSourceSchema.parse({ ownershipProfile: {}, ...(input as object) }),
};

export function HrSources() {
  const t = useTranslations('pages.hrAdmin');
  const common = useTranslations('pages.nativeHr');
  const sources = useNativeCollection('/v1/hr/sources', HrSourcePageSchema);
  const [selected, setSelected] = useState<string | null>(null);
  const source = sources.data?.items.find((item) => item.id === selected);
  return (
    <>
      <NativePanel
        title="sources"
        phase={sources.phase}
        refreshing={sources.refreshing}
        error={sources.error}
        reload={sources.load}
        more={sources.data?.nextCursor ? sources.more : undefined}
      >
        {sources.data?.items.length ? (
          <SourceList sources={sources.data.items} selected={selected} onSelect={setSelected} />
        ) : (
          <p>{t('noSources')}</p>
        )}
        <details>
          <summary>{common('createSource')}</summary>
          <NativeForm
            path="/v1/hr/sources"
            inputSchema={SourceInput}
            responseSchema={HrSourceSchema}
            fields={[
              { key: 'code' },
              { key: 'name' },
              ...PersonnelFieldKeySchema.options.map((key) => ({
                key: `ownershipProfile.${key}`,
                options: ['CUEQ', 'SOURCE'],
                optional: true,
              })),
            ]}
            submitLabel="hrAdminCreateSource"
            after={sources.load}
          />
        </details>
      </NativePanel>
      {source ? <HrSourceDetail key={source.id} source={source} /> : null}
    </>
  );
}
