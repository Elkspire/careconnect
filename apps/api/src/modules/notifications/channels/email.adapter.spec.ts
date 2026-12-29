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

it('emails a task without saying what it is, with a link to sign in', async () => {
  sendMail.mockClear();
  const adapter = new EmailAdapter({
    get: (key: string) => env[key],
  } as unknown as ConfigService);
  const result = await adapter.send(
    { userId: 'u1', email: 'nurse@example.com' },
    'task_assigned',
    {
      clinicName: 'City Clinic',
      assignedByName: 'Dr Ayesha',
      priority: 'high',
      dueOn: '20 Dec 2026',
    },
    'en',
  );
  expect(result.status).toBe('sent');
  const mail = sendMail.mock.calls[0]![0];
  expect(mail.subject).toBe('A new task for you at City Clinic');
  expect(mail.text).toContain('high-priority task');
  expect(mail.text).toContain('https://web.test/en/login');
});

it('marks a red flag as urgent in the subject', async () => {
  sendMail.mockClear();
  const adapter = new EmailAdapter({
    get: (key: string) => env[key],
  } as unknown as ConfigService);
  await adapter.send(
    { userId: 'u1', email: 'doctor@example.com' },
    'red_flag_reported',
    { clinicName: 'City Clinic' },
    'en',
  );
  expect(sendMail.mock.calls[0]![0].subject).toBe(
    'Urgent: red-flag symptom reported at City Clinic',
  );
});

it('names how many medicines are running low', async () => {
  sendMail.mockClear();
  const adapter = new EmailAdapter({
    get: (key: string) => env[key],
  } as unknown as ConfigService);
  await adapter.send(
    { userId: 'u1', email: 'patient@example.com' },
    'refill_due',
    { count: '2', url: '' },
    'en',
  );
  expect(sendMail.mock.calls[0]![0].subject).toBe(
    '2 medicines are running low',
  );
});

it('says a lab report is ready, in their language', async () => {
  sendMail.mockClear();
  const adapter = new EmailAdapter({
    get: (key: string) => env[key],
  } as unknown as ConfigService);
  await adapter.send(
    { userId: 'u1', email: 'patient@example.com' },
    'lab_report_ready',
    { clinicName: 'Khan Skin Clinic', url: '' },
    'ur-Latn',
  );
  expect(sendMail.mock.calls[0]![0].subject).toBe(
    'Khan Skin Clinic se aap ki lab report tayyar hai',
  );
});

it('invites a caregiver to the call, in their language, with only the call link', async () => {
  sendMail.mockClear();
  const adapter = new EmailAdapter({
    get: (key: string) => env[key],
  } as unknown as ConfigService);
  await adapter.send(
    { userId: 'g1', email: 'caregiver@example.com' },
    'call_guest_invite',
    {
      inviterName: 'Bilal Ahmed',
      personName: 'Bilal Ahmed',
      practitionerName: 'Dr Ayesha Khan',
      url: 'https://web.test/ur-Latn/c/abc',
    },
    'ur-Latn',
  );
  const mail = sendMail.mock.calls[0]![0];
  expect(mail.subject).toBe(
    'Bilal Ahmed ki video mulaqat mein abhi shamil hon',
  );
  expect(mail.text).toContain('https://web.test/ur-Latn/c/abc');
  // No account to sign in to.
  expect(mail.text).not.toContain('/login');
});

it('sends a clinic’s own email with its subject and letter, in any language', async () => {
  sendMail.mockClear();
  const adapter = new EmailAdapter({
    get: (key: string) => env[key],
  } as unknown as ConfigService);
  const text = 'Dear Ayesha, flu shots are in.\n\n— Dr Bilal, City Clinic';
  await adapter.send(
    { userId: 'u1', email: 'patient@example.com' },
    'clinic_email',
    { subject: 'Flu shots are in', text },
    'ur',
  );
  const mail = sendMail.mock.calls[0]![0];
  expect(mail.subject).toBe('Flu shots are in');
  expect(mail.text.startsWith(text)).toBe(true);
});

it('names the clinic that replied in chat, in their language', async () => {
  sendMail.mockClear();
  const adapter = new EmailAdapter({
    get: (key: string) => env[key],
  } as unknown as ConfigService);
  await adapter.send(
    { userId: 'u1', email: 'patient@example.com' },
    'chat_reply',
    {
      clinicName: 'Khan Skin Clinic',
      url: 'https://web.test/ur-Latn/patient/messages/t1',
    },
    'ur-Latn',
  );
  expect(sendMail.mock.calls[0]![0].subject).toBe(
    'Khan Skin Clinic ne aap ke paigham ka jawab diya',
  );
});
