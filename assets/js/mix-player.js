const PX_PER_FRAME = 3;
const SEEK_STEP = 15;
const BANDS = [
  { scale: 0.95, shift: 0, saturation: 85, lightness: 42, alpha: 1 },
  { scale: 0.72, shift: 25, saturation: 85, lightness: 60, alpha: 0.9 },
  { scale: 0.48, shift: 50, saturation: 70, lightness: 86, alpha: 0.85 },
];

const mix = JSON.parse(document.getElementById("mix-data").textContent);
const article = document.querySelector(".mix");
const deck = article.querySelector(".deck");
const detailCanvas = deck.querySelector(".deck-detail");
const overviewBox = deck.querySelector(".deck-overview");
const overviewCanvas = overviewBox.querySelector("canvas");
const hover = deck.querySelector(".deck-hover");
const playButton = deck.querySelector(".deck-play");
const ring = deck.querySelector(".deck-ring-progress");
const timeLabel = deck.querySelector(".deck-time");
const statusLabel = deck.querySelector(".deck-status");
const now = {
  phase: deck.querySelector(".deck-phase"),
  artist: deck.querySelector(".deck-artist"),
  title: deck.querySelector(".deck-title"),
  key: deck.querySelector(".deck-key"),
  bpm: deck.querySelector(".deck-bpm"),
};
const rows = Array.from(article.querySelectorAll(".tracklist li"));
const reducedMotion = window.matchMedia(
  "(prefers-reduced-motion: reduce)",
).matches;
const ringLength = 2 * Math.PI * Number(ring.getAttribute("r"));
const tracks = mix.tracks;
const fps = mix.waveform.fps;
const frameCount = mix.waveform.frames;
const trackHues = tracks.map((track) => hueOf(track.key));

const state = {
  wave: null,
  hues: null,
  widget: null,
  playing: false,
  position: 0,
  pending: null,
  anchor: 0,
  track: -1,
  looping: false,
  second: -1,
  statusTimer: 0,
  view: null,
};

function hueOf(key) {
  return ((parseInt(key, 10) - 1) * 30 + 200) % 360;
}

function blendHue(from, to, amount) {
  const turn = ((to - from + 540) % 360) - 180;
  return (from + turn * amount + 360) % 360;
}

function clock(seconds) {
  const total = Math.round(seconds);
  const minutes = String(Math.floor((total % 3600) / 60)).padStart(2, "0");
  return `${Math.floor(total / 3600)}:${minutes}:${String(total % 60).padStart(2, "0")}`;
}

function trackAt(seconds) {
  const next = tracks.findIndex((track) => track.start > seconds);
  return next === -1 ? tracks.length - 1 : Math.max(next - 1, 0);
}

function hueAt(seconds) {
  const entering = tracks.findIndex(
    (track) =>
      track.transition &&
      seconds >= track.transition.from &&
      seconds < track.transition.to,
  );
  if (entering > 0) {
    const { from, to } = tracks[entering].transition;
    return blendHue(
      trackHues[entering - 1],
      trackHues[entering],
      (seconds - from) / (to - from),
    );
  }
  return trackHues[trackAt(seconds)];
}

function transitionLabel(transition) {
  return transition.bars
    ? `${transition.label} · ${transition.bars} bars`
    : transition.label;
}

function position() {
  if (!state.playing) {
    return state.position;
  }
  const elapsed = Math.min((performance.now() - state.anchor) / 1000, 2);
  return Math.min(state.position + elapsed, mix.seconds);
}

function fit(canvas) {
  const ratio = window.devicePixelRatio || 1;
  const { width, height } = canvas.getBoundingClientRect();
  canvas.width = Math.round(width * ratio);
  canvas.height = Math.round(height * ratio);
  const ctx = canvas.getContext("2d");
  ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
  return { ctx, width, height, ratio };
}

function drawBars(ctx, x, width, middle, levels, hue, alpha) {
  BANDS.forEach((band, index) => {
    const height = Math.max(levels[index] * middle * band.scale, 0.5);
    ctx.fillStyle = `hsl(${(hue + band.shift) % 360} ${band.saturation}% ${band.lightness}% / ${alpha * band.alpha})`;
    ctx.fillRect(x, middle - height, width, height * 2);
  });
}

