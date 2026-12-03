import { describe, it, expect } from 'vitest';
import {
  DEFAULT_ALLOWED_ORIGINS,
  getAllowedOriginsSet,
  isAllowedOrigin,
  parseConfiguredOrigins,
} from '../allowedOrigins';

describe('Authoritative Origin and CORS Allowlist Validation', () => {
  it('includes production pressreadyart.com domains in DEFAULT_ALLOWED_ORIGINS', () => {
    expect(DEFAULT_ALLOWED_ORIGINS).toContain('https://pressreadyart.com');
    expect(DEFAULT_ALLOWED_ORIGINS).toContain('https://www.pressreadyart.com');
    expect(DEFAULT_ALLOWED_ORIGINS).toContain('https://admin.pressreadyart.com');
    expect(DEFAULT_ALLOWED_ORIGINS).toContain(
      'https://ais-dev-zbiqagsafmmudq5xfy4sd3-125886533352.asia-southeast1.run.app'
    );
    expect(DEFAULT_ALLOWED_ORIGINS).toContain(
      'https://ais-pre-zbiqagsafmmudq5xfy4sd3-125886533352.asia-southeast1.run.app'
    );
    expect(DEFAULT_ALLOWED_ORIGINS).toContain('http://localhost:3000');
    expect(DEFAULT_ALLOWED_ORIGINS).toContain('http://127.0.0.1:3000');
  });

  it('allows exact authorized production domains without trailing slashes', () => {
    expect(isAllowedOrigin('https://pressreadyart.com')).toBe(true);
    expect(isAllowedOrigin('https://www.pressreadyart.com')).toBe(true);
    expect(isAllowedOrigin('https://admin.pressreadyart.com')).toBe(true);
    expect(isAllowedOrigin('https://pressreadyart.com/')).toBe(true);
  });

  it('allows preview and development deployment origins', () => {
    expect(
      isAllowedOrigin(
        'https://ais-pre-zbiqagsafmmudq5xfy4sd3-125886533352.asia-southeast1.run.app'
      )
    ).toBe(true);
    expect(
      isAllowedOrigin(
        'https://ais-dev-zbiqagsafmmudq5xfy4sd3-125886533352.asia-southeast1.run.app'
      )
    ).toBe(true);
    expect(isAllowedOrigin('http://localhost:3000')).toBe(true);
    expect(isAllowedOrigin('http://127.0.0.1:3000')).toBe(true);
  });

  it('rejects unauthorized or arbitrary origins strictly', () => {
    expect(isAllowedOrigin('https://evil.attacker.com')).toBe(false);
    expect(isAllowedOrigin('https://fake-pressreadyart.com')).toBe(false);
    expect(isAllowedOrigin('https://pressreadyart.com.attacker.com')).toBe(false);
    expect(isAllowedOrigin('http://pressreadyart.com')).toBe(false); // Insecure HTTP production rejected
  });

  it('parses configured origins and strictly strips wildcards', () => {
    const parsed = parseConfiguredOrigins(
      'https://custom.pressreadyart.com, *, https://preview.domain.app/ '
    );
    expect(parsed).toEqual([
      'https://custom.pressreadyart.com',
      'https://preview.domain.app',
    ]);
    expect(parsed).not.toContain('*');
  });

  it('matches origin against hostHeader and trusted forwardedHostHeader', () => {
    expect(
      isAllowedOrigin('https://studio.pressreadyart.com', {
        hostHeader: 'studio.pressreadyart.com',
      })
    ).toBe(true);

    expect(
      isAllowedOrigin('https://custom-proxy.internal.run.app', {
        forwardedHostHeader: 'custom-proxy.internal.run.app',
      })
    ).toBe(true);

    // Mismatched forwarded host is rejected
    expect(
      isAllowedOrigin('https://spoofed.attacker.com', {
        forwardedHostHeader: 'custom-proxy.internal.run.app',
      })
    ).toBe(false);
  });

  it('treats empty or null origin as same-process/proxy call', () => {
    expect(isAllowedOrigin(null)).toBe(true);
    expect(isAllowedOrigin(undefined)).toBe(true);
    expect(isAllowedOrigin('')).toBe(true);
  });
});
