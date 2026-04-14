import React, { useEffect, useMemo, useRef, useState } from 'react'

const clamp = (value, min, max) => Math.min(max, Math.max(min, value))
const EXPECTED_PROGRESS_DURATION_MS = 60000
const SLOWDOWN_PROGRESS = 60
const TARGET_PROGRESS_AT_EXPECTED_TIME = 90
const FAST_FINISH_STEP_MS = 35

const t = (_key, options = {}) => {
  const template = options.defaultValue ?? ''

  return template.replace(/\{\{(\w+)\}\}/g, (_, key) => {
    const value = options[key]
    return value === undefined || value === null ? '' : String(value)
  })
}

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

const blobToDataUrl = (blob) =>
  new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onerror = () => reject(new Error('Unable to read image data.'))
    reader.onload = () => resolve(reader.result)
    reader.readAsDataURL(blob)
  })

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
  const [imageSrc, setImageSrc] = useState('');
  const [imageFile, setImageFile] = useState(null);
  const [selection, setSelection] = useState(null);
  const [dragStart, setDragStart] = useState(null);
  const [dragCurrent, setDragCurrent] = useState(null);
  const [outputSrc, setOutputSrc] = useState('');
  const imageRef = useRef(null);
  const imageStageRef = useRef(null);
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
  const [lamaStatus, setLamaStatus] = useState({ configured: false, modelDir: '' });
  const [isLoadingLamaStatus, setIsLoadingLamaStatus] = useState(true);
  const [isSelectingModelDir, setIsSelectingModelDir] = useState(false);

  const selectionSummary = activeSelection
    ? `${Math.round(activeSelection.width)} x ${Math.round(activeSelection.height)} px`
    : 'No region selected yet';
  const imageSummary = imageFile
    ? `${imageFile.name} • ${(imageFile.size / 1024 / 1024).toFixed(2)} MB`
    : 'No image loaded';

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

  useEffect(() => {
    let cancelled = false;

    const loadLamaStatus = async () => {
      if (!window.api?.lama?.getStatus) {
        if (!cancelled) {
          setLamaStatus({ configured: false, modelDir: '' });
          setIsLoadingLamaStatus(false);
        }
        return;
      }

      try {
        const status = await window.api.lama.getStatus();
        if (!cancelled) {
          setLamaStatus({
            configured: Boolean(status?.configured),
            modelDir: status?.modelDir || '',
          });
        }
      } catch (error) {
        console.error('Failed to load LaMa status:', error);
      } finally {
        if (!cancelled) {
          setIsLoadingLamaStatus(false);
        }
      }
    };

    loadLamaStatus();

    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (!dragStart) return undefined;

    const handleWindowMouseMove = (event) => {
      const point = getRelativePoint(event);
      if (point) {
        setDragCurrent(point);
      }
    };

    const handleWindowMouseUp = (event) => {
      const point = getRelativePoint(event);
      if (point) {
        setDragCurrent(point);
      }

      setSelection((currentSelection) => {
        const finalPoint = point || dragCurrent;
        if (!dragStart || !finalPoint) {
          return currentSelection;
        }
        return normalizeRect(dragStart, finalPoint);
      });

      setDragStart(null);
      setDragCurrent(null);
    };

    window.addEventListener('mousemove', handleWindowMouseMove);
    window.addEventListener('mouseup', handleWindowMouseUp);

    return () => {
      window.removeEventListener('mousemove', handleWindowMouseMove);
      window.removeEventListener('mouseup', handleWindowMouseUp);
    };
  }, [dragCurrent, dragStart]);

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
      maskCanvas.width = naturalWisdth;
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

  const createLamaPayload = async (selection, image) => {
    const [maskBlob, sourceBlob] = await Promise.all([
      createMaskBlob(image, selection),
      createSourceBlob(image),
    ]);

    const [maskDataUrl, imageDataUrl] = await Promise.all([
      blobToDataUrl(maskBlob),
      blobToDataUrl(sourceBlob),
    ]);

    return {
      imageDataUrl,
      maskDataUrl,
    };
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

    let remoteError = null;
    let nextOutputSrc = '';
    let nextElapsedMs = null;

    try {
      if (lamaStatus.configured && window.api?.lama?.runInpaint) {
        try {
          const payload = await createLamaPayload(activeSelection, imageRef.current);
          const result = await window.api.lama.runInpaint(payload);
          nextElapsedMs = Date.now() - processingStartedAtRef.current;
          nextOutputSrc = result?.dataUrl || '';
        } catch (error) {
          remoteError = error;
          console.warn('Local LaMa inpainting failed, falling back to other methods:', error);
        }
      }

      if (!nextOutputSrc) {
        const baseUrl = getApiBaseUrl();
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
      }

      if (!nextOutputSrc) {
        const localResult = removeWatermarkLocal(imageRef.current, activeSelection);
        if (localResult) {
          if (remoteError) {
            alert(
              `AI inpainting failed: ${remoteError?.message || remoteError}\n\nThe tool is using the local fallback removal instead.`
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

  const handleSelectModelDir = async () => {
    if (!window.api?.lama?.selectModelDir) return;

    setIsSelectingModelDir(true);

    try {
      const result = await window.api.lama.selectModelDir();
      if (result?.canceled) return;

      setLamaStatus({
        configured: Boolean(result?.configured),
        modelDir: result?.modelDir || '',
      });
    } catch (error) {
      console.error('Failed to select LaMa model directory:', error);
      alert('Unable to save the LaMa model directory. Please try again.');
    } finally {
      setIsSelectingModelDir(false);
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
    const rect = imageRef.current?.getBoundingClientRect();
    if (!rect || rect.width <= 0 || rect.height <= 0) return null;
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
    <div className="wm-tool">
      <div className="wm-layout">
        <div className="wm-column">
          <section className="wm-card">
            <div className="wm-card__header">
              <div>
                <h3 className="wm-card__title">Local model</h3>
                <p className="wm-card__copy">Choose the LaMa model folder once. The rest of the editor stays simple.</p>
              </div>
              <span className={`wm-badge ${lamaStatus.configured ? 'wm-badge--ok' : 'wm-badge--warn'}`}>
                {isLoadingLamaStatus
                  ? 'Checking...'
                  : lamaStatus.configured
                    ? 'Configured'
                    : 'Needs setup'}
              </span>
            </div>

            <div className="wm-path-box">
              {lamaStatus.modelDir || 'No local model folder selected yet.'}
            </div>

            <div className="wm-card__actions">
              <button
                type="button"
                onClick={handleSelectModelDir}
                disabled={isSelectingModelDir}
                className="wm-button wm-button--secondary"
              >
                {isSelectingModelDir ? 'Opening folder picker...' : 'Choose Model Folder'}
              </button>
            </div>
          </section>

          <section className="wm-card">
            <div className="wm-card__header">
              <div>
                <h3 className="wm-card__title">{t('tools.watermarkRemover.upload', { defaultValue: 'Upload image' })}</h3>
                <p className="wm-card__copy">{imageSummary}</p>
              </div>
            </div>

            <input
              type="file"
              accept="image/*"
              onChange={handleFileChange}
              className="wm-file-input"
            />
          </section>

          <section className="wm-card">
            <div className="wm-card__header">
              <div>
                <h3 className="wm-card__title">Mask editor</h3>
                <p className="wm-card__copy">
                  Drag directly on the image. The selection now clamps to the real image edges, including corners.
                </p>
              </div>
              <span className="wm-badge wm-badge--info">{selectionSummary}</span>
            </div>

            <div className="wm-canvas-shell">
              {!imageSrc && (
                <div className="wm-empty-state">
                  <div className="wm-empty-state__icon" />
                  <p className="wm-empty-state__title">
                    {t('tools.watermarkRemover.noImage', { defaultValue: 'Select an image to begin' })}
                  </p>
                  <p className="wm-empty-state__copy">
                    Load a source image first. Once it appears here, drag directly on it to mark the watermark area.
                  </p>
                </div>
              )}

              {imageSrc && (
                <div
                  ref={imageStageRef}
                  className="wm-image-stage"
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
                    className="wm-image"
                    draggable={false}
                    crossOrigin="anonymous"
                  />

                  {activeSelection && (
                    <div
                      className="wm-selection-box"
                      style={{
                        left: activeSelection.x,
                        top: activeSelection.y,
                        width: activeSelection.width,
                        height: activeSelection.height,
                      }}
                    >
                      <span className="wm-selection-handle" />
                    </div>
                  )}
                </div>
              )}
            </div>
            <div className="wm-action-row">
              <button
                type="button"
                onClick={handleRemove}
                disabled={!imageSrc || !activeSelection || isProcessing}
                className="wm-button wm-button--primary"
              >
                {isProcessing
                  ? t('tools.watermarkRemover.processing', { defaultValue: 'Processing...' })
                  : t('tools.watermarkRemover.remove', { defaultValue: 'Remove Watermark' })}
              </button>
              <button
                type="button"
                onClick={clearSelection}
                disabled={!imageSrc || isProcessing}
                className="wm-button wm-button--secondary"
              >
                {t('tools.watermarkRemover.reset', { defaultValue: 'Reset Selection' })}
              </button>
            </div>
          </section>
        </div>

        <div className="wm-column wm-column--side">
          <section className="wm-card">
            <div className="wm-card__header">
              <div>
                <h3 className="wm-card__title">{t('tools.watermarkRemover.preview', { defaultValue: 'Result Preview' })}</h3>
                <p className="wm-card__copy">Processed output appears here for inspection and export.</p>
              </div>
              {elapsedMs !== null && (
                <span className="wm-badge wm-badge--ok">
                  {t('tools.watermarkRemover.elapsedTime', {
                    defaultValue: 'Completed in {{seconds}}s',
                    seconds: (elapsedMs / 1000).toFixed(1),
                  })}
                </span>
              )}
            </div>

            {isProcessing && (
              <div className="wm-progress-card">
                <div className="wm-progress-card__row">
                  <span>
                    {t('tools.watermarkRemover.progressLabel', {
                      defaultValue: 'Removing watermark, please wait...',
                    })}
                  </span>
                  <strong>{progress}%</strong>
                </div>
                <div className="wm-progress-track">
                  <div className="wm-progress-bar" style={{ width: `${progress}%` }} />
                </div>
              </div>
            )}

            <div className="wm-preview-shell">
              {outputSrc ? (
                <img src={outputSrc} alt="Watermark removed result" className="wm-preview-image" />
              ) : (
                <div className="wm-preview-placeholder">
                  <p className="wm-empty-state__title">Result will appear here</p>
                  <p className="wm-empty-state__copy">
                    Upload an image, draw the watermark region, and run removal to generate a preview.
                  </p>
                </div>
              )}
            </div>

            <div className="wm-action-row">
              <button
                type="button"
                onClick={downloadImage}
                disabled={!outputSrc}
                className="wm-button wm-button--accent"
              >
                {t('tools.watermarkRemover.download', { defaultValue: 'Download Result' })}
              </button>
            </div>
          </section>
        </div>
      </div>
    </div>
  );
};

export default WatermarkRemover;
