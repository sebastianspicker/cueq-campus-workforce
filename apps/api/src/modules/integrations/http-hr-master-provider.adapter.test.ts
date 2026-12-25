import { BadGatewayException } from '@nestjs/common';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { HttpHrMasterProvider } from './http-hr-master-provider.adapter.js';

const record = {
  externalId: 'employee-1',
  firstName: 'Test',
  lastName: 'Person',
  email: 'test@example.test',
  role: 'EMPLOYEE',
  organizationUnit: 'Test',
  workTimeModel: 'Default',
  weeklyHours: '40',
  dailyTargetHours: '8',
};

describe('HttpHrMasterProvider employment dates', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    delete process.env.HR_MASTER_API_URL;
  });

  it('preserves valid optional employment dates from the provider', async () => {
    process.env.HR_MASTER_API_URL = 'https://hr.example.test/employees';
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValue(
          new Response(
            JSON.stringify([
              { ...record, employmentStartDate: '2026-09-08', employmentEndDate: '2027-09-07' },
            ]),
            { headers: { 'content-type': 'application/json' } },
          ),
        ),
    );

    await expect(new HttpHrMasterProvider().fetchMasterRecords()).resolves.toEqual([
      expect.objectContaining({
        employmentStartDate: '2026-09-08',
        employmentEndDate: '2027-09-07',
      }),
    ]);
  });

  it('rejects an impossible provider date at the adapter boundary', async () => {
    process.env.HR_MASTER_API_URL = 'https://hr.example.test/employees';
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValue(
          new Response(JSON.stringify([{ ...record, employmentStartDate: '2026-02-30' }])),
        ),
    );

    await expect(new HttpHrMasterProvider().fetchMasterRecords()).rejects.toBeInstanceOf(
      BadGatewayException,
    );
  });

  it('rejects a streamed response once it crosses the byte ceiling', async () => {
    process.env.HR_MASTER_API_URL = 'https://hr.example.test/employees';
    const chunk = new TextEncoder().encode('x'.repeat(1_100_000));
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        new Response(
          new ReadableStream({
            start(controller) {
              controller.enqueue(chunk);
              controller.enqueue(chunk);
              controller.close();
            },
          }),
        ),
      ),
    );

    await expect(new HttpHrMasterProvider().fetchMasterRecords()).rejects.toMatchObject({
      response: { message: 'HR master API response exceeds the size limit.' },
    });
  });

  const answer = (body: string | Uint8Array<ArrayBuffer>) => {
    process.env.HR_MASTER_API_URL = 'https://hr.example.test/employees';
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(body)));
    return new HttpHrMasterProvider().fetchMasterRecords();
  };
  const identity = {
    externalId: ' employee-1 ',
    firstName: 'Test',
    lastName: 'Person',
    email: 'test@example.test',
  };

  it('accepts a null supervisor and leaves unknown fields out', async () => {
    const [result] = await answer(
      JSON.stringify([{ ...identity, supervisorExternalId: null, employmentEndDate: null }]),
    );

    expect(result).toMatchObject({ externalId: 'employee-1', supervisorExternalId: null });
    expect(result!.role).toBeUndefined();
    expect(result!.organizationUnit).toBeUndefined();
    expect(result!.employmentEndDate).toBeUndefined();
  });

  it('names the record and field of the first fault without its value', async () => {
    await expect(
      answer(JSON.stringify({ records: [identity, { ...identity, email: 'not-an-address' }] })),
    ).rejects.toMatchObject({
      response: {
        message: 'HR master API returned an invalid payload schema at records[1.email].',
      },
    });
  });

  it('rejects bytes that are not UTF-8', async () => {
    const latin1 = Buffer.from(JSON.stringify([{ ...identity, lastName: 'Müller' }]), 'latin1');

    await expect(answer(new Uint8Array(latin1))).rejects.toBeInstanceOf(BadGatewayException);
  });
});
