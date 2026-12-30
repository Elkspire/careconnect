import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { SOAP_SECTION_MAX } from '@careconnect/shared-types';
import {
  clip,
  drafterTimeoutMs,
  HttpSoapDrafter,
  OutlineSoapDrafter,
  runDrafter,
  soapDrafterFactory,
  SoapDrafterError,
  type SoapDrafter,
  type SoapDraftInput,
} from './soap-drafter';

const make = (env: Record<string, string | undefined>) =>
  (
    soapDrafterFactory as unknown as {
      useFactory: (c: ConfigService) => SoapDrafter | null;
    }
  ).useFactory(new ConfigService(env));

describe('OutlineSoapDrafter', () => {
  const drafter = new OutlineSoapDrafter();

  it('sorts what was said into the four sections, word for word', async () => {
    const out = await drafter.draft({
      transcript: [
        {
          role: 'doctor',
          lang: 'en',
          text: 'How long have you had the cough?',
        },
        {
          role: 'patient',
          lang: 'en',
          text: 'About five days, worse at night.',
        },
        { role: 'caregiver', lang: 'ur', text: 'رات کو بخار ہوتا ہے۔' },
        {
          role: 'doctor',
          lang: 'en',
          text: 'Your chest is clear on listening.',
        },
        {
          role: 'doctor',
          lang: 'en',
          text: 'This is likely a viral infection.',
        },
        {
          role: 'doctor',
          lang: 'en',
          text: 'Take paracetamol 500 mg twice daily.',
        },
        { role: 'doctor', lang: 'ur', text: 'تین دن بعد دوبارہ آئیں۔' },
        { role: 'patient', lang: 'en', text: '   ' },
      ],
      preVisit: {
        symptoms: ['fever', 'sore_throat'],
        otherSymptoms: 'body aches',
        seenBefore: false,
        discuss: null,
        longTermConditions: 'Asthma',
        medicines: null,
        allergies: 'Penicillin',
      },
      history: { symptoms: ['cough'], onset: 'gradual', timing: ['evening'] },
    });
    expect(out.subjective.split('\n')).toEqual([
      'Pre-visit form: fever, sore throat, body aches.',
      'Not seen before for this.',
      'Long-term conditions: Asthma',
      'Allergies: Penicillin',
      'History: cough; gradual onset; evening.',
      'Patient: About five days, worse at night.',
      'Caregiver: رات کو بخار ہوتا ہے۔',
    ]);
    expect(out.objective).toBe('Your chest is clear on listening.');
    expect(out.assessment).toBe('This is likely a viral infection.');
    expect(out.plan).toBe(
      'Take paracetamol 500 mg twice daily.\nتین دن بعد دوبارہ آئیں۔',
    );
    // The doctor's question is left out.
    expect(Object.values(out).join('\n')).not.toContain('How long');
  });

  it('works from the transcript alone', async () => {
    const out = await drafter.draft({
      transcript: [{ role: 'patient', lang: 'en', text: 'My head hurts.' }],
      preVisit: null,
      history: null,
    });
    expect(out).toEqual({
      subjective: 'Patient: My head hurts.',
      objective: '',
      assessment: '',
      plan: '',
    });
  });

  it('keeps each section within its limit, cut at a line', () => {
    const long = Array.from({ length: 200 }, (_, i) => `Line ${i} said.`).join(
      '\n',
    );
    const out = clip(long);
    expect(out.length).toBeLessThanOrEqual(SOAP_SECTION_MAX);
    expect(out.endsWith('said.')).toBe(true);
    expect(clip('short')).toBe('short');
  });
});

describe('soapDrafterFactory', () => {
  it('uses the outline outside production, and nothing in it unless asked', () => {
    expect(make({})?.name).toBe('local');
    expect(make({ NODE_ENV: 'production' })).toBeNull();
    expect(make({ NODE_ENV: 'production', SOAP_DRAFTER: 'local' })?.name).toBe(
      'local',
    );
    expect(make({ SOAP_DRAFTER: 'none' })).toBeNull();
    expect(make({ SOAP_DRAFTER: 'nonsense' })).toBeNull();
  });
});

const INPUT: SoapDraftInput = {
  transcript: [{ role: 'patient', lang: 'en', text: 'My chest hurts.' }],
  preVisit: null,
  history: null,
};
const SECTIONS = {
  subjective: 'Chest pain.',
  objective: '',
  assessment: '',
  plan: 'ECG.',
};
const adapter = (
  draft: (input: SoapDraftInput, signal: AbortSignal) => Promise<unknown>,
): SoapDrafter => ({ name: 'test', draft: draft as SoapDrafter['draft'] });

