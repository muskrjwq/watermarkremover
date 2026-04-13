import React, { useEffect, useMemo, useRef, useState } from 'react'

const clamp = (value, min, max) => Math.min(max, Math.max(min, value))
const EXPECTED_PROGRESS_DURATION_MS = 60000
const SLOWDOWN_PROGRESS = 60
const TARGET_PROGRESS_AT_EXPECTED_TIME = 90
const FAST_FINISH_STEP_MS = 35

const cardStyle = {
  background: '#ffffff',
  border: '1px solid #d9e2ec',
  borderRadius: '20px',
  padding: '20px',
  boxShadow: '0 16px 40px rgba(15, 23, 42, 0.08)'
}

const buttonBaseStyle = {
  border: 'none',
  borderRadius: '999px',
  padding: '12px 18px',
  fontSize: '14px',
  fontWeight: 600,
  cursor: 'pointer',
  transition: 'transform 0.15s ease, opacity 0.15s ease'
}

const normalizeRect = (start, end) => {
  if (!start || !end) return null
  const x = Math.min(start.x, end.x)
  const y = Math.min(start.y, end.y)
  const width = Math.max(1, Math.abs(end.x - start.x))
  const height = Math.max(1, Math.abs(end.y - start.y))
  return { x, y, width, height }
}

const sampleBorderAverage = (ctx, x, y, width, height, canvasWidth, canvasHeight) => {
  const pixels = [];
  const addData = (imageData) => {
    const data = imageData.data;
    for (let i = 0; i < data.length; i += 4) {
      pixels.push([data[i], data[i + 1], data[i + 2], data[i + 3]]);
    }
  };

  if (y > 0) {
    addData(ctx.getImageData(x, y - 1, width, 1));
  }
  if (y + height < canvasHeight) {
    addData(ctx.getImageData(x, y + height, width, 1));
  }
  if (x > 0) {
    addData(ctx.getImageData(x - 1, y, 1, height));
  }
  if (x + width < canvasWidth) {
    addData(ctx.getImageData(x + width, y, 1, height));
  }

  if (!pixels.length) {
    return [200, 200, 200, 255];
  }

  const avg = pixels.reduce(
    (acc, pixel) => {
      acc[0] += pixel[0];
      acc[1] += pixel[1];
      acc[2] += pixel[2];
      acc[3] += pixel[3];
      return acc;
    },
    [0, 0, 0, 0]
  );

  return [
    Math.round(avg[0] / pixels.length),
    Math.round(avg[1] / pixels.length),
    Math.round(avg[2] / pixels.length),
    Math.round(avg[3] / pixels.length),
  ];
};

const getRegionAverage = (ctx, x, y, width, height) => {
  const imageData = ctx.getImageData(x, y, width, height);
  const data = imageData.data;
  let r = 0;
  let g = 0;
  let b = 0;
  let a = 0;
  const total = width * height;

  for (let i = 0; i < data.length; i += 4) {
    r += data[i];
    g += data[i + 1];
    b += data[i + 2];
    a += data[i + 3];
  }

  return [
    Math.round(r / total),
    Math.round(g / total),
    Math.round(b / total),
    Math.round(a / total),
  ];
};

const distanceSquared = (colorA, colorB) => {
  return (
    (colorA[0] - colorB[0]) ** 2 +
    (colorA[1] - colorB[1]) ** 2 +
    (colorA[2] - colorB[2]) ** 2 +
    (colorA[3] - colorB[3]) ** 2
  );
};

const rectsOverlap = (a, b) => {
  return a.x < b.x + b.width && a.x + a.width > b.x && a.y < b.y + b.height && a.y + a.height > b.y;
};

const findBestPatch = (ctx, sx, sy, sWidth, sHeight, naturalWidth, naturalHeight) => {
  const selectionRect = { x: sx, y: sy, width: sWidth, height: sHeight };
  const borderTarget = sampleBorderAverage(ctx, sx, sy, sWidth, sHeight, naturalWidth, naturalHeight);
  const selectionAverage = getRegionAverage(ctx, sx, sy, sWidth, sHeight);

  const step = Math.max(12, Math.floor(Math.min(sWidth, sHeight) / 3));
  const candidates = [];

  for (let y = 0; y <= naturalHeight - sHeight; y += step) {
    for (let x = 0; x <= naturalWidth - sWidth; x += step) {
      const candidateRect = { x, y, width: sWidth, height: sHeight };
      if (rectsOverlap(selectionRect, candidateRect)) continue;

      const patchBorderAverage = sampleBorderAverage(ctx, x, y, sWidth, sHeight, naturalWidth, naturalHeight);
      const patchAverage = getRegionAverage(ctx, x, y, sWidth, sHeight);
      const borderScore = distanceSquared(borderTarget, patchBorderAverage);
      const regionScore = distanceSquared(selectionAverage, patchAverage);
      const score = borderScore * 2 + regionScore;

      candidates.push({ x, y, score });
    }
  }

  if (!candidates.length) return null;

  candidates.sort((a, b) => a.score - b.score);
  return candidates[0];
};

