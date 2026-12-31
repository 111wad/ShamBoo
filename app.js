(() => {
  "use strict";

  // Paleta exacta de ContentView.swift
  const PALETTE = {
    purple: [0xc7, 0x9d, 0xe3],
    pink: [0xe3, 0x9d, 0xb9],
    lime: [0xb9, 0xe3, 0x9d],
    mint: [0x9d, 0xe3, 0xc7],
  };

  // Matriz 3x3 exacta de ShamBooBackground (MeshGradient width: 3, height: 3)
  const MESH_GRID = [
    [PALETTE.purple, PALETTE.pink, PALETTE.purple],
    [PALETTE.mint, PALETTE.lime, PALETTE.mint],
    [PALETTE.pink, PALETTE.mint, PALETTE.lime],
  ];

  const STORAGE_KEY = "shamboo_timer_state_v1";
  const HINT_DISMISSED_KEY = "shamboo_install_hint_dismissed_v1";

  const meshCanvas = document.getElementById("mesh-bg");
  const timerDisplay = document.getElementById("timer-display");
  const resetBtn = document.getElementById("reset-btn");
  const toggleBtn = document.getElementById("toggle-btn");
  const toggleLabel = document.getElementById("toggle-label");
  const hapticLabel = document.getElementById("haptic-label");
  const installHint = document.getElementById("install-hint");
  const dismissHintBtn = document.getElementById("dismiss-hint");

  let isRunning = false;
  let accumulatedMs = 0;
  let startedAtMs = null;
  let tickTimerId = null;
  let lastRenderedText = "00:00";
  let wakeLockSentinel = null;

  // --- 1. Renderizado fiel del MeshGradient 3x3 de SwiftUI ---
  function smoothstep(t) {
    return t * t * (3 - 2 * t);
  }

  function lerp(a, b, t) {
    return a + (b - a) * t;
  }

  function sampleMesh(u, v) {
    // El grid 3x3 divide [0, 1] x [0, 1] en 2x2 celdas suaves
    const gx = Math.min(1.999999, Math.max(0, u * 2));
    const gy = Math.min(1.999999, Math.max(0, v * 2));
    const ix = Math.floor(gx);
    const iy = Math.floor(gy);
    const tx = smoothstep(gx - ix);
    const ty = smoothstep(gy - iy);

    const c00 = MESH_GRID[iy][ix];
    const c10 = MESH_GRID[iy][ix + 1];
    const c01 = MESH_GRID[iy + 1][ix];
    const c11 = MESH_GRID[iy + 1][ix + 1];

    const r = lerp(lerp(c00[0], c10[0], tx), lerp(c01[0], c11[0], tx), ty);
    const g = lerp(lerp(c00[1], c10[1], tx), lerp(c01[1], c11[1], tx), ty);
    const b = lerp(lerp(c00[2], c10[2], tx), lerp(c01[2], c11[2], tx), ty);
    return [Math.round(r), Math.round(g), Math.round(b)];
  }

  function renderMeshGradient() {
    if (!meshCanvas) return;
    const size = 192;
    meshCanvas.width = size;
    meshCanvas.height = size;
    const ctx = meshCanvas.getContext("2d");
    if (!ctx) return;

    const img = ctx.createImageData(size, size);
    const data = img.data;
    let ptr = 0;

    for (let y = 0; y < size; y++) {
      const v = y / (size - 1);
      for (let x = 0; x < size; x++) {
        const u = x / (size - 1);
        const [r, g, b] = sampleMesh(u, v);
        data[ptr++] = r;
        data[ptr++] = g;
        data[ptr++] = b;
        data[ptr++] = 255;
      }
    }
    ctx.putImageData(img, 0, 0);
  }

  // --- 2. Screen Wake Lock (pantalla encendida sin tocar la sesión de audio / Spotify) ---
  async function requestScreenWakeLock() {
    if (!("wakeLock" in navigator) || document.visibilityState !== "visible") {
      return;
    }
    if (wakeLockSentinel && !wakeLockSentinel.released) {
      return;
    }
    try {
      wakeLockSentinel = await navigator.wakeLock.request("screen");
      wakeLockSentinel.addEventListener("release", () => {
        wakeLockSentinel = null;
      });
    } catch (_) {
      // Si el navegador requiere un gesto previo o Ahorro de batería lo bloquea,
      // se reintentará automáticamente al pulsar Iniciar. Nunca usamos audio/vídeo
      // silencioso para no pausar ni bajar el volumen de Spotify o Apple Music.
    }
  }

  // --- 3. Respuesta háptica (Safari iOS 18+ Taptic Engine + Android) ---
  function triggerHaptic() {
    try {
      if (hapticLabel) {
        hapticLabel.click();
      }
      if (typeof navigator.vibrate === "function") {
        navigator.vibrate(18);
      }
    } catch (_) {
      // Sin soporte háptico: continuar silenciosamente.
    }
  }

  // --- 4. Lógica del cronómetro (exacta con marcas reales Date.now) ---
  function saveState() {
    try {
      localStorage.setItem(
        STORAGE_KEY,
        JSON.stringify({
          isRunning,
          accumulatedMs,
          startedAtMs,
        })
      );
    } catch (_) {}
  }

  function loadState() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return;
      const parsed = JSON.parse(raw);
      if (typeof parsed.accumulatedMs === "number" && parsed.accumulatedMs >= 0) {
        accumulatedMs = parsed.accumulatedMs;
      }
      if (parsed.isRunning === true && typeof parsed.startedAtMs === "number") {
        isRunning = true;
        startedAtMs = parsed.startedAtMs;
      }
    } catch (_) {}
  }

  function currentElapsedMs() {
    if (isRunning && startedAtMs !== null) {
      return accumulatedMs + Math.max(0, Date.now() - startedAtMs);
    }
    return accumulatedMs;
  }

  function formatTime(elapsedMs) {
    const totalSeconds = Math.max(0, Math.floor(elapsedMs / 1000));
    const hours = Math.floor(totalSeconds / 3600);
    const minutes = Math.floor((totalSeconds % 3600) / 60);
    const seconds = totalSeconds % 60;

    const mm = String(minutes).padStart(2, "0");
    const ss = String(seconds).padStart(2, "0");

    if (hours > 0) {
      return `${hours}:${mm}:${ss}`;
    }
    return `${mm}:${ss}`;
  }

  function renderTimeText(text, animateChanges) {
    const prevChars = Array.from(lastRenderedText);
    const nextChars = Array.from(text);
    const lengthChanged = prevChars.length !== nextChars.length;

    timerDisplay.classList.toggle("has-hours", text.length > 5);
    timerDisplay.setAttribute("aria-label", `Tiempo ${text}`);

    if (lengthChanged || timerDisplay.children.length !== nextChars.length) {
      timerDisplay.textContent = "";
      nextChars.forEach((ch) => {
        const span = document.createElement("span");
        span.className = ch === ":" ? "char colon" : "char";
        span.textContent = ch;
        if (animateChanges && ch !== ":") {
          span.classList.add("tick-in");
        }
        timerDisplay.appendChild(span);
      });
    } else {
      const nodes = timerDisplay.children;
      for (let i = 0; i < nextChars.length; i++) {
        const ch = nextChars[i];
        if (prevChars[i] !== ch) {
          const node = nodes[i];
          node.textContent = ch;
          node.className = ch === ":" ? "char colon" : "char";
          if (animateChanges && ch !== ":") {
            // Reiniciar animación numericText solo en los dígitos que cambian
            void node.offsetWidth;
            node.classList.add("tick-in");
          }
        }
      }
    }

    lastRenderedText = text;
  }

  function syncControlsUI() {
    toggleLabel.textContent = isRunning ? "Pausar" : "Iniciar";
    toggleBtn.classList.toggle("is-pink", isRunning);
    toggleBtn.classList.toggle("is-mint", !isRunning);
    resetBtn.disabled = accumulatedMs === 0 && !isRunning;
  }

  function updateDisplay(animate = true) {
    const formatted = formatTime(currentElapsedMs());
    if (formatted !== lastRenderedText) {
      renderTimeText(formatted, animate);
    }
  }

  function startLoop() {
    stopLoop();
    tickTimerId = window.setInterval(() => {
      updateDisplay(true);
    }, 50);
  }

  function stopLoop() {
    if (tickTimerId !== null) {
      window.clearInterval(tickTimerId);
      tickTimerId = null;
    }
  }

  function start() {
    requestScreenWakeLock();
    startedAtMs = Date.now();
    isRunning = true;
    saveState();
    syncControlsUI();
    updateDisplay(false);
    startLoop();
  }

  function pause() {
    if (startedAtMs !== null) {
      accumulatedMs += Math.max(0, Date.now() - startedAtMs);
    }
    startedAtMs = null;
    isRunning = false;
    stopLoop();
    saveState();
    syncControlsUI();
    updateDisplay(false);
  }

  function toggle() {
    triggerHaptic();
    if (isRunning) {
      pause();
    } else {
      start();
    }
  }

  function reset() {
    isRunning = false;
    startedAtMs = null;
    accumulatedMs = 0;
    stopLoop();
    saveState();
    syncControlsUI();
    renderTimeText("00:00", true);
  }

  // --- 5. Aviso inteligente para instalar en Pantalla de Inicio (solo móvil fuera de modo standalone) ---
  function setupInstallHint() {
    if (!installHint || !dismissHintBtn) return;

    const isStandalone =
      window.navigator.standalone === true ||
      window.matchMedia("(display-mode: standalone)").matches;

    let dismissed = false;
    try {
      dismissed = localStorage.getItem(HINT_DISMISSED_KEY) === "1";
    } catch (_) {}

    const isIOSMobile =
      /iPhone|iPad|iPod/i.test(navigator.userAgent) ||
      (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);

    if (!isStandalone && !dismissed && isIOSMobile) {
      installHint.hidden = false;
    }

    dismissHintBtn.addEventListener("click", () => {
      installHint.hidden = true;
      try {
        localStorage.setItem(HINT_DISMISSED_KEY, "1");
      } catch (_) {}
    });
  }

  // --- 6. Eventos y ciclo de vida (equivalente a scenePhase == .active) ---
  toggleBtn.addEventListener("click", toggle);
  resetBtn.addEventListener("click", reset);

  // Solicitar Wake Lock en el primer toque en pantalla por si el navegador exige gesto de usuario
  document.addEventListener(
    "pointerdown",
    () => {
      requestScreenWakeLock();
    },
    { passive: true }
  );

  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") {
      requestScreenWakeLock();
      updateDisplay(false);
    }
  });

  // Inicialización
  renderMeshGradient();
  loadState();
  renderTimeText(formatTime(currentElapsedMs()), false);
  syncControlsUI();
  if (isRunning) {
    startLoop();
  }
  requestScreenWakeLock();
  setupInstallHint();

  // Registro de Service Worker para uso offline sin depender de cobertura en el baño
  if ("serviceWorker" in navigator) {
    window.addEventListener("load", () => {
      navigator.serviceWorker.register("./sw.js").catch(() => {});
    });
  }
})();
