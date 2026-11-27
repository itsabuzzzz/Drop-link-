import { describe, expect, it } from 'vitest';
import {
  DropLinkWebClient,
  detectMixedContentRestriction,
  isPrivateLanIpv4,
  parseDropLinkUrl,
  parseHostPort,
  sanitizeFileName
} from '../src/protocol';
import { Sha256, sha256Hex } from '../src/sha256';

describe('Sha256 pure-TS incremental implementation', () => {
  it('matches known SHA-256 test vectors across chunk boundaries', () => {
    expect(sha256Hex(new Uint8Array(0))).toBe(
      'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855'
    );

    const enc = new TextEncoder();
    const hasher = new Sha256();
    hasher.update(enc.encode('abc'));
    expect(hasher.digestHex()).toBe(
      'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad'
    );

    // Multi-chunk 200-byte payload
    const payload = enc.encode('DropLink-Local-WiFi-'.repeat(10));
    const single = sha256Hex(payload);
    const inc = new Sha256();
    for (let i = 0; i < payload.length; i += 17) {
      inc.update(payload.subarray(i, Math.min(payload.length, i + 17)));
    }
    expect(inc.digestHex()).toBe(single);
  });
});

describe('Local-only network and URL validators', () => {
  it('strictly accepts RFC1918 and link-local IPv4 and rejects remote targets', () => {
    expect(isPrivateLanIpv4('192.168.1.42')).toBe(true);
    expect(isPrivateLanIpv4('10.0.0.9')).toBe(true);
    expect(isPrivateLanIpv4('172.16.0.1')).toBe(true);
    expect(isPrivateLanIpv4('172.31.255.254')).toBe(true);
    expect(isPrivateLanIpv4('169.254.10.2')).toBe(true);
    expect(isPrivateLanIpv4('127.0.0.1')).toBe(true);

    expect(isPrivateLanIpv4('8.8.8.8')).toBe(false);
    expect(isPrivateLanIpv4('172.32.0.1')).toBe(false);
    expect(isPrivateLanIpv4('relay.example.com')).toBe(false);
    expect(isPrivateLanIpv4('192.168.1.999')).toBe(false);
  });

  it('parses DropLink QR URLs and rejects remote URLs', () => {
    const valid = parseDropLinkUrl('http://192.168.1.24:53318/?v=1&sid=abc123&code=482910');
    expect(valid).toEqual({
      host: '192.168.1.24',
      port: 53318,
      baseUrl: 'http://192.168.1.24:53318',
      code: '482910',
      sessionId: 'abc123'
    });

    expect(parseDropLinkUrl('https://evil.example.com/?code=123456')).toBeNull();
    expect(parseHostPort('10.42.0.1:53318')?.baseUrl).toBe('http://10.42.0.1:53318');
    expect(parseHostPort('1.1.1.1:53318')).toBeNull();
  });

  it('detects HTTPS->HTTP mixed content restriction accurately', () => {
    expect(detectMixedContentRestriction('https:', 'http://192.168.1.24:53318').blocked).toBe(true);
    expect(detectMixedContentRestriction('http:', 'http://192.168.1.24:53318').blocked).toBe(false);
  });

  it('sanitizes filenames against path traversal', () => {
    expect(sanitizeFileName('../../secret/report:2026?.pdf')).toBe('report_2026_.pdf');
  });
});

