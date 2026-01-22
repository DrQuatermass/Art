const state = {
  video: document.getElementById("video"),
  overlayCanvas: document.getElementById("overlay"),
  debugCanvas: document.getElementById("debug"),
  zoneInput: document.getElementById("zoneId"),
  qualityInput: document.getElementById("quality"),
  debugToggle: document.getElementById("debugToggle"),
  startButton: document.getElementById("startButton"),
  status: {
    opencv: document.getElementById("opencvStatus"),
    gps: document.getElementById("gpsStatus"),
    reference: document.getElementById("refStatus"),
    tracking: document.getElementById("trackStatus"),
    fps: document.getElementById("fpsStatus"),
    score: document.getElementById("scoreStatus"),
  },
  captureCanvas: document.createElement("canvas"),
  captureCtx: null,
  refData: null,
  refMat: null,
  refKeypoints: null,
  refDescriptors: null,
  overlayImage: new Image(),
  overlayMat: null,
  matcher: null,
  detector: null,
  homography: null,
  corners: null,
  smoothedCorners: null,
  smoothedBBox: null,
  tracker: null,
  trackingMode: "match",
  lastFrameTime: performance.now(),
  frameCount: 0,
  fpsSamples: [],
  prevGray: null,
  prevPoints: null,
  scale: 1,
};

state.captureCtx = state.captureCanvas.getContext("2d", { willReadFrequently: true });

const qualitySettings = () => {
  const quality = Number(state.qualityInput.value) / 100;
  return {
    maxSide: Math.round(640 + quality * 320),
    matchInterval: Math.max(1, Math.round(1 + (1 - quality) * 4)),
    emaAlpha: 0.2 + quality * 0.15,
    minMatches: Math.round(12 + quality * 8),
  };
};

const setStatus = (key, value) => {
  state.status[key].textContent = value;
};

const clamp = (value, min, max) => Math.min(Math.max(value, min), max);

const smoothCorners = (corners, alpha) => {
  if (!corners) {
    return null;
  }
  if (!state.smoothedCorners) {
    state.smoothedCorners = corners.map((point) => ({ ...point }));
    return state.smoothedCorners;
  }
  state.smoothedCorners = state.smoothedCorners.map((point, idx) => ({
    x: point.x + alpha * (corners[idx].x - point.x),
    y: point.y + alpha * (corners[idx].y - point.y),
  }));
  return state.smoothedCorners;
};

const smoothBBox = (bbox, alpha) => {
  if (!bbox) {
    return null;
  }
  if (!state.smoothedBBox) {
    state.smoothedBBox = { ...bbox };
    return state.smoothedBBox;
  }
  state.smoothedBBox = {
    x: state.smoothedBBox.x + alpha * (bbox.x - state.smoothedBBox.x),
    y: state.smoothedBBox.y + alpha * (bbox.y - state.smoothedBBox.y),
    width: state.smoothedBBox.width + alpha * (bbox.width - state.smoothedBBox.width),
    height: state.smoothedBBox.height + alpha * (bbox.height - state.smoothedBBox.height),
  };
  return state.smoothedBBox;
};

const initializeOpenCV = () => {
  setStatus("opencv", "loading...");
  if (typeof cv === "undefined") {
    setStatus("opencv", "not available");
    return;
  }
  cv.onRuntimeInitialized = () => {
    state.matcher = new cv.BFMatcher(cv.NORM_HAMMING, false);
    setStatus("opencv", "ready");
  };
};

const loadReference = async (zoneId) => {
  setStatus("reference", "loading...");
  const response = await fetch(`/api/v1/zones/${zoneId}/object`);
  if (!response.ok) {
    throw new Error("Reference not found");
  }
  state.refData = await response.json();
  const image = new Image();
  image.crossOrigin = "anonymous";
  image.src = state.refData.reference_image_url;
  await image.decode();

  const refCanvas = document.createElement("canvas");
  refCanvas.width = state.refData.reference_width;
  refCanvas.height = state.refData.reference_height;
  const refCtx = refCanvas.getContext("2d");
  refCtx.drawImage(image, 0, 0, refCanvas.width, refCanvas.height);
  state.refMat = cv.imread(refCanvas);

  const gray = new cv.Mat();
  cv.cvtColor(state.refMat, gray, cv.COLOR_RGBA2GRAY);

  state.detector = state.refData.feature_type === "AKAZE" ? cv.AKAZE_create() : cv.ORB_create();
  state.refKeypoints = new cv.KeyPointVector();
  state.refDescriptors = new cv.Mat();
  state.detector.detectAndCompute(gray, new cv.Mat(), state.refKeypoints, state.refDescriptors);
  gray.delete();

  setStatus("reference", "ready");
};

