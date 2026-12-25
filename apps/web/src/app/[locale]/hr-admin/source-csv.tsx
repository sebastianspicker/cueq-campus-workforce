'use client';

import { useRef, useState } from 'react';
import { useTranslations } from 'next-intl';
import {
  PersonnelFieldKeySchema,
  PersonnelReconciliationResultSchema,
  type PersonnelReconciliationResult,
} from '@cueq/contracts';
import { ConfirmDialog } from '../../../components/ConfirmDialog';
import { FormField } from '../../../components/FormField';
import { SectionCard } from '../../../components/SectionCard';
import { StatusBanner } from '../../../components/StatusBanner';
import { useNativeMutation } from '../../../shared/native-hr/use-native-resource';
import { readCsv, type CsvPreview, type CsvProblem } from './csv-preview';
import { RecordConflictList } from './record-conflicts';
import { ReconciliationResult } from './reconciliation-result';

export function CsvTable({ preview }: { preview: CsvPreview }) {
  const common = useTranslations('pages.nativeHr');
  // The person column holds database ids; the result names the people instead.
  const columns = preview.headers
    .map((header, index) => ({ header, index }))
    .filter(({ header }) => header !== 'personId');
  const known = new Set<string>(PersonnelFieldKeySchema.options);
  return (
    <div className="cq-table-scroll">
      <table className="cq-data-table">
        <thead>
          <tr>
            {columns.map(({ header }) => (
              <th key={header} scope="col">
                {known.has(header) || common.has(`fields.${header}`)
                  ? common(`fields.${header}`)
                  : header}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {preview.rows.map((row, position) => (
            <tr key={position}>
              {columns.map(({ header, index }) => (
                <td key={header}>{row[index]}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function CsvReconciliation({
  sourceId,
  after,
}: {
  sourceId: string;
  after: () => Promise<unknown>;
}) {
  const t = useTranslations('pages.hrAdmin');
  const common = useTranslations('pages.nativeHr');
  const [preview, setPreview] = useState<CsvPreview | null>(null);
  const [problem, setProblem] = useState<CsvProblem | null>(null);
  const [asking, setAsking] = useState(false);
  const [result, setResult] = useState<PersonnelReconciliationResult | null>(null);
  const generation = useRef(0);
  const mutation = useNativeMutation();
  async function choose(file: File | undefined) {
    const current = ++generation.current;
    setPreview(null);
    setProblem(null);
    setResult(null);
    if (!file) return;
    const read = file.size > 65_536 ? 'size' : readCsv(await file.arrayBuffer());
    if (current !== generation.current) return;
    if (typeof read === 'string') setProblem(read);
    else setPreview(read);
  }
  return (
    <SectionCard>
      <h3>{common('csvTitle')}</h3>
      <p>{t('csvHint')}</p>
      <form
        className="cq-native-form"
        onSubmit={(event) => {
          event.preventDefault();
          setAsking(Boolean(preview));
        }}
      >
        <fieldset disabled={mutation.loading}>
          <FormField label={common('fields.csvFile')} required>
            <input
              type="file"
              accept=".csv,text/csv"
              required
              onChange={(event) => void choose(event.target.files?.[0])}
            />
          </FormField>
          {preview ? (
            <>
              <p role="status">{t('records', { count: preview.rows.length })}</p>
              <CsvTable preview={preview} />
              <button type="submit">{t('import')}</button>
            </>
          ) : null}
        </fieldset>
      </form>
      <StatusBanner error={problem ? t(`csvProblem.${problem}`) : mutation.error} />
      {problem ? null : <RecordConflictList conflicts={mutation.recordConflicts} />}
      {result ? <ReconciliationResult result={result} /> : null}
      {asking && preview ? (
        <ConfirmDialog
          title={t('importTitle', { count: preview.rows.length })}
          confirmLabel={t('import')}
          onClose={() => setAsking(false)}
          onConfirm={() =>
            mutation
              .save(
                `/v1/hr/sources/${sourceId}/reconcile-csv`,
                { csv: preview.csv },
                PersonnelReconciliationResultSchema,
                after,
              )
              .then((saved) => saved && setResult(saved))
          }
        >
          <p>{t('importEffect')}</p>
        </ConfirmDialog>
      ) : null}
    </SectionCard>
  );
}
