import { Logger } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import { SmsAdapter } from './sms.adapter';

const PK = {
  SMS_PROVIDER: 'pk',
  PK_SMS_URL: 'https://sms.example.pk/api/send',
  PK_SMS_API_KEY: 'pk-key',
  PK_SMS_SENDER: 'CareConnect',
};
const TWILIO = {
  TWILIO_ACCOUNT_SID: 'AC1',
  TWILIO_AUTH_TOKEN: 'token',
  TWILIO_SMS_FROM: '+15550000000',
};
const PAYLOAD = { subject: 'Flu shots', text: 'Flu shots are in.' };

const adapterWith = (env: Record<string, string>) =>
  new SmsAdapter({
    get: (key: string) => env[key],
  } as unknown as ConfigService);

let fetchMock: jest.Mock;
beforeEach(() => {
  jest.spyOn(Logger.prototype, 'warn').mockImplementation();
  fetchMock = jest.fn(() =>
    Promise.resolve({
      ok: true,
      status: 200,
      json: () => Promise.resolve({ id: 42 }),
    }),
  );
  global.fetch = fetchMock;
});
afterEach(() => jest.restoreAllMocks());

const sentBody = () =>
  JSON.parse(
    (fetchMock.mock.calls[0] as [string, { body: string }])[1].body,
  ) as {
    to: string;
    sender: string;
    message: string;
    unicode: boolean;
  };

describe('SmsAdapter, Pakistani aggregator', () => {
  it('stays off until it is set up', async () => {
    const result = await adapterWith({ SMS_PROVIDER: 'pk' }).send(
      { userId: 'u1', phone: '03001234567' },
      'clinic_email',
      PAYLOAD,
      'en',
    );
    expect(result).toEqual({ status: 'failed', error: 'not_configured' });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('sends to 92… from a local number, as plain text in English', async () => {
    const result = await adapterWith(PK).send(
      { userId: 'u1', phone: '0300 1234567' },
      'clinic_email',
      PAYLOAD,
      'en',
    );
    expect(result).toEqual({ status: 'sent', providerMessageId: '42' });
    expect((fetchMock.mock.calls[0] as unknown[])[0]).toBe(PK.PK_SMS_URL);
    expect(sentBody()).toEqual({
      to: '923001234567',
      sender: 'CareConnect',
      message: 'Flu shots are in.',
      unicode: false,
    });
  });

  it('sends Urdu script as Unicode', async () => {
    await adapterWith(PK).send(
      { userId: 'u1', phone: '+923001234567' },
      'clinic_email',
      { subject: 'فلو', text: 'فلو کے ٹیکے آ گئے ہیں۔' },
      'ur',
    );
    expect(sentBody().unicode).toBe(true);
  });

  it('does not send to a number outside Pakistan', async () => {
    const result = await adapterWith(PK).send(
      { userId: 'u1', phone: '+447700900123' },
      'clinic_email',
      PAYLOAD,
      'en',
    );
    expect(result).toEqual({ status: 'failed', error: 'not_pakistani_number' });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('keeps the provider’s refusal as the reason', async () => {
    fetchMock.mockResolvedValueOnce({
      ok: false,
      status: 401,
      json: () => Promise.resolve({}),
    });
    const result = await adapterWith(PK).send(
      { userId: 'u1', phone: '03001234567' },
      'clinic_email',
      PAYLOAD,
      'en',
    );
    expect(result).toEqual({ status: 'failed', error: 'pk_sms_http_401' });
  });
});

describe('SmsAdapter, Twilio', () => {
  it('is still the default', async () => {
    fetchMock.mockResolvedValueOnce({
      ok: true,
      status: 201,
      json: () => Promise.resolve({ sid: 'SM1' }),
    });
    const result = await adapterWith(TWILIO).send(
      { userId: 'u1', phone: '+923001234567' },
      'clinic_email',
      PAYLOAD,
      'en',
    );
    expect(result).toEqual({ status: 'sent', providerMessageId: 'SM1' });
    expect(String((fetchMock.mock.calls[0] as unknown[])[0])).toContain(
      'api.twilio.com',
    );
  });

  it('says so when the patient has no number', async () => {
    const result = await adapterWith(TWILIO).send(
      { userId: 'u1' },
      'clinic_email',
      PAYLOAD,
      'en',
    );
    expect(result).toEqual({ status: 'failed', error: 'no_phone' });
  });
});