const initOverlay = async () => {
  state.overlayImage.src = "/static/images/overlay.svg";
  await state.overlayImage.decode();
  const overlayCanvas = document.createElement("canvas");
  overlayCanvas.width = state.overlayImage.width;
  overlayCanvas.height = state.overlayImage.height;
  const overlayCtx = overlayCanvas.getContext("2d");
  overlayCtx.drawImage(state.overlayImage, 0, 0);
  state.overlayMat = cv.imread(overlayCanvas);
};

const startCamera = async () => {
  setStatus("tracking", "requesting camera...");
  const stream = await navigator.mediaDevices.getUserMedia({
    video: { facingMode: "environment" },
    audio: false,
  });
  state.video.srcObject = stream;
  await state.video.play();
  const { videoWidth, videoHeight } = state.video;
  state.overlayCanvas.width = videoWidth;
  state.overlayCanvas.height = videoHeight;
  state.debugCanvas.width = videoWidth;
  state.debugCanvas.height = videoHeight;
  state.captureCanvas.width = videoWidth;
  state.captureCanvas.height = videoHeight;
  setStatus("tracking", "camera ready");
};

const updateGps = () => {
  if (!navigator.geolocation) {
    setStatus("gps", "not supported");
    return;
  }
  setStatus("gps", "locating...");
  navigator.geolocation.getCurrentPosition(
    () => {
      setStatus("gps", "ok");
    },
    () => {
      setStatus("gps", "denied");
    },
    { enableHighAccuracy: true, timeout: 8000 }
  );
};

const computeHomography = (frameMat, settings) => {
  const gray = new cv.Mat();
  cv.cvtColor(frameMat, gray, cv.COLOR_RGBA2GRAY);

  const keypoints = new cv.KeyPointVector();
  const descriptors = new cv.Mat();
  state.detector.detectAndCompute(gray, new cv.Mat(), keypoints, descriptors);

  if (descriptors.empty() || state.refDescriptors.empty()) {
    gray.delete();
    keypoints.delete();
    descriptors.delete();
    return { found: false };
  }

  const matches = new cv.DMatchVectorVector();
  state.matcher.knnMatch(state.refDescriptors, descriptors, matches, 2);

  const goodMatches = [];
  for (let i = 0; i < matches.size(); i += 1) {
    const matchPair = matches.get(i);
    if (matchPair.size() < 2) {
      continue;
    }
    const best = matchPair.get(0);
    const second = matchPair.get(1);
    if (best.distance < 0.75 * second.distance) {
      goodMatches.push(best);
    }
  }

  if (goodMatches.length < settings.minMatches) {
    gray.delete();
    keypoints.delete();
    descriptors.delete();
    matches.delete();
    return { found: false, score: goodMatches.length };
  }

  const refPoints = [];
  const framePoints = [];
  goodMatches.forEach((match) => {
    const refPoint = state.refKeypoints.get(match.queryIdx).point;
    const framePoint = keypoints.get(match.trainIdx).point;
    refPoints.push(refPoint.x, refPoint.y);
    framePoints.push(framePoint.x, framePoint.y);
  });

  const srcMat = cv.matFromArray(goodMatches.length, 1, cv.CV_32FC2, refPoints);
  const dstMat = cv.matFromArray(goodMatches.length, 1, cv.CV_32FC2, framePoints);
  const mask = new cv.Mat();
  const homography = cv.findHomography(srcMat, dstMat, cv.RANSAC, 5, mask);

  const inliers = mask.data.filter((value) => value === 1).length;

  srcMat.delete();
  dstMat.delete();
  mask.delete();
  gray.delete();
  keypoints.delete();
  descriptors.delete();
  matches.delete();

  if (homography.empty() || inliers < settings.minMatches) {
    homography.delete();
    return { found: false, score: inliers };
  }

  return {
    found: true,
    homography,
    score: inliers,
  };
};

const adjustHomography = (homography, scale) => {
  if (scale === 1) {
    return homography;
  }
  const scaleMat = cv.matFromArray(3, 3, cv.CV_64F, [1 / scale, 0, 0, 0, 1 / scale, 0, 0, 0, 1]);
  const adjusted = new cv.Mat();
  const zero = cv.Mat.zeros(3, 3, cv.CV_64F);
  cv.gemm(scaleMat, homography, 1, zero, 0, adjusted);
  scaleMat.delete();
  zero.delete();
  homography.delete();
  return adjusted;
};

const cornersFromHomography = (homography) => {
  const { reference_width: refWidth, reference_height: refHeight } = state.refData;
  const srcCorners = cv.matFromArray(
    4,
    1,
    cv.CV_32FC2,
    [0, 0, refWidth, 0, refWidth, refHeight, 0, refHeight]
  );
  const dstCorners = new cv.Mat();
  cv.perspectiveTransform(srcCorners, dstCorners, homography);
  const corners = [];
  for (let i = 0; i < 4; i += 1) {
    const x = dstCorners.data32F[i * 2];
    const y = dstCorners.data32F[i * 2 + 1];
    corners.push({ x, y });
  }
  srcCorners.delete();
  dstCorners.delete();
  return corners;
};