function bandGradient(ctx, width, centre, band) {
  const gradient = ctx.createLinearGradient(0, 0, width, 0);
  const stops = Array.from({ length: Math.ceil(width / 24) + 1 }, (_, i) =>
    Math.min(i * 24, width),
  )
    .concat([width / 2 - 0.5, width / 2 + 0.5])
    .sort((a, b) => a - b);
  stops.forEach((x) => {
    const frame = Math.min(
      Math.max(Math.round(centre + (x - width / 2) / PX_PER_FRAME), 0),
      frameCount - 1,
    );
    const alpha = x < width / 2 ? band.alpha * 0.42 : band.alpha;
    const hue = (state.hues[frame] + band.shift) % 360;
    gradient.addColorStop(
      x / width,
      `hsl(${hue} ${band.saturation}% ${band.lightness}% / ${alpha})`,
    );
  });
  return gradient;
}

function drawDetail(seconds) {
  const { ctx, width, height } = state.view.detail;
  const centre = seconds * fps;
  const toX = (time) => width / 2 + (time * fps - centre) * PX_PER_FRAME;
  const visible = (time) => toX(time) > -width && toX(time) < width * 2;
  ctx.clearRect(0, 0, width, height);

  tracks.forEach((track) => {
    if (
      !track.transition ||
      toX(track.transition.to) < 0 ||
      toX(track.transition.from) > width
    ) {
      return;
    }
    const left = toX(track.transition.from);
    const span = Math.max(toX(track.transition.to) - left, 2);
    const shade = ctx.createLinearGradient(left, 0, left + span, 0);
    shade.addColorStop(0, "rgba(255,255,255,0.02)");
    shade.addColorStop(0.5, "rgba(255,255,255,0.09)");
    shade.addColorStop(1, "rgba(255,255,255,0.02)");
    ctx.fillStyle = shade;
    ctx.fillRect(left, 0, span, height);
    ctx.font = '500 9.5px "Geist Mono", ui-monospace, monospace';
    ctx.fillStyle = "rgba(255,255,255,0.5)";
    ctx.fillText(
      transitionLabel(track.transition).toUpperCase(),
      left + 6,
      height - 8,
    );
  });

  ctx.globalCompositeOperation = "lighter";
  const first = Math.max(Math.floor(centre - width / 2 / PX_PER_FRAME) - 2, 1);
  const last = Math.min(
    Math.ceil(centre + width / 2 / PX_PER_FRAME) + 2,
    frameCount - 2,
  );
  const frames = Array.from(
    { length: Math.max(last - first + 1, 0) },
    (_, i) => first + i,
  );
  const xOf = (frame) => width / 2 + (frame - centre) * PX_PER_FRAME;
  BANDS.forEach((band, index) => {
    const level = (frame) =>
      (state.wave[(frame - 1) * 3 + index] +
        2 * state.wave[frame * 3 + index] +
        state.wave[(frame + 1) * 3 + index]) /
      1020;
    const heights = frames.map((frame) =>
      Math.max(level(frame) * (height / 2) * band.scale, 0.5),
    );
    ctx.beginPath();
    frames.forEach((frame, i) =>
      ctx.lineTo(xOf(frame), height / 2 - heights[i]),
    );
    [...frames.keys()]
      .reverse()
      .forEach((i) => ctx.lineTo(xOf(frames[i]), height / 2 + heights[i]));
    ctx.closePath();
    ctx.fillStyle = bandGradient(ctx, width, centre, band);
    ctx.fill();
  });
  ctx.globalCompositeOperation = "source-over";

  tracks.forEach((track, index) => {
    if (!visible(track.start)) {
      return;
    }
    const x = Math.round(toX(track.start)) + 0.5;
    ctx.fillStyle = "rgba(255,255,255,0.35)";
    ctx.fillRect(x, 0, 1, height);
    ctx.font = '500 11px "Geist", ui-sans-serif, system-ui, sans-serif';
    const label = `${String(index + 1).padStart(2, "0")}  ${track.artist} – ${track.title}`;
    ctx.fillStyle = "rgba(8,8,12,0.7)";
    ctx.fillRect(x + 1, 4, ctx.measureText(label).width + 12, 18);
    ctx.fillStyle = "rgba(255,255,255,0.9)";
    ctx.fillText(label, x + 7, 17);
  });
}