describe('runDrafter', () => {
  it('gives back four sections', async () => {
    expect(
      await runDrafter(
        adapter(() => Promise.resolve(SECTIONS)),
        INPUT,
        1000,
      ),
    ).toEqual({
      outcome: 'drafted',
      sections: SECTIONS,
      ms: expect.any(Number) as number,
    });
  });

  it('counts anything else as failed', async () => {
    const attempt = await runDrafter(
      adapter(() => Promise.resolve({ subjective: 'x', plan: 3 })),
      INPUT,
      1000,
    );
    expect(attempt).toMatchObject({
      outcome: 'failed',
      reason: 'not four sections',
    });
  });

  it('keeps an error to its name, unless it is a safe one', async () => {
    const leaky = await runDrafter(
      adapter(() => Promise.reject(new TypeError('My chest hurts.'))),
      INPUT,
      1000,
    );
    expect(leaky).toMatchObject({ outcome: 'failed', reason: 'TypeError' });
    expect(JSON.stringify(leaky)).not.toContain('chest');
    const safe = await runDrafter(
      adapter(() => Promise.reject(new SoapDrafterError('status 503'))),
      INPUT,
      1000,
    );
    expect(safe).toMatchObject({ outcome: 'failed', reason: 'status 503' });
  });

  it('gives up when time is up, and tells the adapter to stop', async () => {
    let aborted = false;
    const started = Date.now();
    const attempt = await runDrafter(
      adapter(
        (_input, signal) =>
          new Promise(() => {
            signal.addEventListener('abort', () => (aborted = true));
          }),
      ),
      INPUT,
      80,
    );
    expect(attempt).toMatchObject({ outcome: 'timed_out', reason: 'timeout' });
    expect(Date.now() - started).toBeLessThan(1000);
    expect(aborted).toBe(true);
  });
});

describe('HttpSoapDrafter', () => {
  let server: Server;
  let url: string;
  let reply: (req: IncomingMessage, body: string) => [number, string, number?];
  const seen: { auth?: string; body?: string }[] = [];

  beforeAll(async () => {
    server = createServer((req, res) => {
      let body = '';
      req.on('data', (c: Buffer) => (body += c.toString()));
      req.on('end', () => {
        seen.push({ auth: req.headers.authorization, body });
        const [status, out, delay = 0] = reply(req, body);
        setTimeout(() => {
          res.writeHead(status, { 'content-type': 'application/json' });
          res.end(out);
        }, delay);
      });
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/draft`;
  });
  afterAll(async () => {
    server.closeAllConnections();
    await new Promise((r) => server.close(r));
  });

  it('sends the input with its key and reads the sections back', async () => {
    reply = () => [200, JSON.stringify(SECTIONS)];
    const attempt = await runDrafter(
      new HttpSoapDrafter(url, 'secret'),
      INPUT,
      2000,
    );
    expect(attempt).toMatchObject({ outcome: 'drafted', sections: SECTIONS });
    expect(seen.at(-1)).toEqual({
      auth: 'Bearer secret',
      body: JSON.stringify(INPUT),
    });
  });

  it('fails on a refusal with its status only, never its body', async () => {
    reply = () => [
      500,
      JSON.stringify({ error: 'Could not read: My chest hurts.' }),
    ];
    const attempt = await runDrafter(
      new HttpSoapDrafter(url, undefined),
      INPUT,
      2000,
    );
    expect(attempt).toMatchObject({ outcome: 'failed', reason: 'status 500' });
    expect(JSON.stringify(attempt)).not.toContain('chest');
    expect(seen.at(-1)!.auth).toBeUndefined();
  });

  it('times out on a slow service', async () => {
    reply = () => [200, JSON.stringify(SECTIONS), 1500];
    const attempt = await runDrafter(
      new HttpSoapDrafter(url, undefined),
      INPUT,
      100,
    );
    expect(attempt).toMatchObject({ outcome: 'timed_out' });
  });
});

describe('drafter settings', () => {
  afterEach(() => jest.restoreAllMocks());

  it('keeps the time limit between 1 and 120 seconds, 20 unless set', () => {
    const at = (v?: string) =>
      drafterTimeoutMs(new ConfigService({ SOAP_DRAFTER_TIMEOUT_MS: v }));
    expect(at()).toBe(20_000);
    expect(at('abc')).toBe(20_000);
    expect(at('50')).toBe(1000);
    expect(at('8000')).toBe(8000);
    expect(at('999999')).toBe(120_000);
  });

  it('only sends to an https URL in production', () => {
    jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    expect(
      make({ SOAP_DRAFTER: 'http', SOAP_DRAFTER_URL: 'http://127.0.0.1:9/x' })
        ?.name,
    ).toBe('http');
    expect(
      make({
        NODE_ENV: 'production',
        SOAP_DRAFTER: 'http',
        SOAP_DRAFTER_URL: 'http://gateway.example/x',
      }),
    ).toBeNull();
    expect(
      make({
        NODE_ENV: 'production',
        SOAP_DRAFTER: 'http',
        SOAP_DRAFTER_URL: 'https://gateway.example/x',
      })?.name,
    ).toBe('http');
    expect(make({ SOAP_DRAFTER: 'http' })).toBeNull();
  });
});