const bboxFromCorners = (corners) => {
  const xs = corners.map((corner) => corner.x);
  const ys = corners.map((corner) => corner.y);
  const minX = Math.min(...xs);
  const maxX = Math.max(...xs);
  const minY = Math.min(...ys);
  const maxY = Math.max(...ys);
  return {
    x: minX,
    y: minY,
    width: maxX - minX,
    height: maxY - minY,
  };
};

const initTracker = (frameMat, bbox) => {
  if (!cv.TrackerKCF) {
    state.tracker = null;
    return;
  }
  state.tracker = new cv.TrackerKCF();
  const rect = new cv.Rect(bbox.x, bbox.y, bbox.width, bbox.height);
  state.tracker.init(frameMat, rect);
};

const updateTracker = (frameMat) => {
  if (!state.tracker) {
    return null;
  }
  const rect = new cv.Rect();
  const ok = state.tracker.update(frameMat, rect);
  if (!ok) {
    return null;
  }
  return {
    x: rect.x,
    y: rect.y,
    width: rect.width,
    height: rect.height,
  };
};

const updateOpticalFlow = (frameMat) => {
  const gray = new cv.Mat();
  cv.cvtColor(frameMat, gray, cv.COLOR_RGBA2GRAY);

  if (!state.prevGray || !state.prevPoints) {
    state.prevGray = gray.clone();
    gray.delete();
    return null;
  }

  const nextPoints = new cv.Mat();
  const status = new cv.Mat();
  const err = new cv.Mat();

  cv.calcOpticalFlowPyrLK(state.prevGray, gray, state.prevPoints, nextPoints, status, err);

  const goodPoints = [];
  for (let i = 0; i < status.rows; i += 1) {
    if (status.data[i] === 1) {
      const x = nextPoints.data32F[i * 2];
      const y = nextPoints.data32F[i * 2 + 1];
      goodPoints.push({ x, y });
    }
  }

  state.prevGray.delete();
  state.prevGray = gray.clone();

  nextPoints.delete();
  status.delete();
  err.delete();
  gray.delete();

  if (goodPoints.length < 4) {
    return null;
  }

  return goodPoints;
};

const updatePrevPoints = (corners) => {
  const pointsArray = [];
  corners.forEach((corner) => {
    pointsArray.push(corner.x, corner.y);
  });
  state.prevPoints?.delete();
  state.prevPoints = cv.matFromArray(corners.length, 1, cv.CV_32FC2, pointsArray);
};

const updatePrevGrayFromFrame = (frameMat) => {
  const gray = new cv.Mat();
  cv.cvtColor(frameMat, gray, cv.COLOR_RGBA2GRAY);
  state.prevGray?.delete();
  state.prevGray = gray;
};

const drawDebug = (corners, bbox, score) => {
  const ctx = state.debugCanvas.getContext("2d");
  ctx.clearRect(0, 0, state.debugCanvas.width, state.debugCanvas.height);
  if (!state.debugToggle.checked || !corners) {
    return;
  }
  ctx.strokeStyle = "#00e5ff";
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(corners[0].x, corners[0].y);
  corners.slice(1).forEach((corner) => ctx.lineTo(corner.x, corner.y));
  ctx.closePath();
  ctx.stroke();

  if (bbox) {
    ctx.strokeStyle = "#facc15";
    ctx.strokeRect(bbox.x, bbox.y, bbox.width, bbox.height);
  }

  ctx.fillStyle = "#fff";
  ctx.font = "16px sans-serif";
  ctx.fillText(`Score: ${score}`, 12, 20);
};

const renderOverlay = (homography) => {
  if (!homography || !state.overlayMat) {
    const ctx = state.overlayCanvas.getContext("2d");
    ctx.clearRect(0, 0, state.overlayCanvas.width, state.overlayCanvas.height);
    return;
  }
  const output = cv.Mat.zeros(
    state.overlayCanvas.height,
    state.overlayCanvas.width,
    cv.CV_8UC4
  );
  const resizedOverlay = new cv.Mat();
  cv.resize(
    state.overlayMat,
    resizedOverlay,
    new cv.Size(state.refData.reference_width, state.refData.reference_height),
    0,
    0,
    cv.INTER_LINEAR
  );
  cv.warpPerspective(
    resizedOverlay,
    output,
    homography,
    new cv.Size(state.overlayCanvas.width, state.overlayCanvas.height),
    cv.INTER_LINEAR,
    cv.BORDER_TRANSPARENT
  );
  cv.imshow("overlay", output);
  resizedOverlay.delete();
  output.delete();
};