const applyBlurToArea = (ctx, x, y, width, height, radius = 4) => {
  const tempCanvas = document.createElement('canvas');
  tempCanvas.width = width;
  tempCanvas.height = height;
  const tempCtx = tempCanvas.getContext('2d');
  if (!tempCtx) return;

  const imageData = ctx.getImageData(x, y, width, height);
  tempCtx.putImageData(imageData, 0, 0);
  tempCtx.filter = `blur(${radius}px)`;
  tempCtx.drawImage(tempCanvas, 0, 0);
  ctx.drawImage(tempCanvas, 0, 0, width, height, x, y, width, height);
};

const removeWatermarkLocal = (image, selection) => {
  if (!image || !selection) return null;

  const naturalWidth = image.naturalWidth;
  const naturalHeight = image.naturalHeight;
  const displayedWidth = image.clientWidth;
  const displayedHeight = image.clientHeight;
  if (!naturalWidth || !naturalHeight || !displayedWidth || !displayedHeight) return null;

  const scaleX = naturalWidth / displayedWidth;
  const scaleY = naturalHeight / displayedHeight;
  const sx = Math.max(0, Math.min(naturalWidth, Math.round(selection.x * scaleX)));
  const sy = Math.max(0, Math.min(naturalHeight, Math.round(selection.y * scaleY)));
  const sWidth = Math.max(1, Math.min(naturalWidth - sx, Math.round(selection.width * scaleX)));
  const sHeight = Math.max(1, Math.min(naturalHeight - sy, Math.round(selection.height * scaleY)));

  const canvas = document.createElement('canvas');
  canvas.width = naturalWidth;
  canvas.height = naturalHeight;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  ctx.drawImage(image, 0, 0, naturalWidth, naturalHeight);

  const patch = findBestPatch(ctx, sx, sy, sWidth, sHeight, naturalWidth, naturalHeight);
  if (patch) {
    ctx.clearRect(sx, sy, sWidth, sHeight);
    ctx.drawImage(canvas, patch.x, patch.y, sWidth, sHeight, sx, sy, sWidth, sHeight);
    applyBlurToArea(ctx, sx, sy, sWidth, sHeight, 2);
  } else {
    const [r, g, b, a] = sampleBorderAverage(ctx, sx, sy, sWidth, sHeight, displayedWidth, displayedHeight);
    ctx.fillStyle = `rgba(${r}, ${g}, ${b}, ${a / 255})`;
    ctx.fillRect(sx, sy, sWidth, sHeight);
    applyBlurToArea(ctx, sx, sy, sWidth, sHeight, 3);
  }

  return canvas.toDataURL('image/png');
};

const getSimulatedProgress = (elapsedMs) => {
  const ratio = Math.max(0, elapsedMs / EXPECTED_PROGRESS_DURATION_MS);

  if (ratio <= 2 / 3) {
    return Math.round(6 + ratio / (2 / 3) * (SLOWDOWN_PROGRESS - 6));
  }

  if (ratio <= 1) {
    return Math.round(
      SLOWDOWN_PROGRESS +
        ((ratio - 2 / 3) / (1 / 3)) * (TARGET_PROGRESS_AT_EXPECTED_TIME - SLOWDOWN_PROGRESS)
    );
  }

  const overtimeMs = elapsedMs - EXPECTED_PROGRESS_DURATION_MS;
  return Math.min(98, TARGET_PROGRESS_AT_EXPECTED_TIME + Math.floor(overtimeMs / 6000));
};

