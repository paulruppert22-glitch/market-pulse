import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

export const OCR_TIMEOUT_MS = 60000;

// Tests can replace the OCR engine. The default uses tesseract.js (WASM) with local language data.
let recognizerOverride = null;

export function setOcrRecognizer(fn) {
  recognizerOverride = typeof fn === 'function' ? fn : null;
}

let cachedLangPath = null;

function resolveLangPath() {
  if (cachedLangPath !== null) return cachedLangPath;
  try {
    const data = require('@tesseract.js-data/eng');
    const langPath = typeof data?.langPath === 'string' ? data.langPath : '';
    cachedLangPath = langPath && fs.existsSync(path.join(langPath, 'eng.traineddata.gz')) ? langPath : '';
  } catch {
    cachedLangPath = '';
  }
  return cachedLangPath;
}

async function runTesseract(buffer) {
  // The screenshot is written to a private temp file, read there, and always deleted in finally.
  const tempFile = path.join(
    os.tmpdir(),
    `mp-portfolio-${process.pid}-${crypto.randomBytes(8).toString('hex')}.img`
  );
  let worker = null;
  try {
    fs.writeFileSync(tempFile, buffer, { mode: 0o600 });
    const tesseract = await import('tesseract.js');
    const options = { cacheMethod: 'none' };
    const langPath = resolveLangPath();
    if (langPath) options.langPath = langPath;
    worker = await tesseract.createWorker('eng', 1, options);
    const result = await worker.recognize(tempFile);
    return String(result?.data?.text || '');
  } finally {
    if (worker) {
      try {
        await worker.terminate();
      } catch {
        // The worker is already gone.
      }
    }
    try {
      fs.unlinkSync(tempFile);
    } catch {
      // The temp file is already removed.
    }
  }
}

/**
 * Returns the text read from a PNG/JPG image buffer.
 * Throws an Error with a clear message when OCR fails or takes too long.
 */
export async function recognizeImageText(buffer) {
  let timer = null;
  try {
    if (recognizerOverride) {
      return String((await recognizerOverride(buffer)) || '');
    }
    return await Promise.race([
      runTesseract(buffer),
      new Promise((_, reject) => {
        timer = setTimeout(() => {
          const err = new Error('Reading the screenshot took too long. Try again or enter the holdings by hand.');
          err.status = 504;
          reject(err);
        }, OCR_TIMEOUT_MS);
        if (typeof timer.unref === 'function') timer.unref();
      }),
    ]);
  } catch (err) {
    const timedOut = err && err.status === 504;
    const wrapped = new Error(
      timedOut
        ? err.message
        : 'The screenshot could not be read right now. Try again or enter the holdings by hand.'
    );
    wrapped.status = timedOut ? 504 : 502;
    throw wrapped;
  } finally {
    if (timer) clearTimeout(timer);
  }
}