function drawOverviewBase(width, height, ratio) {
  const bright = document.createElement("canvas");
  bright.width = Math.round(width * ratio);
  bright.height = Math.round(height * ratio);
  const ctx = bright.getContext("2d");
  ctx.scale(ratio, ratio);
  ctx.globalCompositeOperation = "lighter";
  const columns = Math.floor(width / 2);
  Array.from({ length: columns }, (_, column) => column).forEach((column) => {
    const start = Math.floor((column / columns) * frameCount);
    const end = Math.max(
      Math.floor(((column + 1) / columns) * frameCount),
      start + 1,
    );
    const levels = [0, 1, 2].map(
      (band) =>
        Array.from(
          { length: end - start },
          (_, i) => state.wave[(start + i) * 3 + band],
        ).reduce((peak, value) => Math.max(peak, value), 0) / 255,
    );
    drawBars(
      ctx,
      column * 2,
      1.5,
      height / 2,
      levels,
      state.hues[Math.floor((start + end) / 2)],
      0.9,
    );
  });
  ctx.globalCompositeOperation = "source-over";

  ctx.fillStyle = "rgba(8,8,12,0.9)";
  tracks
    .slice(1)
    .forEach((track) =>
      ctx.fillRect(
        Math.round((track.start / mix.seconds) * width),
        0,
        1,
        height,
      ),
    );

  const points = tracks.map((track, index) => {
    const end =
      index + 1 < tracks.length ? tracks[index + 1].start : mix.seconds;
    return [
      ((track.start + end) / 2 / mix.seconds) * width,
      height - 6 - track.energy * (height - 12),
    ];
  });
  ctx.beginPath();
  ctx.moveTo(points[0][0], points[0][1]);
  points.slice(1).forEach(([x, y], index) => {
    const [px, py] = points[index];
    ctx.quadraticCurveTo(px, py, (px + x) / 2, (py + y) / 2);
  });
  ctx.strokeStyle = "rgba(255,255,255,0.75)";
  ctx.lineWidth = 1.5;
  ctx.shadowColor = "rgba(255,255,255,0.6)";
  ctx.shadowBlur = 6;
  ctx.stroke();

  const dim = document.createElement("canvas");
  dim.width = bright.width;
  dim.height = bright.height;
  const dimCtx = dim.getContext("2d");
  dimCtx.globalAlpha = 0.32;
  dimCtx.drawImage(bright, 0, 0);
  return { bright, dim };
}

function drawOverview(seconds) {
  const { ctx, width, height, ratio, bright, dim } = state.view.overview;
  const played = (seconds / mix.seconds) * width;
  ctx.clearRect(0, 0, width, height);
  ctx.drawImage(dim, 0, 0, width, height);
  if (played > 0) {
    ctx.drawImage(
      bright,
      0,
      0,
      played * ratio,
      bright.height,
      0,
      0,
      played,
      height,
    );
  }
  ctx.fillStyle = "#fff";
  ctx.fillRect(played - 1, 0, 2, height);
}

function setStatus(message) {
  statusLabel.textContent = message;
  clearTimeout(state.statusTimer);
  state.statusTimer = setTimeout(() => {
    statusLabel.textContent = state.widget ? "" : statusLabel.dataset.idle;
  }, 5000);
}

function showTrack(index) {
  const track = tracks[index];
  const update = () => {
    now.phase.textContent = `${track.phase} · ${index + 1} of ${tracks.length}`;
    now.artist.textContent = track.artist;
    now.title.textContent = track.title;
    now.key.textContent = track.key;
    now.bpm.textContent = `${track.bpm.toFixed(1)} BPM`;
    article.style.setProperty("--hue", trackHues[index]);
    rows.forEach((row, i) => row.classList.toggle("playing", i === index));
  };
  if (document.startViewTransition && !reducedMotion && state.track !== -1) {
    document.startViewTransition(update);
  } else {
    update();
  }
  state.track = index;
}

function render() {
  const seconds = position();
  drawDetail(seconds);
  drawOverview(seconds);
  ring.style.strokeDashoffset = String(
    ringLength * (1 - seconds / mix.seconds),
  );
  const index = trackAt(seconds);
  if (index !== state.track) {
    showTrack(index);
  }
  const second = Math.floor(seconds);
  if (second !== state.second) {
    state.second = second;
    timeLabel.textContent = clock(seconds);
    overviewBox.setAttribute("aria-valuenow", String(second));
    overviewBox.setAttribute(
      "aria-valuetext",
      `${clock(seconds)}, ${tracks[index].artist} – ${tracks[index].title}`,
    );
  }
}

function frame() {
  render();
  if (state.playing) {
    requestAnimationFrame(frame);
    return;
  }
  state.looping = false;
}

