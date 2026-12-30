import { ConfigService } from '@nestjs/config';
import { SOAP_SECTION_MAX } from '@careconnect/shared-types';
import {
  clip,
  OutlineSoapDrafter,
  soapDrafterFactory,
  type SoapDrafter,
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
