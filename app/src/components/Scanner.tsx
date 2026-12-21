import { useEffect, useRef, useState, type FormEvent } from 'react';
import { db } from '../lib/db';
import { go } from '../lib/router';

// BarcodeDetector is not in the TS DOM lib yet.
interface DetectedBarcode {
  rawValue: string;
}
interface BarcodeDetectorLike {
  detect(source: CanvasImageSource): Promise<DetectedBarcode[]>;
}
declare global {
  interface Window {
    BarcodeDetector?: {
      new (opts?: { formats: string[] }): BarcodeDetectorLike;
      getSupportedFormats(): Promise<string[]>;
    };
  }
}

const WANTED = ['ean_13', 'ean_8', 'upc_a', 'upc_e', 'code_128', 'code_39', 'qr_code'];

export async function lookup(code: string) {
  const c = code.trim();
  const byBarcode = await db.items.where('barcode').equals(c).filter((i) => !i.deleted_at).first();
  if (byBarcode) return byBarcode;
  return db.items.where('sku').equals(c.toUpperCase()).filter((i) => !i.deleted_at).first();
}

export default function Scanner() {
  const video = useRef<HTMLVideoElement>(null);
  const [engine, setEngine] = useState<'native' | 'zxing' | 'none' | null>(null);
  const [camError, setCamError] = useState<string | null>(null);
  const [notFound, setNotFound] = useState<string | null>(null);
  const [manual, setManual] = useState('');
  const handled = useRef(false);

  async function handle(code: string) {
    if (!code || handled.current) return;
    handled.current = true;
    navigator.vibrate?.(60);
    const item = await lookup(code);
    if (item) {
      window.location.replace(`#/item/${item.id}`);
    } else {
      setNotFound(code.trim());
    }
  }

  useEffect(() => {
    let stopped = false;
    let stream: MediaStream | null = null;
    let timer: ReturnType<typeof setInterval> | null = null;
    let zxingControls: { stop(): void } | null = null;

    async function start() {
      const el = video.current!;
      if (!navigator.mediaDevices?.getUserMedia) {
        setEngine('none');
        setCamError('Camera is not available here (it needs HTTPS). Type the code below.');
        return;
      }

      const native = window.BarcodeDetector;
      let formats: string[] = [];
      if (native) {
        try {
          formats = (await native.getSupportedFormats()).filter((f) => WANTED.includes(f));
        } catch {
          formats = [];
        }
      }

      try {
        if (native && formats.length) {
          stream = await navigator.mediaDevices.getUserMedia({
            video: { facingMode: { ideal: 'environment' } },
            audio: false,
          });
          if (stopped) return;
          el.srcObject = stream;
          await el.play();
          setEngine('native');
          const detector = new native({ formats });
          timer = setInterval(async () => {
            if (el.readyState < 2 || handled.current) return;
            try {
              const found = await detector.detect(el);
              if (found[0]?.rawValue) void handle(found[0].rawValue);
            } catch {
              /* frame not ready */
            }
          }, 200);
        } else {
          const { BrowserMultiFormatReader } = await import('@zxing/browser');
          if (stopped) return;
          const reader = new BrowserMultiFormatReader();
          setEngine('zxing');
          zxingControls = await reader.decodeFromConstraints(
            { video: { facingMode: { ideal: 'environment' } } },
            el,
            (result) => {
              if (result) void handle(result.getText());
            },
          );
          if (stopped) zxingControls.stop();
        }
      } catch (e) {
        setEngine('none');
        setCamError(
          e instanceof DOMException && e.name === 'NotAllowedError'
            ? 'Camera permission was denied. Type the code below.'
            : 'Could not start the camera. Type the code below.',
        );
      }
    }

    void start();
    return () => {
      stopped = true;
      if (timer) clearInterval(timer);
      zxingControls?.stop();
      stream?.getTracks().forEach((t) => t.stop());
    };
  }, []);

  function submitManual(e: FormEvent) {
    e.preventDefault();
    handled.current = false;
    void handle(manual);
  }

  return (
    <section className="scanner">
      <div className="card">
        <div className="detail-head">
          <button className="btn ghost" onClick={() => go('/')}>
            ← Items
          </button>
          <span className="muted small">
            {engine === 'native' ? 'Scanner: built-in' : engine === 'zxing' ? 'Scanner: ZXing' : ''}
          </span>
        </div>
        <div className="viewfinder">
          <video ref={video} playsInline muted />
          {!camError && <div className="reticle" />}
          {camError && <p className="cam-error">{camError}</p>}
        </div>

        {notFound ? (
          <div className="notfound">
            <p>
              No item with code <strong>{notFound}</strong>.
            </p>
            <div className="actions">
              <button
                className="btn"
                onClick={() => {
                  setNotFound(null);
                  handled.current = false;
                }}
              >
                Scan again
              </button>
              <button
                className="btn primary"
                onClick={() => window.location.replace(`#/new?barcode=${encodeURIComponent(notFound)}`)}
              >
                Create item
              </button>
            </div>
          </div>
        ) : (
          <form className="manual" onSubmit={submitManual}>
            <input
              value={manual}
              onChange={(e) => setManual(e.target.value)}
              placeholder="Or type barcode / SKU"
              inputMode="text"
              aria-label="Barcode or SKU"
            />
            <button className="btn primary" disabled={!manual.trim()}>
              Find
            </button>
          </form>
        )}
      </div>
    </section>
  );
}
