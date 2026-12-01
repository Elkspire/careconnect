import type { Request } from 'express';
import { requestOrigin } from './request-origin';

const request = (headers: Record<string, string>, ip?: string) =>
  ({ headers, ip }) as unknown as Request;

describe('requestOrigin', () => {
  it("prefers what the web app's server passes on about its visitor", () => {
    expect(
      requestOrigin(
        request({
          'x-client-ip': '39.40.12.7',
          'x-client-user-agent': 'Visitor browser',
          'x-forwarded-for': '10.0.0.1',
          'user-agent': 'node',
        }),
      ),
    ).toEqual({ ipAddress: '39.40.12.7', userAgent: 'Visitor browser' });
  });

  it('otherwise uses the first forwarded hop and the caller itself', () => {
    expect(
      requestOrigin(
        request(
          {
            'x-forwarded-for': '182.185.1.2, 10.0.0.1',
            'user-agent': 'Mozilla/5.0 (KHTML, like Gecko) Chrome/131',
          },
          '10.0.0.1',
        ),
      ),
    ).toEqual({
      ipAddress: '182.185.1.2',
      // A user agent has commas of its own; it is kept whole.
      userAgent: 'Mozilla/5.0 (KHTML, like Gecko) Chrome/131',
    });
  });
});
