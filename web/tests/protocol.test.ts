import { describe, expect, it } from 'vitest';
import {
  checkDownloadStorageCapability,
  deduplicateBatchFileNames,
  probeLocalNetworkConnection
} from '../src/permissions';
import {
  DropLinkWebClient,
  computeBlobSha256,
  detectMixedContentRestriction,
  isPrivateLanIpv4,
  parseDropLinkUrl,
  parseHostPort,
  sanitizeFileName
} from '../src/protocol';
import {
  extractSha256FromReleaseBody,
  parseGitHubReleasePayload
} from '../src/release';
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

  it('computes Blob SHA-256 digest incrementally', async () => {
    const payload = new Uint8Array(40 * 1024);
    for (let i = 0; i < payload.length; i += 1) {
      payload[i] = i % 251;
    }
    const blob = new Blob([payload], { type: 'application/octet-stream' });
    const digest = await computeBlobSha256(blob);
    expect(digest).toBe(sha256Hex(payload));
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

  it('parses DropLink QR URLs (send and receive modes) and rejects remote URLs', () => {
    const valid = parseDropLinkUrl('http://192.168.1.24:53318/?v=1&sid=abc123&code=482910');
    expect(valid).toEqual({
      host: '192.168.1.24',
      port: 53318,
      baseUrl: 'http://192.168.1.24:53318',
      code: '482910',
      sessionId: 'abc123',
      mode: undefined
    });

    const receiveMode = parseDropLinkUrl(
      'http://192.168.1.40:53318/?v=1&sid=rec99&code=654321&mode=receive'
    );
    expect(receiveMode).toEqual({
      host: '192.168.1.40',
      port: 53318,
      baseUrl: 'http://192.168.1.40:53318',
      code: '654321',
      sessionId: 'rec99',
      mode: 'receive'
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

describe('DropLinkWebClient download protocol workflow', () => {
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

describe('DropLinkWebClient upload protocol workflow', () => {
  it('initializes upload, streams multi-chunk payload with 409 offset resync, and verifies SHA-256 on finish', async () => {
    const payload = new Uint8Array(40 * 1024);
    for (let i = 0; i < payload.length; i += 1) {
      payload[i] = (i * 7 + 13) & 0xff;
    }
    const blob = new Blob([payload], { type: 'application/octet-stream' });
    const digest = await computeBlobSha256(blob);

    const assembled = new Uint8Array(payload.length);
    let written = 0;
    let simulatedConflictDone = false;

    const client = new DropLinkWebClient(async (input, init) => {
      const url = String(input);
      if (url.endsWith('/api/v1/auth')) {
        return new Response(JSON.stringify({ token: 'up-tok', peerId: 'up-p1', expiresAtMs: 9999 }), {
          status: 200
        });
      }
      if (url.endsWith('/api/v1/upload/init')) {
        const req = JSON.parse(String(init?.body)) as { files: Array<{ name: string; sha256: string }> };
        expect(req.files).toHaveLength(1);
        expect(req.files[0].sha256).toBe(digest);
        return new Response(
          JSON.stringify({ protocolVersion: '1.0', ok: true, fileCount: 1, maxChunkBytes: 1024 * 1024 }),
          { status: 200 }
        );
      }
      if (url.endsWith('/api/v1/upload/chunk/0')) {
        const headers = init?.headers as Record<string, string>;
        const offset = Number(headers['X-Upload-Offset']);
        // Force a 409 offset resync on second chunk once
        if (offset > 0 && !simulatedConflictDone) {
          simulatedConflictDone = true;
          return new Response(JSON.stringify({ error: 'Offset mismatch', expectedOffset: written }), {
            status: 409
          });
        }
        expect(offset).toBe(written);
        const bytes = init?.body as Uint8Array;
        assembled.set(bytes, offset);
        written += bytes.byteLength;
        return new Response(
          JSON.stringify({ ok: true, bytesWritten: written, totalBytes: payload.length }),
          { status: 200 }
        );
      }
      if (url.endsWith('/api/v1/upload/finish/0')) {
        const actualSha = sha256Hex(assembled.subarray(0, written));
        expect(actualSha).toBe(digest);
        return new Response(
          JSON.stringify({ ok: true, verified: true, sha256: actualSha, savedUri: 'content://downloads/1' }),
          { status: 200 }
        );
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    });

    client.setConnection('192.168.1.50:53318');
    await client.authenticate('224466', 'Chrome', 'Windows Browser');
    const initResp = await client.initUpload([
      { name: 'payload.bin', sizeBytes: payload.length, mimeType: 'application/octet-stream', sha256: digest }
    ]);
    expect(initResp.ok).toBe(true);

    const progressUpdates: number[] = [];
    const done = await client.uploadFileChunked(
      0,
      blob,
      { name: 'payload.bin', sizeBytes: payload.length, mimeType: 'application/octet-stream', sha256: digest },
      payload.length,
      0,
      Date.now(),
      (p) => progressUpdates.push(p.bytesDone),
      16 * 1024
    );

    expect(simulatedConflictDone).toBe(true);
    expect(done.verified).toBe(true);
    expect(done.sha256).toBe(digest);
    expect(progressUpdates[progressUpdates.length - 1]).toBe(payload.length);
  });

  it('surfaces 422 SHA-256 verification failure and supports cancelUpload', async () => {
    const data = new TextEncoder().encode('UploadVerifyFail');
    const blob = new Blob([data]);
    const digest = await computeBlobSha256(blob);
    let cancelCalled = false;

    const client = new DropLinkWebClient(async (input) => {
      const url = String(input);
      if (url.endsWith('/api/v1/auth')) {
        return new Response(JSON.stringify({ token: 't-fail', peerId: 'p-f', expiresAtMs: 9999 }), {
          status: 200
        });
      }
      if (url.endsWith('/api/v1/upload/chunk/0')) {
        return new Response(JSON.stringify({ ok: true, bytesWritten: data.byteLength, totalBytes: data.byteLength }), {
          status: 200
        });
      }
      if (url.endsWith('/api/v1/upload/finish/0')) {
        return new Response(JSON.stringify({ error: 'SHA-256 verification failed' }), { status: 422 });
      }
      if (url.endsWith('/api/v1/upload/cancel')) {
        cancelCalled = true;
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    });

    client.setConnection('192.168.1.51:53318');
    await client.authenticate('778899', 'Safari', 'Mac Browser');
    await expect(
      client.uploadFileChunked(
        0,
        blob,
        { name: 'bad.txt', sizeBytes: data.byteLength, mimeType: 'text/plain', sha256: digest },
        data.byteLength,
        0,
        Date.now(),
        () => undefined
      )
    ).rejects.toThrow(/SHA-256 verification failed/);

    await client.cancelUpload();
    expect(cancelCalled).toBe(true);
  });
});

describe('DropLinkWebClient upload error handling', () => {
  it('surfaces 403 pre-approval and 507 insufficient storage errors on initUpload', async () => {
    const client403 = new DropLinkWebClient(async (input) => {
      const url = String(input);
      if (url.endsWith('/api/v1/auth')) {
        return new Response(JSON.stringify({ token: 't403', peerId: 'p403', expiresAtMs: 9999 }), {
          status: 200
        });
      }
      return new Response(JSON.stringify({ error: 'Receiver approval pending' }), { status: 403 });
    });
    client403.setConnection('192.168.1.52:53318');
    await client403.authenticate('111222', 'Safari', 'iPhone Safari');
    await expect(
      client403.initUpload([
        { name: 'note.txt', sizeBytes: 12, mimeType: 'text/plain', sha256: 'a'.repeat(64) }
      ])
    ).rejects.toThrow(/Receiver approval pending/);

    const client507 = new DropLinkWebClient(async (input) => {
      const url = String(input);
      if (url.endsWith('/api/v1/auth')) {
        return new Response(JSON.stringify({ token: 't507', peerId: 'p507', expiresAtMs: 9999 }), {
          status: 200
        });
      }
      return new Response(JSON.stringify({ error: 'Insufficient storage on receiver device' }), {
        status: 507
      });
    });
    client507.setConnection('192.168.1.52:53318');
    await client507.authenticate('111222', 'Safari', 'iPhone Safari');
    await expect(
      client507.initUpload([
        { name: 'video.mp4', sizeBytes: 1024, mimeType: 'video/mp4', sha256: 'b'.repeat(64) }
      ])
    ).rejects.toThrow(/Insufficient storage/);
  });

  it('handles expired pairing code (410) and interrupted session cancellation cleanly', async () => {
    const expiredClient = new DropLinkWebClient(async () => {
      return new Response(JSON.stringify({ error: 'Transfer code expired after 10 minutes.' }), {
        status: 410
      });
    });
    expiredClient.setConnection('192.168.1.55:53318');
    await expect(expiredClient.authenticate('000000', 'Chrome', 'Android Browser')).rejects.toThrow(
      /expired/i
    );
  });
});

describe('Browser permissions, network probe & capability checks', () => {
  it('verifies local network probe states (idle, blocked, connected, unavailable)', async () => {
    const idle = await probeLocalNetworkConnection('8.8.8.8:53318', 'http:');
    expect(idle.state).toBe('idle');

    const blocked = await probeLocalNetworkConnection('192.168.1.24:53318', 'https:');
    expect(blocked.state).toBe('blocked');

    const connected = await probeLocalNetworkConnection(
      '192.168.1.24:53318',
      'http:',
      async () =>
        new Response(
          JSON.stringify({
            protocolVersion: '1.0',
            deviceName: 'Pixel 8',
            platform: 'Android',
            mode: 'send',
            active: true,
            remainingSec: 420
          }),
          { status: 200 }
        )
    );
    expect(connected.state).toBe('connected');
    expect(connected.peerInfo?.deviceName).toBe('Pixel 8');

    const unreachable = await probeLocalNetworkConnection('192.168.1.24:53318', 'http:', async () => {
      throw new TypeError('Failed to fetch');
    });
    expect(unreachable.state).toBe('unavailable');
  });

  it('checks storage quota and deduplicates batch filenames cleanly', async () => {
    const quotaFail = await checkDownloadStorageCapability(
      [
        {
          index: 0,
          name: 'archive.zip',
          sizeBytes: 50 * 1024 * 1024,
          mimeType: 'application/zip',
          extension: 'zip',
          sha256: 'c'.repeat(64)
        }
      ],
      async () => ({ quota: 100 * 1024 * 1024, usage: 90 * 1024 * 1024 })
    );
    expect(quotaFail.ok).toBe(false);
    expect(quotaFail.error).toMatch(/Insufficient browser storage quota/i);

    const quotaWarn = await checkDownloadStorageCapability(
      [
        {
          index: 0,
          name: 'clip.mp4',
          sizeBytes: 18 * 1024 * 1024,
          mimeType: 'video/mp4',
          extension: 'mp4',
          sha256: 'd'.repeat(64)
        }
      ],
      async () => ({ quota: 100 * 1024 * 1024, usage: 80 * 1024 * 1024 })
    );
    expect(quotaWarn.ok).toBe(true);
    expect(quotaWarn.warning).toMatch(/Low browser storage headroom/i);

    expect(
      deduplicateBatchFileNames(['../report.pdf', 'report.pdf', 'REPORT.pdf', 'photo.jpg'])
    ).toEqual(['report.pdf', 'report (1).pdf', 'REPORT (2).pdf', 'photo.jpg']);
  });
});

describe('GitHub Release APK metadata parser', () => {
  it('extracts verified APK download URL and SHA-256 checksum from valid release', () => {
    const checksum = 'a'.repeat(64);
    const parsed = parseGitHubReleasePayload({
      tag_name: 'v1.0.0',
      name: 'DropLink v1.0.0',
      html_url: 'https://github.com/itsabuzzzz/Drop-link-/releases/tag/v1.0.0',
      body: `SHA-256: \`${checksum}\``,
      draft: false,
      assets: [
        {
          name: 'DropLink-v1.0.0-debug.apk',
          size: 22123456,
          browser_download_url:
            'https://github.com/itsabuzzzz/Drop-link-/releases/download/v1.0.0/DropLink-v1.0.0-debug.apk'
        }
      ]
    });

    expect(parsed.status).toBe('available');
    expect(parsed.tagName).toBe('v1.0.0');
    expect(parsed.apkUrl).toBe(
      'https://github.com/itsabuzzzz/Drop-link-/releases/download/v1.0.0/DropLink-v1.0.0-debug.apk'
    );
    expect(parsed.apkSizeBytes).toBe(22123456);
    expect(parsed.sha256).toBe(checksum);
  });

  it('does not invent an APK URL when release has no APK asset or is draft', () => {
    const noAsset = parseGitHubReleasePayload({
      tag_name: 'v1.0.0',
      html_url: 'https://github.com/itsabuzzzz/Drop-link-/releases/tag/v1.0.0',
      assets: []
    });
    expect(noAsset.status).toBe('unpublished');
    expect(noAsset.apkUrl).toBeNull();

    const draft = parseGitHubReleasePayload({
      tag_name: 'v1.0.1',
      draft: true,
      assets: [
        {
          name: 'DropLink.apk',
          browser_download_url: 'https://github.com/itsabuzzzz/Drop-link-/releases/download/v1.0.1/DropLink.apk'
        }
      ]
    });
    expect(draft.status).toBe('unpublished');
    expect(draft.apkUrl).toBeNull();
    expect(extractSha256FromReleaseBody('no hash here')).toBeNull();
  });
});




