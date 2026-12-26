import { describe, expect, it } from 'vitest';
import { looksRandom, redact, shannonEntropy } from '../src/core/redact.js';
import { allFixtures } from './helpers/fixtures.js';

// Fake secrets are assembled at runtime so no secret-shaped literal sits in the repo.
const rep = (s: string, n: number): string => s.repeat(n);
const FAKE = {
  ghp: 'ghp_' + rep('a1B2c3D4', 5),
  gho: 'gho_' + rep('Z9y8X7w6', 5),
  pat: 'github_pat_' + rep('11ABCdef_', 4),
  openai: 'sk-proj-' + rep('Ab3De6Gh9J', 4),
  anthropic: 'sk-ant-api03-' + rep('Qw3Er5Ty7U', 4),
  aws: 'AKIA' + 'IOSFODNN7EXAMPLE',
  slack: 'xoxb-' + '1234567890-abcdefghij',
  jwt: [
    'eyJhbGciOiJIUzI1NiJ9',
    'eyJzdWIiOiIxMjM0NTY3ODkwIn0',
    'dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U',
  ].join('.'),
  pem: [
    '-----BEGIN RSA ' + 'PRIVATE KEY-----',
    'MIIEowIBAAKCAQEA0Z3VS5JJcds3xfn',
    '-----END RSA ' + 'PRIVATE KEY-----',
  ].join('\n'),
  random: 'Xk9mQ2vT7pL4wR8nB3' + 'cF6hJ1sD5gY0',
};

describe('redact: known token formats', () => {
  it.each([
    ['github classic', FAKE.ghp, 'github_token'],
    ['github oauth', FAKE.gho, 'github_token'],
    ['github fine-grained', FAKE.pat, 'github_token'],
    ['openai', FAKE.openai, 'openai_key'],
    ['anthropic', FAKE.anthropic, 'anthropic_key'],
    ['aws access key id', FAKE.aws, 'aws_access_key'],
    ['slack', FAKE.slack, 'slack_token'],
    ['jwt', FAKE.jwt, 'jwt'],
    ['pem private key', FAKE.pem, 'private_key'],
  ] as const)('%s', (_name, secret, kind) => {
    const r = redact(`before ${secret} after`);
    expect(r.text).not.toContain(secret);
    expect(r.text).toContain(`[REDACTED:${kind}]`);
    expect(r.text.startsWith('before ')).toBe(true);
  });

  it('reports anthropic keys as anthropic, not openai', () => {
    expect(redact(FAKE.anthropic).counts).toEqual({ anthropic_key: 1 });
  });

  it('redacts credentials embedded in URLs but keeps the host', () => {
    const r = redact('git clone https://user:hunter2pass@github.com/o/r.git');
    expect(r.text).toBe('git clone https://[REDACTED:url_credentials]@github.com/o/r.git');
  });

  it('redacts bearer and basic values in any case', () => {
    const value = 'dXNlcjpw' + 'YXNzd29yZDEy';
    expect(redact(`authorization: basic ${value}`).text).toBe(
      'authorization: basic [REDACTED:bearer]',
    );
    expect(redact(`BEARER ${value}`).text).toBe('BEARER [REDACTED:bearer]');
  });

  it('redacts bearer tokens', () => {
    const r = redact(`Authorization: Bearer ${rep('abcDEF123', 3)}`);
    expect(r.text).toBe('Authorization: Bearer [REDACTED:bearer]');
  });
});

describe('redact: assignments', () => {
  it.each([
    ['password=hunter2hunter2', 'password=[REDACTED:assignment]'],
    ['DB_PASSWORD: "s3cr3t-value"', 'DB_PASSWORD: "[REDACTED:assignment]"'],
    ["api_key = 'abcdef123456'", "api_key = '[REDACTED:assignment]'"],
    ['--token abcdef123456', '--token [REDACTED:assignment]'],
    ['CLIENT_SECRET=zzzzzzzz', 'CLIENT_SECRET=[REDACTED:assignment]'],
    ['DB_PASSWORD=x9(Kq!vT2m', 'DB_PASSWORD=[REDACTED:assignment]'],
    ['DB_PASSWORD=ab{cd}ef!', 'DB_PASSWORD=[REDACTED:assignment]'],
  ])('%s', (input, expected) => {
    expect(redact(input).text).toBe(expected);
  });

  it.each([
    'token = get_token()',
    'token = data[key]',
    'tokens: list[str]',
    'use basic authentication-headers',
    'password = os.environ["PW"]',
    'GITHUB_TOKEN Permissions',
    'token: ***',
    'api_key = None',
    'secret = self.secret',
    'def tokenize(text: str) -> list[str]:',
    'tokens_count = 12345678',
    'password=${{ secrets.PW }}',
  ])('leaves code and placeholders alone: %s', (input) => {
    expect(redact(input).text).toBe(input);
  });
});

describe('redact: long input', () => {
  it('stays fast on a long run of name characters', () => {
    const started = Date.now();
    redact('.'.repeat(10_000) + 'token'.repeat(2_000));
    expect(Date.now() - started).toBeLessThan(2_000);
  });
});

describe('redact: high entropy', () => {
  it('redacts a long random mixed-case token', () => {
    expect(redact(`value ${FAKE.random}`).text).toBe('value [REDACTED:high_entropy]');
  });

  it.each([
    ['git sha', '3d3c42e5aac5ba805825da76410c181273ba90b1'],
    ['sha256', 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855'],
    ['uuid', '4c871564-17da-492f-8370-80caa0ab46e1'],
    ['test name', 'test_count_lines_handles_trailing_newline'],
    ['wheel name', 'black-26.5.1-cp312-cp312-manylinux2014_x86_64'],
    ['ConstantName', 'LOW_STOCK_THRESHOLD_DEFAULT_VALUE'],
  ])('keeps %s', (_name, value) => {
    expect(redact(value).text).toBe(value);
  });

  it('entropy helpers behave', () => {
    expect(shannonEntropy('aaaa')).toBe(0);
    expect(shannonEntropy('abcd')).toBe(2);
    expect(looksRandom('short1A', 4)).toBe(false);
  });
});

describe('redact: known values', () => {
  it('removes exact input values even when they look harmless', () => {
    const r = redact('using key local-dev-key-1 now', { knownSecrets: ['local-dev-key-1', ''] });
    expect(r.text).toBe('using key [REDACTED:known_value] now');
    expect(r.total).toBe(1);
  });

  it('ignores values shorter than 4 characters', () => {
    expect(redact('a b c', { knownSecrets: ['b'] }).text).toBe('a b c');
  });
});

describe('redact: no false positives on the fixture corpus', () => {
  it('changes nothing in the 63 real failed logs', () => {
    for (const f of allFixtures) {
      const r = redact(f.log);
      expect(r.total, `${f.id}: ${JSON.stringify(r.counts)}`).toBe(0);
    }
  });
});