const updateFPS = () => {
  const now = performance.now();
  const delta = now - state.lastFrameTime;
  state.lastFrameTime = now;
  state.fpsSamples.push(delta);
  if (state.fpsSamples.length > 30) {
    state.fpsSamples.shift();
  }
  const average = state.fpsSamples.reduce((sum, value) => sum + value, 0) / state.fpsSamples.length;
  const fps = 1000 / average;
  setStatus("fps", fps.toFixed(1));
};

const processFrame = () => {
  if (state.video.readyState < 2 || !state.refData || !state.detector) {
    requestAnimationFrame(processFrame);
    return;
  }

  const settings = qualitySettings();
  state.frameCount += 1;
  const shouldMatch =
    state.trackingMode === "match" || state.frameCount % settings.matchInterval === 0;

  state.captureCtx.drawImage(state.video, 0, 0, state.captureCanvas.width, state.captureCanvas.height);

  let frameMat = cv.imread(state.captureCanvas);
  const scale = Math.min(
    1,
    settings.maxSide / Math.max(frameMat.cols, frameMat.rows)
  );
  state.scale = scale;

  if (scale < 1) {
    const resized = new cv.Mat();
    cv.resize(
      frameMat,
      resized,
      new cv.Size(Math.round(frameMat.cols * scale), Math.round(frameMat.rows * scale)),
      0,
      0,
      cv.INTER_AREA
    );
    frameMat.delete();
    frameMat = resized;
  }

  let detectedCorners = null;
  let detectedCornersScaled = null;
  let bbox = null;
  let score = 0;
  let homography = null;
  let homographyAdjusted = null;

  if (shouldMatch) {
    const result = computeHomography(frameMat, settings);
    if (result.found) {
      homography = result.homography;
      homographyAdjusted = adjustHomography(homography.clone(), scale);
      detectedCornersScaled = cornersFromHomography(homography);
      homography.delete();
      bbox = bboxFromCorners(detectedCornersScaled);
      score = result.score;
      state.trackingMode = "track";
      initTracker(frameMat, bbox);
      updatePrevPoints(detectedCornersScaled);
      updatePrevGrayFromFrame(frameMat);
    } else {
      state.trackingMode = "match";
    }
  } else if (state.trackingMode === "track") {
    const trackedBBox = updateTracker(frameMat);
    if (trackedBBox) {
      detectedCornersScaled = [
        { x: trackedBBox.x, y: trackedBBox.y },
        { x: trackedBBox.x + trackedBBox.width, y: trackedBBox.y },
        { x: trackedBBox.x + trackedBBox.width, y: trackedBBox.y + trackedBBox.height },
        { x: trackedBBox.x, y: trackedBBox.y + trackedBBox.height },
      ];
      score = Number(state.status.score.textContent) || 0;
    } else {
      const flowCorners = updateOpticalFlow(frameMat);
      if (flowCorners) {
        detectedCornersScaled = flowCorners;
        bbox = bboxFromCorners(detectedCornersScaled);
        updatePrevPoints(detectedCornersScaled);
      } else {
        state.trackingMode = "match";
      }
    }
  }

  if (detectedCornersScaled) {
    detectedCorners = detectedCornersScaled.map((corner) => ({
      x: corner.x / scale,
      y: corner.y / scale,
    }));
    bbox = bboxFromCorners(detectedCorners);
    const smoothedCorners = smoothCorners(detectedCorners, settings.emaAlpha);
    const smoothedBBox = smoothBBox(bbox, settings.emaAlpha);
    renderOverlay(homographyAdjusted || state.homography);
    drawDebug(smoothedCorners, smoothedBBox, score);
    updatePrevPoints(detectedCornersScaled);
    state.homography?.delete?.();
    state.homography = homographyAdjusted || state.homography;
    setStatus("score", score.toFixed(0));
    setStatus("tracking", "locked");
  } else {
    renderOverlay(null);
    drawDebug(null, null, score);
    setStatus("tracking", "searching");
  }

  frameMat.delete();
  updateFPS();
  requestAnimationFrame(processFrame);
};

const startApp = async () => {
  try {
    updateGps();
    if (state.status.opencv.textContent !== "ready") {
      setStatus("opencv", "waiting for OpenCV...");
      const opencvReady = () =>
        new Promise((resolve) => {
          const interval = setInterval(() => {
            if (state.status.opencv.textContent === "ready") {
              clearInterval(interval);
              resolve();
            }
          }, 100);
        });
      await opencvReady();
    }
    const zoneId = Number(state.zoneInput.value) || 1;
    await loadReference(zoneId);
    await initOverlay();
    await startCamera();
    processFrame();
  } catch (error) {
    setStatus("tracking", error.message || "error");
  }
};

state.startButton.addEventListener("click", () => {
  startApp();
});

initializeOpenCV();
