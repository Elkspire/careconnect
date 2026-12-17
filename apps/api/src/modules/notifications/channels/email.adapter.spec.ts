import type { ConfigService } from '@nestjs/config';
import { EmailAdapter } from './email.adapter';

const sendMail = jest.fn((_mail: { subject: string; text: string }) =>
  Promise.resolve({ messageId: 'm1' }),
);
jest.mock('nodemailer', () => ({
  createTransport: () => ({
    sendMail: (mail: { subject: string; text: string }) => sendMail(mail),
  }),
}));

const env: Record<string, string> = {
  SMTP_HOST: 'smtp.test',
  SMTP_USER: 'user',
  SMTP_PASS: 'pass',
  WEB_ORIGIN: 'https://web.test',
};

it('emails a visit summary with its own link and no other', async () => {
  const adapter = new EmailAdapter({
    get: (key: string) => env[key],
  } as unknown as ConfigService);
  const result = await adapter.send(
    { userId: 'u1', email: 'patient@example.com' },
    'visit_summary',
    {
      clinicName: 'City Clinic',
      practitionerName: 'Dr Ayesha',
      when: '1 Dec 2026',
      summaryUrl: 'https://web.test/en/v/abc',
    },
    'en',
  );
  expect(result.status).toBe('sent');
  const mail = sendMail.mock.calls[0]![0];
  expect(mail.subject).toBe('Your visit summary from City Clinic');
  expect(mail.text.match(/https:\/\/\S+/g)).toEqual([
    'https://web.test/en/v/abc',
  ]);
});