const WatermarkRemover = () => {
  const { t } = useTranslation();
  const [imageSrc, setImageSrc] = useState('');
  const [imageFile, setImageFile] = useState(null);
  const [selection, setSelection] = useState(null);
  const [dragStart, setDragStart] = useState(null);
  const [dragCurrent, setDragCurrent] = useState(null);
  const [outputSrc, setOutputSrc] = useState('');
  const imageRef = useRef(null);
  const containerRef = useRef(null);
  const processingStartedAtRef = useRef(null);

  const activeSelection = useMemo(() => {
    if (dragStart && dragCurrent) {
      return normalizeRect(dragStart, dragCurrent);
    }
    return selection;
  }, [dragStart, dragCurrent, selection]);

  const [isProcessing, setIsProcessing] = useState(false);
  const [progress, setProgress] = useState(0);
  const [elapsedMs, setElapsedMs] = useState(null);

  const animateProgressToComplete = async () => {
    setProgress((current) => {
      if (current >= 100) return 100;
      return current;
    });

    while (true) {
      let nextValue = null;

      setProgress((current) => {
        if (current >= 100) {
          nextValue = 100;
          return 100;
        }

        nextValue = Math.min(100, current + 4);
        return nextValue;
      });

      if (nextValue === null || nextValue >= 100) {
        return;
      }

      await new Promise((resolve) => window.setTimeout(resolve, FAST_FINISH_STEP_MS));
    }
  };

  useEffect(() => {
    if (!isProcessing) {
      setProgress(0);
      return undefined;
    }

    setProgress(6);

    const updateProgress = () => {
      const startedAt = processingStartedAtRef.current ?? Date.now();
      setProgress(getSimulatedProgress(Date.now() - startedAt));
    };

    updateProgress();

    const timerId = window.setInterval(() => {
      updateProgress();
    }, 250);

    return () => window.clearInterval(timerId);
  }, [isProcessing]);

  const createMaskBlob = (image, selection) => {
    return new Promise((resolve, reject) => {
      const naturalWidth = image.naturalWidth;
      const naturalHeight = image.naturalHeight;
      const displayedWidth = image.clientWidth;
      const displayedHeight = image.clientHeight;
      if (!naturalWidth || !naturalHeight || !displayedWidth || !displayedHeight) {
        reject(new Error('Invalid image dimensions'));
        return;
      }

      const scaleX = naturalWidth / displayedWidth;
      const scaleY = naturalHeight / displayedHeight;
      const sx = Math.max(0, Math.min(naturalWidth, Math.round(selection.x * scaleX)));
      const sy = Math.max(0, Math.min(naturalHeight, Math.round(selection.y * scaleY)));
      const sWidth = Math.max(1, Math.min(naturalWidth - sx, Math.round(selection.width * scaleX)));
      const sHeight = Math.max(1, Math.min(naturalHeight - sy, Math.round(selection.height * scaleY)));

      const maskCanvas = document.createElement('canvas');
      maskCanvas.width = naturalWidth;
      maskCanvas.height = naturalHeight;
      const ctx = maskCanvas.getContext('2d');
      if (!ctx) {
        reject(new Error('Unable to create mask canvas'));
        return;
      }

      ctx.fillStyle = 'black';
      ctx.fillRect(0, 0, naturalWidth, naturalHeight);
      ctx.fillStyle = 'white';
      ctx.fillRect(sx, sy, sWidth, sHeight);

      maskCanvas.toBlob((blob) => {
        if (blob) resolve(blob);
        else reject(new Error('Unable to create mask blob'));
      }, 'image/png');
    });
  };

  const createSourceBlob = (image) => {
    return new Promise((resolve, reject) => {
      const naturalWidth = image.naturalWidth;
      const naturalHeight = image.naturalHeight;
      if (!naturalWidth || !naturalHeight) {
        reject(new Error('Invalid image dimensions'));
        return;
      }
      const canvas = document.createElement('canvas');
      canvas.width = naturalWidth;
      canvas.height = naturalHeight;
      const ctx = canvas.getContext('2d');
      if (!ctx) {
        reject(new Error('Unable to create source canvas'));
        return;
      }
      ctx.drawImage(image, 0, 0, naturalWidth, naturalHeight);
      canvas.toBlob((blob) => {
        if (blob) resolve(blob);
        else reject(new Error('Unable to create source blob'));
      }, 'image/png');
    });
  };

  // Local LaMa inference can take longer on first load or on CPU-only setups.
  const REMOTE_INPAINT_TIMEOUT = 120000;

  const fetchWithTimeout = async (url, options = {}, timeout = REMOTE_INPAINT_TIMEOUT) => {
    const controller = new AbortController();
    const timerId = window.setTimeout(() => controller.abort(), timeout);

    try {
      return await fetch(url, { ...options, signal: controller.signal });
    } finally {
      window.clearTimeout(timerId);
    }
  };

  const getApiBaseUrl = () => {
    const baseUrl = import.meta.env.VITE_API_BASE_URL?.trim();
    if (baseUrl) return baseUrl;

    // In local development, prefer the on-machine LaMa backend when available.
    if (import.meta.env.DEV) {
      return 'http://127.0.0.1:8000';
    }

    return null;
  };

  const fetchInpaintResult = async (selection, image) => {
    const maskBlob = await createMaskBlob(image, selection);
    const sourceBlob = await createSourceBlob(image);
    const formData = new FormData();
    formData.append('image', sourceBlob, 'source.png');
    formData.append('mask', maskBlob, 'mask.png');

    const baseUrl = getApiBaseUrl();
    if (!baseUrl) {
      throw new Error('Remote inpainting disabled');
    }

    const response = await fetchWithTimeout(`${baseUrl}/api/inpaint`, {
      method: 'POST',
      body: formData,
    });

    if (!response.ok) {
      const errorText = await response.text();
      throw new Error(errorText || `HTTP ${response.status}`);
    }

    const resultBlob = await response.blob();
    return URL.createObjectURL(resultBlob);
  };

  const handleRemove = async () => {
    if (!imageSrc || !activeSelection || !imageRef.current) return;

    processingStartedAtRef.current = Date.now();
    setIsProcessing(true);
    setProgress(6);
    setElapsedMs(null);
    setOutputSrc('');

    const baseUrl = getApiBaseUrl();
    let remoteError = null;
    let nextOutputSrc = '';
    let nextElapsedMs = null;

    try {
      if (baseUrl) {
        try {
          const result = await fetchInpaintResult(activeSelection, imageRef.current);
          nextElapsedMs = Date.now() - processingStartedAtRef.current;
          nextOutputSrc = result;
        } catch (error) {
          remoteError = error;
          console.warn('Remote inpainting failed, falling back to local algorithm:', error);
        }
      }

      if (!nextOutputSrc) {
        const localResult = removeWatermarkLocal(imageRef.current, activeSelection);
        if (localResult) {
          if (remoteError) {
            alert(
              'Remote inpainting failed or timed out. The tool is using local watermark removal instead.'
            );
          }
          nextElapsedMs = Date.now() - processingStartedAtRef.current;
          nextOutputSrc = localResult;
        } else {
          console.error('Local watermark removal failed:', remoteError);
          alert(
            remoteError
              ? `Inpainting failed: ${remoteError?.message || remoteError}`
              : 'Remove watermark failed. Please try a different selection.'
          );
        }
      }

      if (nextOutputSrc) {
        await animateProgressToComplete();
        setElapsedMs(nextElapsedMs);
        setOutputSrc(nextOutputSrc);
      }
    } finally {
      setIsProcessing(false);
    }
  };

  const handleFileChange = (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (!file.type.startsWith('image/')) return;

    setImageFile(file);

    const reader = new FileReader();
    reader.onload = (event) => {
      setImageSrc(event.target.result);
      setSelection(null);
      setDragStart(null);
      setDragCurrent(null);
      setOutputSrc('');
      setElapsedMs(null);
    };
    reader.readAsDataURL(file);
  };

  const getRelativePoint = (event) => {
    const target = imageRef.current || containerRef.current;
    const rect = target?.getBoundingClientRect();
    if (!rect) return null;
    const x = clamp(event.clientX - rect.left, 0, rect.width);
    const y = clamp(event.clientY - rect.top, 0, rect.height);
    return { x, y };
  };

  const handleMouseDown = (event) => {
    if (!imageSrc) return;
    event.preventDefault();
    const point = getRelativePoint(event);
    if (!point) return;
    setDragStart(point);
    setDragCurrent(point);
    setSelection(null);
    setOutputSrc('');
  };

  const handleMouseMove = (event) => {
    if (!dragStart) return;
    const point = getRelativePoint(event);
    if (!point) return;
    setDragCurrent(point);
  };

  const handleMouseUp = () => {
    if (!dragStart || !dragCurrent) {
      setDragStart(null);
      setDragCurrent(null);
      return;
    }
    setSelection(normalizeRect(dragStart, dragCurrent));
    setDragStart(null);
    setDragCurrent(null);
  };

  const clearSelection = () => {
    setSelection(null);
    setDragStart(null);
    setDragCurrent(null);
    setOutputSrc('');
    setElapsedMs(null);
  };

  const downloadImage = () => {
    if (!outputSrc) return;
    const link = document.createElement('a');
    link.href = outputSrc;
    link.download = 'watermark-removed.png';
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  };

  return (
    <div className="flex flex-col gap-4 text-slate-800">
      <div className="flex flex-col gap-3">
        <label className="text-sm font-semibold">{t('tools.watermarkRemover.upload', { defaultValue: 'Upload image' })}</label>
        <input
          type="file"
          accept="image/*"
          onChange={handleFileChange}
          className="rounded-md border border-slate-300 px-3 py-2 bg-white"
        />
      </div>

      <div className="flex flex-col gap-3">
        <div className="rounded-2xl border border-slate-200 bg-slate-50 p-4 text-center">
          <p className="text-sm text-slate-600 leading-6">
            {t('tools.watermarkRemover.hint', {
              defaultValue: 'Drag on the image to select the watermark area, then click Remove Watermark.',
            })}
          </p>
        </div>

        <div className="rounded-2xl border border-slate-200 bg-slate-100 overflow-hidden">
          {!imageSrc && (
            <div className="flex w-full min-h-[260px] items-center justify-center text-slate-500 px-4">
              {t('tools.watermarkRemover.noImage', { defaultValue: 'Select an image to begin' })}
            </div>
          )}

          {imageSrc && (
            <div
              ref={containerRef}
              className="relative inline-block"
              onMouseDown={handleMouseDown}
              onMouseMove={handleMouseMove}
              onMouseUp={handleMouseUp}
              onMouseLeave={handleMouseUp}
              style={{ cursor: 'crosshair' }}
            >
              <img
                ref={imageRef}
                src={imageSrc}
                alt="Uploaded"
                className="block max-w-full max-h-[520px] object-contain"
                draggable={false}
                crossOrigin="anonymous"
              />

              {activeSelection && (
                <div
                  className="pointer-events-none absolute border-2 border-blue-400/90 bg-blue-400/20"
                  style={{
                    left: activeSelection.x,
                    top: activeSelection.y,
                    width: activeSelection.width,
                    height: activeSelection.height,
                  }}
                />
              )}
            </div>
          )}
        </div>
      </div>

      <div className="flex flex-wrap gap-3">
        <button
          type="button"
          onClick={handleRemove}
          disabled={!imageSrc || !activeSelection || isProcessing}
          className="rounded-full bg-slate-800 px-4 py-2 text-white disabled:bg-slate-400"
        >
          {isProcessing
            ? t('tools.watermarkRemover.processing', { defaultValue: 'Processing…' })
            : t('tools.watermarkRemover.remove', { defaultValue: 'Remove Watermark' })}
        </button>
        <button
          type="button"
          onClick={clearSelection}
          disabled={!imageSrc || isProcessing}
          className="rounded-full border border-slate-300 px-4 py-2 text-slate-700 bg-white disabled:text-slate-400"
        >
          {t('tools.watermarkRemover.reset', { defaultValue: 'Reset Selection' })}
        </button>
        <button
          type="button"
          onClick={downloadImage}
          disabled={!outputSrc}
          className="rounded-full bg-emerald-600 px-4 py-2 text-white disabled:bg-slate-400"
        >
          {t('tools.watermarkRemover.download', { defaultValue: 'Download Result' })}
        </button>
      </div>

      {isProcessing && (
        <div className="rounded-2xl border border-slate-200 bg-white p-4">
          <div className="mb-2 flex items-center justify-between gap-3 text-sm text-slate-600">
            <span>
              {t('tools.watermarkRemover.progressLabel', {
                defaultValue: 'Removing watermark, please wait…',
              })}
            </span>
            <span className="font-semibold text-slate-800">{progress}%</span>
          </div>
          <div className="h-2 overflow-hidden rounded-full bg-slate-200">
            <div
              className="h-full rounded-full bg-slate-800 transition-[width] duration-300 ease-out"
              style={{ width: `${progress}%` }}
            />
          </div>
        </div>
      )}

      {outputSrc && (
        <div className="rounded-2xl border border-slate-200 bg-white p-4">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-sm font-semibold text-slate-700">
              {t('tools.watermarkRemover.preview', { defaultValue: 'Result Preview' })}
            </h3>
            {elapsedMs !== null && (
              <p className="text-sm text-emerald-700">
                {t('tools.watermarkRemover.elapsedTime', {
                  defaultValue: 'Completed in {{seconds}}s',
                  seconds: (elapsedMs / 1000).toFixed(1),
                })}
              </p>
            )}
          </div>
          <img src={outputSrc} alt="Watermark removed result" className="w-full h-auto rounded-xl border border-slate-200" />
        </div>
      )}
    </div>
  );
};

export default WatermarkRemover;
