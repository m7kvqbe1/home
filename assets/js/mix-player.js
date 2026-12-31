const PX_PER_FRAME = 3;
const SEEK_STEP = 15;
const BANDS = [
  { scale: 0.95, alpha: 0.3, strong: false },
  { scale: 0.72, alpha: 0.55, strong: false },
  { scale: 0.48, alpha: 1, strong: true },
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

const state = {
  wave: null,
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

function clock(seconds) {
  const total = Math.round(seconds);
  const minutes = String(Math.floor((total % 3600) / 60)).padStart(2, "0");
  return `${Math.floor(total / 3600)}:${minutes}:${String(total % 60).padStart(2, "0")}`;
}

function trackAt(seconds) {
  const next = tracks.findIndex((track) => track.start > seconds);
  return next === -1 ? tracks.length - 1 : Math.max(next - 1, 0);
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

function palette() {
  const style = getComputedStyle(document.documentElement);
  const read = (name) => style.getPropertyValue(name).trim();
  return {
    fg: read("--fg"),
    bg: read("--bg"),
    muted: read("--muted"),
    faint: read("--faint"),
    accent: read("--accent"),
    accentText: read("--accent-text"),
  };
}

function bandColour(band, colours, lit) {
  if (!lit) {
    return band.strong ? colours.muted : colours.faint;
  }
  return band.strong ? colours.accentText : colours.accent;
}

function drawBars(ctx, x, width, middle, levels, colours, lit) {
  BANDS.forEach((band, index) => {
    const height = Math.max(levels[index] * middle * band.scale, 0.5);
    ctx.globalAlpha = band.alpha;
    ctx.fillStyle = bandColour(band, colours, lit);
    ctx.fillRect(x, middle - height, width, height * 2);
  });
  ctx.globalAlpha = 1;
}

function drawDetail(seconds) {
  const { ctx, width, height } = state.view.detail;
  const { colours } = state.view;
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
    ctx.globalAlpha = 0.06;
    ctx.fillStyle = colours.fg;
    ctx.fillRect(left, 0, span, height);
    ctx.globalAlpha = 1;
    ctx.font = '500 9.5px "Geist Mono", ui-monospace, monospace';
    ctx.fillStyle = colours.muted;
    ctx.fillText(
      transitionLabel(track.transition).toUpperCase(),
      left + 6,
      height - 8,
    );
  });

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
    const shape = new Path2D();
    frames.forEach((frame, i) =>
      shape.lineTo(xOf(frame), height / 2 - heights[i]),
    );
    [...frames.keys()]
      .reverse()
      .forEach((i) => shape.lineTo(xOf(frames[i]), height / 2 + heights[i]));
    shape.closePath();
    ctx.fillStyle = bandColour(band, colours, true);
    [
      [0, band.alpha * 0.45],
      [width / 2, band.alpha],
    ].forEach(([left, alpha]) => {
      ctx.save();
      ctx.beginPath();
      ctx.rect(left, 0, width / 2, height);
      ctx.clip();
      ctx.globalAlpha = alpha;
      ctx.fill(shape);
      ctx.restore();
    });
  });

  tracks.forEach((track, index) => {
    if (!visible(track.start)) {
      return;
    }
    const x = Math.round(toX(track.start)) + 0.5;
    ctx.globalAlpha = 0.3;
    ctx.fillStyle = colours.fg;
    ctx.fillRect(x, 0, 1, height);
    ctx.font = '500 11px "Geist", ui-sans-serif, system-ui, sans-serif';
    const label = `${String(index + 1).padStart(2, "0")}  ${track.artist} – ${track.title}`;
    ctx.globalAlpha = 0.85;
    ctx.fillStyle = colours.bg;
    ctx.fillRect(x + 1, 4, ctx.measureText(label).width + 12, 18);
    ctx.globalAlpha = 1;
    ctx.fillStyle = colours.fg;
    ctx.fillText(label, x + 7, 17);
  });
}

function drawOverviewLayer(width, height, ratio, colours, lit) {
  const layer = document.createElement("canvas");
  layer.width = Math.round(width * ratio);
  layer.height = Math.round(height * ratio);
  const ctx = layer.getContext("2d");
  ctx.scale(ratio, ratio);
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
    drawBars(ctx, column * 2, 1.5, height / 2, levels, colours, lit);
  });

  ctx.fillStyle = colours.bg;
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
  ctx.globalAlpha = 0.55;
  ctx.strokeStyle = colours.fg;
  ctx.lineWidth = 1.25;
  ctx.stroke();
  return layer;
}

function drawOverview(seconds) {
  const { ctx, width, height, ratio, bright, dim } = state.view.overview;
  const { colours } = state.view;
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
  ctx.fillStyle = colours.fg;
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
  const colours = palette();
  const detail = fit(detailCanvas);
  const overview = fit(overviewCanvas);
  const { width, height, ratio } = overview;
  state.view = {
    colours,
    detail,
    overview: {
      ...overview,
      bright: drawOverviewLayer(width, height, ratio, colours, true),
      dim: drawOverviewLayer(width, height, ratio, colours, false),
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
  iframe.src = `https://player-widget.mixcloud.com/widget/iframe/?mini=1&hide_artwork=1&hide_cover=1&light=${document.documentElement.dataset.theme === "light" ? 1 : 0}&feed=${encodeURIComponent(iframe.dataset.feed)}`;
}

async function start() {
  const response = await fetch(deck.dataset.waveform);
  state.wave = new Uint8Array(await response.arrayBuffer());
  await document.fonts.ready;
  deck.classList.remove("is-loading");
  layout();
  new ResizeObserver(layout).observe(deck);
  new MutationObserver(layout).observe(document.documentElement, {
    attributeFilter: ["data-theme"],
  });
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
