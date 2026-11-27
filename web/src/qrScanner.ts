import jsQR from 'jsqr';

export interface QrScannerSession {
  stop: () => void;
}

/**
 * Starts the camera ONLY when explicitly requested by user tap.
 * Stops all media tracks immediately upon detection, close, or error.
 */
export async function startQrScanner(
  videoEl: HTMLVideoElement,
  onDecoded: (rawText: string) => void,
  onError: (message: string) => void
): Promise<QrScannerSession> {
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    onError('Camera scanning requires HTTPS or localhost in this browser. Enter the IP and 6-digit code manually.');
    return { stop: () => undefined };
  }

  let stream: MediaStream | null = null;
  let stopped = false;
  let rafId = 0;

  const stop = () => {
    stopped = true;
    if (rafId) cancelAnimationFrame(rafId);
    if (stream) {
      for (const track of stream.getTracks()) {
        track.stop();
      }
      stream = null;
    }
    videoEl.srcObject = null;
  };

  try {
    stream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: { ideal: 'environment' } },
      audio: false
    });
    if (stopped) {
      stop();
      return { stop };
    }

    videoEl.srcObject = stream;
    videoEl.setAttribute('playsinline', 'true');
    await videoEl.play();

    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d', { willReadFrequently: true });

    const tick = () => {
      if (stopped) return;
      if (videoEl.readyState >= HTMLMediaElement.HAVE_ENOUGH_DATA && ctx) {
        const w = videoEl.videoWidth;
        const h = videoEl.videoHeight;
        if (w > 0 && h > 0) {
          canvas.width = w;
          canvas.height = h;
          ctx.drawImage(videoEl, 0, 0, w, h);
          const imageData = ctx.getImageData(0, 0, w, h);
          const code = jsQR(imageData.data, w, h, { inversionAttempts: 'dontInvert' });
          if (code?.data) {
            stop();
            onDecoded(code.data);
            return;
          }
        }
      }
      rafId = requestAnimationFrame(tick);
    };

    rafId = requestAnimationFrame(tick);
  } catch (err) {
    stop();
    const msg =
      err instanceof Error && err.name === 'NotAllowedError'
        ? 'Camera permission denied. Enter the sender LAN IP and 6-digit code manually.'
        : 'Could not open camera on this device. Enter the sender LAN IP and 6-digit code manually.';
    onError(msg);
  }

  return { stop };
}
