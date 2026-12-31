(() => {
  "use strict";

  // Configuración visual de los 4 temas (matrices 3x3 sobre [0,1]x[0,1])
  const THEMES = {
    "oled-black": {
      metaColor: "#000000",
      grid: null, // Apaga el canvas por completo: negro OLED #000000 puro
    },
    "oled-sky-yellow": {
      // Celeste pastel y amarillo pastel flotando suavemente por encima de una capa negra OLED (#000000)
      metaColor: "#000000",
      grid: [
        [[58, 146, 194], [28, 78, 108], [0, 0, 0]],
        [[0, 0, 0], [0, 0, 0], [0, 0, 0]],
        [[0, 0, 0], [84, 76, 36], [146, 134, 68]],
      ],
    },
    "green-purple": {
      // Verde esmeralda/menta y morado
      metaColor: "#3D1D66",
      grid: [
        [[91, 36, 145], [37, 168, 110], [110, 47, 176]],
        [[44, 194, 126], [62, 28, 102], [53, 201, 134]],
        [[122, 56, 194], [36, 158, 103], [81, 32, 132]],
      ],
    },
    original: {
      // ShamBooBackground original de ContentView.swift
      metaColor: "#D59DCE",
      grid: [
        [[0xc7, 0x9d, 0xe3], [0xe3, 0x9d, 0xb9], [0xc7, 0x9d, 0xe3]],
        [[0x9d, 0xe3, 0xc7], [0xb9, 0xe3, 0x9d], [0x9d, 0xe3, 0xc7]],
        [[0xe3, 0x9d, 0xb9], [0x9d, 0xe3, 0xc7], [0xb9, 0xe3, 0x9d]],
      ],
    },
  };

  const STORAGE_KEY = "shamboo_timer_state_v1";
  const THEME_STORAGE_KEY = "shamboo_theme_v1";
  const HINT_DISMISSED_KEY = "shamboo_install_hint_dismissed_v1";

  const meshCanvas = document.getElementById("mesh-bg");
  const metaThemeColor = document.getElementById("meta-theme-color");
  const timerDisplay = document.getElementById("timer-display");
  const resetBtn = document.getElementById("reset-btn");
  const toggleBtn = document.getElementById("toggle-btn");
  const toggleLabel = document.getElementById("toggle-label");
  const hapticLabel = document.getElementById("haptic-label");
  const installHint = document.getElementById("install-hint");
  const dismissHintBtn = document.getElementById("dismiss-hint");

  const themeDrawer = document.getElementById("theme-drawer");
  const drawerBackdrop = document.getElementById("drawer-backdrop");
  const drawerCloseBtn = document.getElementById("drawer-close");
  const edgeLeftBtn = document.getElementById("edge-left");
  const edgeRightBtn = document.getElementById("edge-right");
  const themeButtons = Array.from(document.querySelectorAll(".theme-option"));

  let currentThemeId = "oled-black";
  let isRunning = false;
  let accumulatedMs = 0;
  let startedAtMs = null;
  let tickTimerId = null;
  let lastRenderedText = "00:00";
  let wakeLockSentinel = null;

  let drawerOpen = false;
  let drawerSide = "right"; // "left" o "right"

  // --- 1. Renderizado del MeshGradient / Capa OLED ---
  function smoothstep(t) {
    return t * t * (3 - 2 * t);
  }

  function lerp(a, b, t) {
    return a + (b - a) * t;
  }

  function sampleMesh(grid, u, v) {
    const gx = Math.min(1.999999, Math.max(0, u * 2));
    const gy = Math.min(1.999999, Math.max(0, v * 2));
    const ix = Math.floor(gx);
    const iy = Math.floor(gy);
    const tx = smoothstep(gx - ix);
    const ty = smoothstep(gy - iy);

    const c00 = grid[iy][ix];
    const c10 = grid[iy][ix + 1];
    const c01 = grid[iy + 1][ix];
    const c11 = grid[iy + 1][ix + 1];

    const r = lerp(lerp(c00[0], c10[0], tx), lerp(c01[0], c11[0], tx), ty);
    const g = lerp(lerp(c00[1], c10[1], tx), lerp(c01[1], c11[1], tx), ty);
    const b = lerp(lerp(c00[2], c10[2], tx), lerp(c01[2], c11[2], tx), ty);
    return [Math.round(r), Math.round(g), Math.round(b)];
  }

  function renderMeshForTheme(themeId) {
    if (!meshCanvas) return;
    const theme = THEMES[themeId] || THEMES["oled-black"];
    if (!theme.grid) {
      return;
    }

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
        const [r, g, b] = sampleMesh(theme.grid, u, v);
        data[ptr++] = r;
        data[ptr++] = g;
        data[ptr++] = b;
        data[ptr++] = 255;
      }
    }
    ctx.putImageData(img, 0, 0);
  }

  function applyTheme(themeId, persist = true) {
    const validId = THEMES[themeId] ? themeId : "oled-black";
    currentThemeId = validId;

    document.documentElement.setAttribute("data-theme", validId);
    if (metaThemeColor) {
      metaThemeColor.setAttribute("content", THEMES[validId].metaColor);
    }

    renderMeshForTheme(validId);

    themeButtons.forEach((btn) => {
      const isSelected = btn.getAttribute("data-theme-id") === validId;
      btn.setAttribute("aria-checked", isSelected ? "true" : "false");
    });

    if (persist) {
      persistThemeEverywhere(validId);
    }
  }

  function readCookieTheme() {
    try {
      const match = document.cookie.match(/(?:^|;\s*)shamboo_theme_v1=([^;]+)/);
      if (match) {
        const val = decodeURIComponent(match[1]);
        if (THEMES[val]) return val;
      }
    } catch (_) {}
    return null;
  }

  function writeCookieTheme(themeId) {
    try {
      document.cookie = `${THEME_STORAGE_KEY}=${encodeURIComponent(themeId)}; max-age=315360000; path=/; SameSite=Lax`;
    } catch (_) {}
  }

  function openPrefsDB() {
    return new Promise((resolve, reject) => {
      if (!("indexedDB" in window)) {
        reject(new Error("No IndexedDB"));
        return;
      }
      const req = indexedDB.open("shamboo_prefs_db", 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains("prefs")) {
          db.createObjectStore("prefs");
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }

  function writeIDBTheme(themeId) {
    openPrefsDB()
      .then((db) => {
        const tx = db.transaction("prefs", "readwrite");
        tx.objectStore("prefs").put(themeId, THEME_STORAGE_KEY);
        tx.oncomplete = () => db.close();
      })
      .catch(() => {});
  }

  function readIDBTheme() {
    return openPrefsDB().then(
      (db) =>
        new Promise((resolve) => {
          const tx = db.transaction("prefs", "readonly");
          const req = tx.objectStore("prefs").get(THEME_STORAGE_KEY);
          req.onsuccess = () => {
            db.close();
            const val = req.result;
            resolve(typeof val === "string" && THEMES[val] ? val : null);
          };
          req.onerror = () => {
            db.close();
            resolve(null);
          };
        })
    );
  }

  function persistThemeEverywhere(themeId) {
    try {
      localStorage.setItem(THEME_STORAGE_KEY, themeId);
    } catch (_) {}
    writeCookieTheme(themeId);
    writeIDBTheme(themeId);
    if (navigator.storage && typeof navigator.storage.persist === "function") {
      navigator.storage.persist().catch(() => {});
    }
  }

  function getSyncSavedTheme() {
    try {
      const raw = localStorage.getItem(THEME_STORAGE_KEY);
      if (raw && THEMES[raw]) {
        return raw;
      }
    } catch (_) {}
    return readCookieTheme();
  }

  function loadSavedTheme() {
    const syncSaved = getSyncSavedTheme();
    if (syncSaved) {
      applyTheme(syncSaved, false);
      // Asegurar que las 3 capas de almacenamiento estén sincronizadas
      persistThemeEverywhere(syncSaved);
      return;
    }

    applyTheme("oled-black", false);

    // Si localStorage y cookie estaban vacíos, comprobar respaldo en IndexedDB
    readIDBTheme()
      .then((idbSaved) => {
        if (idbSaved && idbSaved !== currentThemeId) {
          applyTheme(idbSaved, true);
        }
      })
      .catch(() => {});
  }

  // --- 2. Panel lateral deslizable desde cualquiera de los dos laterales ---
  function setDrawerSide(side) {
    drawerSide = side === "left" ? "left" : "right";
    themeDrawer.classList.toggle("side-left", drawerSide === "left");
    themeDrawer.classList.toggle("side-right", drawerSide === "right");
  }

  function openDrawer(side) {
    if (side) {
      setDrawerSide(side);
    }
    drawerOpen = true;
    themeDrawer.style.transform = "";
    drawerBackdrop.hidden = false;
    // Forzar reflujo para animar opacidad suavemente
    void drawerBackdrop.offsetWidth;
    drawerBackdrop.classList.add("is-visible");
    themeDrawer.classList.add("is-open");
    themeDrawer.setAttribute("aria-hidden", "false");
  }

  function closeDrawer() {
    drawerOpen = false;
    themeDrawer.style.transform = "";
    themeDrawer.classList.remove("is-open");
    themeDrawer.setAttribute("aria-hidden", "true");
    drawerBackdrop.classList.remove("is-visible");
    window.setTimeout(() => {
      if (!drawerOpen) {
        drawerBackdrop.hidden = true;
      }
    }, 260);
  }

  function setupEdgeSwipeGestures() {
    let tracking = false;
    let engaged = false;
    let startX = 0;
    let startY = 0;
    let activeSide = "right";
    let mode = "open"; // "open" o "close"
    let drawerWidth = 300;

    function onTouchStart(e) {
      if (e.touches.length !== 1) return;
      const touch = e.touches[0];
      const vw = window.innerWidth;

      startX = touch.clientX;
      startY = touch.clientY;
      engaged = false;
      drawerWidth = themeDrawer.offsetWidth || Math.min(310, vw * 0.84);

      if (!drawerOpen) {
        // Ignorar si toca directamente sobre un botón de control inferior salvo arrastre claro
        const fromLeftEdge = startX <= Math.max(96, vw * 0.28);
        const fromRightEdge = startX >= vw - Math.max(96, vw * 0.28);
        if (!fromLeftEdge && !fromRightEdge) {
          tracking = false;
          return;
        }
        activeSide = fromLeftEdge ? "left" : "right";
        mode = "open";
        tracking = true;
      } else {
        activeSide = drawerSide;
        mode = "close";
        tracking = true;
      }
    }

    function onTouchMove(e) {
      if (!tracking || e.touches.length !== 1) return;
      const touch = e.touches[0];
      const dx = touch.clientX - startX;
      const dy = touch.clientY - startY;

      if (!engaged) {
        if (Math.abs(dy) > 22 && Math.abs(dy) > Math.abs(dx)) {
          tracking = false;
          return;
        }
        if (Math.abs(dx) < 14) {
          return;
        }

        if (mode === "open") {
          // Deslizar desde el lateral hacia dentro:
          // lateral izquierdo -> hacia la derecha (dx > 0)
          // lateral derecho   -> hacia la izquierda (dx < 0)
          const inward =
            (activeSide === "left" && dx > 0) ||
            (activeSide === "right" && dx < 0);
          if (!inward) {
            tracking = false;
            return;
          }
          setDrawerSide(activeSide);
          drawerBackdrop.hidden = false;
        } else {
          // Cerrar deslizando hacia el borde exterior correspondiente
          const outward =
            (activeSide === "left" && dx < 0) ||
            (activeSide === "right" && dx > 0);
          if (!outward) {
            return;
          }
        }

        engaged = true;
        themeDrawer.classList.add("is-dragging");
      }

      if (engaged) {
        if (e.cancelable) {
          e.preventDefault();
        }
        let progress = 0; // 0 = cerrado, 1 = abierto
        if (mode === "open") {
          const dist = activeSide === "left" ? dx : -dx;
          progress = Math.min(1, Math.max(0, dist / drawerWidth));
        } else {
          const dist = activeSide === "left" ? -dx : dx;
          progress = Math.min(1, Math.max(0, 1 - dist / drawerWidth));
        }

        const hiddenOffset = (1 - progress) * 100;
        const signedPct = activeSide === "left" ? -hiddenOffset : hiddenOffset;
        themeDrawer.style.transform = `translate3d(${signedPct}%, 0, 0)`;
        drawerBackdrop.style.opacity = String(progress);
      }
    }

    function onTouchEnd(e) {
      if (!tracking) return;
      tracking = false;

      if (!engaged) return;
      themeDrawer.classList.remove("is-dragging");
      drawerBackdrop.style.opacity = "";

      const touch = e.changedTouches[0];
      const dx = touch ? touch.clientX - startX : 0;

      if (mode === "open") {
        const inwardDist = activeSide === "left" ? dx : -dx;
        if (inwardDist > Math.min(64, drawerWidth * 0.24)) {
          triggerHaptic();
          openDrawer(activeSide);
        } else {
          closeDrawer();
        }
      } else {
        const outwardDist = activeSide === "left" ? -dx : dx;
        if (outwardDist > Math.min(56, drawerWidth * 0.2)) {
          closeDrawer();
        } else {
          openDrawer(activeSide);
        }
      }
      engaged = false;
    }

    document.addEventListener("touchstart", onTouchStart, { passive: true });
    document.addEventListener("touchmove", onTouchMove, { passive: false });
    document.addEventListener("touchend", onTouchEnd, { passive: true });
    document.addEventListener("touchcancel", onTouchEnd, { passive: true });
  }

  // --- 3. Screen Wake Lock (pantalla encendida sin tocar la sesión de audio / Spotify) ---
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
    } catch (_) {}
  }

  // --- 4. Respuesta háptica ---
  function triggerHaptic() {
    try {
      if (hapticLabel) {
        hapticLabel.click();
      }
      if (typeof navigator.vibrate === "function") {
        navigator.vibrate(18);
      }
    } catch (_) {}
  }

  // --- 5. Lógica del cronómetro ---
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
    toggleBtn.classList.toggle("is-running", isRunning);
    toggleBtn.classList.toggle("is-idle", !isRunning);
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

  // --- 6. Aviso de instalación ---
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

  // --- 7. Eventos ---
  toggleBtn.addEventListener("click", toggle);
  resetBtn.addEventListener("click", reset);

  edgeLeftBtn.addEventListener("click", () => {
    triggerHaptic();
    openDrawer("left");
  });
  edgeRightBtn.addEventListener("click", () => {
    triggerHaptic();
    openDrawer("right");
  });
  drawerCloseBtn.addEventListener("click", closeDrawer);
  drawerBackdrop.addEventListener("click", closeDrawer);

  themeButtons.forEach((btn) => {
    btn.addEventListener("click", () => {
      const id = btn.getAttribute("data-theme-id");
      if (id) {
        triggerHaptic();
        applyTheme(id, true);
      }
    });
  });

  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && drawerOpen) {
      closeDrawer();
    }
  });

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

  window.addEventListener("pageshow", () => {
    const saved = getSyncSavedTheme();
    if (saved && saved !== currentThemeId) {
      applyTheme(saved, false);
    }
  });

  window.addEventListener("storage", (e) => {
    if (e.key === THEME_STORAGE_KEY && e.newValue && THEMES[e.newValue] && e.newValue !== currentThemeId) {
      applyTheme(e.newValue, false);
    }
  });

  // Inicialización
  loadSavedTheme();
  loadState();
  renderTimeText(formatTime(currentElapsedMs()), false);
  syncControlsUI();
  if (isRunning) {
    startLoop();
  }
  setupEdgeSwipeGestures();
  requestScreenWakeLock();
  setupInstallHint();

  // Service Worker con actualización automática limpia al recibir nueva versión
  if ("serviceWorker" in navigator) {
    let refreshing = false;
    const hadController = Boolean(navigator.serviceWorker.controller);

    navigator.serviceWorker.addEventListener("controllerchange", () => {
      if (hadController && !refreshing && !isRunning) {
        refreshing = true;
        window.location.reload();
      }
    });

    window.addEventListener("load", () => {
      navigator.serviceWorker
        .register("./sw.js")
        .then((reg) => {
          reg.update().catch(() => {});
        })
        .catch(() => {});
    });
  }
})();
