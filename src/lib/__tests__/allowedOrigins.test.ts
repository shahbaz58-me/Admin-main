import { describe, it, expect } from 'vitest';
import {
  DEFAULT_LOCAL_ORIGINS,
  DEFAULT_PRODUCTION_ORIGINS,
  buildConfiguredOriginsFromEnv,
  extractExactOrigin,
  isAllowedOrigin,
  parseConfiguredOrigins,
} from '../allowedOrigins';

describe('Authoritative Origin and CORS Allowlist Validation', () => {
  it('keeps only authorized pressreadyart.com production domains in DEFAULT_PRODUCTION_ORIGINS', () => {
    expect(DEFAULT_PRODUCTION_ORIGINS).toEqual([
      'https://pressreadyart.com',
      'https://www.pressreadyart.com',
      'https://admin.pressreadyart.com',
    ]);
    expect(DEFAULT_LOCAL_ORIGINS).toEqual([
      'http://localhost:3000',
      'http://127.0.0.1:3000',
    ]);
  });

  it('allows exact authorized production domains without trailing slashes', () => {
    expect(isAllowedOrigin('https://pressreadyart.com', { isProduction: true })).toBe(true);
    expect(isAllowedOrigin('https://www.pressreadyart.com', { isProduction: true })).toBe(true);
    expect(isAllowedOrigin('https://admin.pressreadyart.com', { isProduction: true })).toBe(true);
    expect(isAllowedOrigin('https://pressreadyart.com/', { isProduction: true })).toBe(true);
  });

  it('allows env-configured deployment preview origins without hardcoding them', () => {
    const configured = buildConfiguredOriginsFromEnv({
      APP_URL: 'https://ais-dev-zbiqagsafmmudq5xfy4sd3-125886533352.asia-southeast1.run.app/orders',
      ADMIN_PREVIEW_ORIGINS:
        'https://ais-pre-zbiqagsafmmudq5xfy4sd3-125886533352.asia-southeast1.run.app',
    });

    expect(configured).toContain(
      'https://ais-dev-zbiqagsafmmudq5xfy4sd3-125886533352.asia-southeast1.run.app'
    );
    expect(configured).toContain(
      'https://ais-pre-zbiqagsafmmudq5xfy4sd3-125886533352.asia-southeast1.run.app'
    );

    expect(
      isAllowedOrigin(
        'https://ais-pre-zbiqagsafmmudq5xfy4sd3-125886533352.asia-southeast1.run.app',
        { configuredOrigins: configured, isProduction: true }
      )
    ).toBe(true);
  });

  it('allows localhost only in non-production unless explicitly configured', () => {
    expect(isAllowedOrigin('http://localhost:3000', { isProduction: false })).toBe(true);
    expect(isAllowedOrigin('http://127.0.0.1:3000', { isProduction: false })).toBe(true);
    expect(isAllowedOrigin('http://localhost:3000', { isProduction: true })).toBe(false);
  });

  it('rejects unauthorized or arbitrary origins strictly', () => {
    expect(isAllowedOrigin('https://evil.attacker.com', { isProduction: true })).toBe(false);
    expect(isAllowedOrigin('https://fake-pressreadyart.com', { isProduction: true })).toBe(false);
    expect(isAllowedOrigin('https://pressreadyart.com.attacker.com', { isProduction: true })).toBe(
      false
    );
    expect(isAllowedOrigin('http://pressreadyart.com', { isProduction: true })).toBe(false);
  });

  it('parses configured origins and strictly strips wildcards and credentials', () => {
    const parsed = parseConfiguredOrigins(
      'https://custom.pressreadyart.com, *, https://*.pressreadyart.com, http://insecure.example.com, https://user:pass@pressreadyart.com, https://preview.domain.app/path'
    );
    expect(parsed).toEqual([
      'https://custom.pressreadyart.com',
      'https://preview.domain.app',
    ]);
    expect(extractExactOrigin('https://*')).toBeNull();
  });

  it('never blindly trusts x-forwarded-host for arbitrary or attacker origins', () => {
    expect(
      isAllowedOrigin('https://evil.attacker.com', {
        forwardedHostHeader: 'evil.attacker.com',
        forwardedProtoHeader: 'https',
        isProduction: true,
      })
    ).toBe(false);

    expect(
      isAllowedOrigin('https://untrusted-cloudrun.run.app', {
        forwardedHostHeader: 'untrusted-cloudrun.run.app',
        forwardedProtoHeader: 'https',
        isProduction: true,
      })
    ).toBe(false);

    expect(
      isAllowedOrigin(
        'https://ais-pre-zbiqagsafmmudq5xfy4sd3-125886533352.asia-southeast1.run.app',
        {
          forwardedHostHeader:
            'ais-pre-zbiqagsafmmudq5xfy4sd3-125886533352.asia-southeast1.run.app',
          forwardedProtoHeader: 'http',
          isProduction: true,
        }
      )
    ).toBe(false);
  });

  it('permits trusted Cloud Run preview proxy origin when both pattern and https forwarded headers match', () => {
    expect(
      isAllowedOrigin(
        'https://ais-pre-zbiqagsafmmudq5xfy4sd3-125886533352.asia-southeast1.run.app',
        {
          forwardedHostHeader:
            'ais-pre-zbiqagsafmmudq5xfy4sd3-125886533352.asia-southeast1.run.app',
          forwardedProtoHeader: 'https',
          isProduction: true,
        }
      )
    ).toBe(true);

    expect(
      isAllowedOrigin('https://studio.pressreadyart.com', {
        hostHeader: 'studio.pressreadyart.com',
        isProduction: true,
      })
    ).toBe(true);
  });

  it('treats empty or null origin as same-process/proxy call', () => {
    expect(isAllowedOrigin(null)).toBe(true);
    expect(isAllowedOrigin(undefined)).toBe(true);
    expect(isAllowedOrigin('')).toBe(true);
  });
});