describe('DropLinkWebClient protocol workflow', () => {
  it('verifies auth, approval polling, streaming download, and SHA-256 verification', async () => {
    const fileBytes = new TextEncoder().encode('Hello DropLink Local Wi-Fi!');
    const expectedHash = sha256Hex(fileBytes);

    const mockFetch: typeof fetch = async (input, init) => {
      const url = String(input);
      if (url.endsWith('/api/v1/auth')) {
        return new Response(
          JSON.stringify({ protocolVersion: '1.0', token: 'tok-xyz', peerId: 'peer-1', expiresAtMs: 99999999 }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (url.endsWith('/api/v1/session')) {
        expect((init?.headers as Record<string, string>)?.Authorization).toBe('Bearer tok-xyz');
        return new Response(
          JSON.stringify({
            protocolVersion: '1.0',
            status: 'approved',
            approved: true,
            deviceName: 'Pixel 8',
            files: [
              {
                index: 0,
                name: 'hello.txt',
                sizeBytes: fileBytes.byteLength,
                mimeType: 'text/plain',
                extension: 'txt',
                sha256: expectedHash
              }
            ]
          }),
          { status: 200 }
        );
      }
      if (url.endsWith('/api/v1/file/0')) {
        return new Response(fileBytes, {
          status: 200,
          headers: { 'X-File-SHA256': expectedHash }
        });
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    };

    const client = new DropLinkWebClient(mockFetch);
    client.setConnection('192.168.1.24:53318');
    await client.authenticate('123456', 'Safari', 'iPhone Safari');
    const session = await client.pollSession();
    expect(session.approved).toBe(true);
    expect(session.files).toHaveLength(1);

    const result = await client.downloadFile(
      session.files[0],
      fileBytes.byteLength,
      0,
      Date.now(),
      () => undefined
    );
    expect(result.sha256Verified).toBe(true);
    expect(result.computedSha256).toBe(expectedHash);
  });

  it('rejects file when SHA-256 mismatches', async () => {
    const fileBytes = new TextEncoder().encode('Corrupted bytes');
    const client = new DropLinkWebClient(async (input) => {
      const url = String(input);
      if (url.endsWith('/api/v1/auth')) {
        return new Response(JSON.stringify({ token: 'tok', peerId: 'p1', expiresAtMs: 1000 }), { status: 200 });
      }
      return new Response(fileBytes, { status: 200 });
    });

    client.setConnection('192.168.1.24:53318');
    await client.authenticate('654321', 'Web', 'Browser');

    await expect(
      client.downloadFile(
        {
          index: 0,
          name: 'bad.bin',
          sizeBytes: fileBytes.byteLength,
          mimeType: 'application/octet-stream',
          extension: 'bin',
          sha256: '0000000000000000000000000000000000000000000000000000000000000000'
        },
        fileBytes.byteLength,
        0,
        Date.now(),
        () => undefined
      )
    ).rejects.toThrow(/SHA-256/);
  });

  it('resumes truncated download using HTTP Range and verifies full SHA-256', async () => {
    const fullBytes = new TextEncoder().encode('FirstHalf-SecondHalf-Verified!');
    const fullHash = sha256Hex(fullBytes);
    const split = 10;

    const client = new DropLinkWebClient(async (input, init) => {
      const url = String(input);
      if (url.endsWith('/api/v1/info')) {
        return new Response(
          JSON.stringify({
            protocolVersion: '1.0',
            deviceName: 'Pixel 9',
            platform: 'Android',
            mode: 'send',
            active: true,
            remainingSec: 500
          }),
          { status: 200 }
        );
      }
      if (url.endsWith('/api/v1/auth')) {
        return new Response(JSON.stringify({ token: 'tok2', peerId: 'p2', expiresAtMs: 2000 }), { status: 200 });
      }
      const range = (init?.headers as Record<string, string>)?.Range;
      if (!range) {
        return new Response(fullBytes.subarray(0, split), { status: 200 });
      }
      expect(range).toBe(`bytes=${split}-`);
      return new Response(fullBytes.subarray(split), { status: 206 });
    });

    client.setConnection('192.168.1.30:53318');
    const info = await client.getInfo();
    expect(info.deviceName).toBe('Pixel 9');
    await client.authenticate('112233', 'Mac', 'Mac Browser');

    const res = await client.downloadFile(
      {
        index: 0,
        name: 'resumed.txt',
        sizeBytes: fullBytes.byteLength,
        mimeType: 'text/plain',
        extension: 'txt',
        sha256: fullHash
      },
      fullBytes.byteLength,
      0,
      Date.now(),
      () => undefined
    );
    expect(res.sha256Verified).toBe(true);
    expect(res.computedSha256).toBe(fullHash);
  });

  it('rejects oversized files (>250 MB) when File System Access streaming is unavailable', async () => {
    const client = new DropLinkWebClient(async (input) => {
      if (String(input).endsWith('/api/v1/auth')) {
        return new Response(JSON.stringify({ token: 'tok3', peerId: 'p3', expiresAtMs: 3000 }), { status: 200 });
      }
      return new Response('', { status: 200 });
    });

    client.setConnection('10.0.0.12:53318');
    await client.authenticate('998877', 'Safari', 'iPhone Safari');

    await expect(
      client.downloadFile(
        {
          index: 0,
          name: 'huge.zip',
          sizeBytes: 300 * 1024 * 1024,
          mimeType: 'application/zip',
          extension: 'zip',
          sha256: 'abcd'
        },
        300 * 1024 * 1024,
        0,
        Date.now(),
        () => undefined
      )
    ).rejects.toThrow(/in-memory limit/i);
  });
});

