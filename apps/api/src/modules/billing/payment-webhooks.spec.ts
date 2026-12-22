import {
  checkSignature,
  SandboxWebhookVerifier,
  SIGNATURE_HEADER,
  signPayload,
  WebhookPayloadError,
  WebhookSignatureError,
} from './payment-webhooks';

const SECRET = 'test-secret';
const body = Buffer.from(
  JSON.stringify({
    id: 'evt_1',
    type: 'payment.approved',
    reference: 'OP-0123456789ABCDEF',
    amount: 2000,
  }),
);
const now = Date.UTC(2026, 11, 22, 10, 0, 0);
const at = now / 1000;

describe('checkSignature', () => {
  it('takes the signature of these exact bytes', () => {
    expect(() =>
      checkSignature([SECRET], body, signPayload(SECRET, body, at), now),
    ).not.toThrow();
  });

  it.each([
    ['no header', undefined],
    ['an empty header', ''],
    ['no timestamp', 'v1=' + 'a'.repeat(64)],
    ['no v1', `t=${at}`],
    ['a v1 that is not hex', `t=${at},v1=xyz`],
    ['two headers', [`t=${at}`, `t=${at}`]],
  ])('refuses %s', (_, header) => {
    expect(() => checkSignature([SECRET], body, header, now)).toThrow(
      WebhookSignatureError,
    );
  });

  it('refuses a changed body', () => {
    const header = signPayload(SECRET, body, at);
    const changed = Buffer.from(body.toString().replace('2000', '20000'));
    expect(() => checkSignature([SECRET], changed, header, now)).toThrow(
      'Signature does not match',
    );
  });

  it('refuses another secret', () => {
    const header = signPayload('someone-else', body, at);
    expect(() => checkSignature([SECRET], body, header, now)).toThrow(
      'Signature does not match',
    );
  });

  it('refuses one more than five minutes old or ahead (a replay)', () => {
    expect(() =>
      checkSignature([SECRET], body, signPayload(SECRET, body, at - 301), now),
    ).toThrow('too old');
    expect(() =>
      checkSignature([SECRET], body, signPayload(SECRET, body, at + 301), now),
    ).toThrow('too old');
    expect(() =>
      checkSignature([SECRET], body, signPayload(SECRET, body, at - 299), now),
    ).not.toThrow();
  });

  it('takes the old or the new secret while it changes', () => {
    const header = signPayload('old', body, at);
    expect(() =>
      checkSignature(['new', 'old'], body, header, now),
    ).not.toThrow();
  });

  it('takes any one of several signatures', () => {
    const good = signPayload(SECRET, body, at).split(',v1=')[1];
    const header = `t=${at},v1=${'0'.repeat(64)},v1=${good}`;
    expect(() => checkSignature([SECRET], body, header, now)).not.toThrow();
  });
});

describe('SandboxWebhookVerifier', () => {
  const verifier = new SandboxWebhookVerifier([SECRET]);

  it('reads what it signed', () => {
    const { raw, headers } = verifier.sign({
      id: 'evt_2',
      type: 'payment.declined',
      transactionId: 'SBX-1',
      reason: 'Not enough balance',
    });
    expect(verifier.verify(raw, headers)).toEqual({
      eventId: 'evt_2',
      reference: null,
      transactionId: 'SBX-1',
      outcome: 'declined',
      amount: null,
      reason: 'Not enough balance',
      cardLast4: null,
      payload: JSON.parse(raw.toString()) as unknown,
    });
  });

  it('checks the signature before reading anything', () => {
    expect(() =>
      verifier.verify(Buffer.from('not json'), {
        [SIGNATURE_HEADER]: signPayload('wrong', 'not json'),
      }),
    ).toThrow(WebhookSignatureError);
  });

  it.each([
    ['not JSON', 'not json'],
    ['an unknown type', JSON.stringify({ id: 'e', type: 'x', reference: 'r' })],
    [
      'no reference or transaction ID',
      JSON.stringify({ id: 'e', type: 'payment.approved' }),
    ],
    [
      'a fractional amount',
      JSON.stringify({
        id: 'e',
        type: 'payment.approved',
        reference: 'r',
        amount: 1.5,
      }),
    ],
  ])('refuses a signed body with %s', (_, text) => {
    expect(() =>
      verifier.verify(Buffer.from(text), {
        [SIGNATURE_HEADER]: signPayload(SECRET, text),
      }),
    ).toThrow(WebhookPayloadError);
  });
});