function wake() {
  if (state.looping || !state.view) {
    return;
  }
  state.looping = true;
  requestAnimationFrame(frame);
}

function sync(seconds) {
  state.position = seconds;
  state.anchor = performance.now();
  deck.classList.remove("is-buffering");
  wake();
}

function setPlaying(playing) {
  state.position = position();
  state.anchor = performance.now();
  state.playing = playing;
  deck.classList.toggle("is-playing", playing);
  playButton.setAttribute("aria-label", playing ? "Pause" : "Play");
  wake();
}

async function seek(seconds) {
  const target = Math.min(Math.max(seconds, 0), mix.seconds - 1);
  if (!state.widget) {
    sync(target);
    return;
  }
  state.pending = target;
  if (!state.playing) {
    await state.widget.play();
  }
  const allowed = await state.widget.seek(target);
  if (state.pending === target) {
    state.pending = null;
  }
  if (allowed) {
    sync(target);
    return;
  }
  setStatus("Mixcloud didn't allow that jump");
}

async function togglePlay() {
  if (!state.widget) {
    return;
  }
  const wanted = !state.playing;
  await state.widget.togglePlay();
  if (!wanted) {
    return;
  }
  setTimeout(async () => {
    if (!(await state.widget.getIsPaused())) {
      return;
    }
    setStatus("Press play on the Mixcloud player below to start");
    deck.classList.add("is-calling");
    setTimeout(() => deck.classList.remove("is-calling"), 2400);
  }, 1500);
}

function secondsAt(event) {
  const { left, width } = overviewBox.getBoundingClientRect();
  return Math.min(Math.max((event.clientX - left) / width, 0), 1) * mix.seconds;
}

function showHover(event) {
  const seconds = secondsAt(event);
  const track = tracks[trackAt(seconds)];
  hover.textContent = `${clock(seconds)} · ${track.artist} – ${track.title}`;
  hover.style.setProperty("--x", `${(seconds / mix.seconds) * 100}%`);
  hover.classList.add("visible");
}

function layout() {
  const detail = fit(detailCanvas);
  const overview = fit(overviewCanvas);
  state.view = {
    detail,
    overview: {
      ...overview,
      ...drawOverviewBase(overview.width, overview.height, overview.ratio),
    },
  };
  render();
}

function connect(iframe) {
  iframe.addEventListener(
    "load",
    () => {
      const widget = window.Mixcloud.PlayerWidget(iframe);
      widget.ready.then(() => {
        state.widget = widget;
        widget.events.progress.on(sync);
        widget.events.play.on(() => setPlaying(true));
        widget.events.pause.on(() => setPlaying(false));
        widget.events.ended.on(() => setPlaying(false));
        widget.events.buffering.on(() => deck.classList.add("is-buffering"));
        playButton.disabled = false;
        statusLabel.textContent = "";
      });
    },
    { once: true },
  );
  iframe.src = `https://player-widget.mixcloud.com/widget/iframe/?mini=1&hide_artwork=1&hide_cover=1&light=0&feed=${encodeURIComponent(iframe.dataset.feed)}`;
}

async function start() {
  const response = await fetch(deck.dataset.waveform);
  state.wave = new Uint8Array(await response.arrayBuffer());
  state.hues = Float32Array.from({ length: frameCount }, (_, i) =>
    hueAt(i / fps),
  );
  await document.fonts.ready;
  deck.classList.remove("is-loading");
  layout();
  new ResizeObserver(layout).observe(deck);
}

playButton.addEventListener("click", togglePlay);
overviewBox.addEventListener("click", (event) => seek(secondsAt(event)));
overviewBox.addEventListener("pointermove", showHover);
overviewBox.addEventListener("pointerleave", () =>
  hover.classList.remove("visible"),
);
overviewBox.addEventListener("keydown", (event) => {
  const steps = {
    ArrowLeft: -SEEK_STEP,
    ArrowRight: SEEK_STEP,
    PageDown: -60,
    PageUp: 60,
    Home: -mix.seconds,
    End: mix.seconds,
  };
  if (!(event.key in steps)) {
    return;
  }
  event.preventDefault();
  seek((state.pending ?? position()) + steps[event.key]);
});
rows.forEach((row) =>
  row
    .querySelector(".track-time")
    .addEventListener("click", () => seek(Number(row.dataset.start))),
);

const iframe = deck.querySelector(".deck-source iframe");
if (iframe) {
  connect(iframe);
}
start();
