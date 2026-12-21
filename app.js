(() => {
  "use strict";

  const STORE_KEYS = {
    CONFIG: "akfs_config_v1",
    TARGETS: "akfs_targets_v1",
    PRESETS: "akfs_presets_v1",
    DRAFTS: "akfs_drafts_v1",
    QUEUE: "akfs_queue_v1",
    THEME: "akfs_theme_v1",
  };

  // Defaults synced to Akshaykumar's live Start here sheet
  const DEFAULT_TARGETS = {
    calories: 1914,
    protein: 132,
    carbs: 198,
    fat: 66,
    fiber: 30,
    water: 2.5,
    steps: 10000,
    azm: 45,
    sleepHours: 7.5,
    sleepScore: 85,
    readiness: 65,
    pushups: 200,
    mealCutoff: "20:30",
    targetWeight: 66,
    heightCm: 171,
    startDate: "2026-12-21",
  };

  const DEFAULT_PRESETS = {
    yeast: { p: 25, c: 4, f: 2, fib: 1, k: 134 },
    milk: { p: 25, c: 16, f: 14, fib: 0, k: 290 },
    milkLF: { p: 25, c: 13, f: 0.5, fib: 0, k: 157 },
    paneer: { p: 20, c: 4, f: 18, fib: 0, k: 258 },
    paneerLF: { p: 20, c: 3.5, f: 11, fib: 0, k: 193 },
    soya: { p: 15.6, c: 9.9, f: 0.2, fib: 3.9, k: 104 },
  };

  let state = {
    config: { url: "", token: "", autoLoad: true, clearEmpty: false },
    targets: { ...DEFAULT_TARGETS },
    presets: JSON.parse(JSON.stringify(DEFAULT_PRESETS)),
    drafts: {},
    queue: [],
    undoStack: [],
    currentDate: getLocalISODate(),
    connected: false,
    dayLoadedFromSheet: false,
  };

  const $ = (id) => document.getElementById(id);
  const dailyInputs = () => Array.from(document.querySelectorAll("[data-col]"));

  function getLocalISODate(d = new Date()) {
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, "0");
    const day = String(d.getDate()).padStart(2, "0");
    return `${y}-${m}-${day}`;
  }

  function shiftDate(iso, deltaDays) {
    const [y, m, d] = iso.split("-").map(Number);
    const dt = new Date(y, m - 1, d + deltaDays);
    return getLocalISODate(dt);
  }

  function loadJSON(key, fallback) {
    try {
      const raw = localStorage.getItem(key);
      return raw ? JSON.parse(raw) : fallback;
    } catch {
      return fallback;
    }
  }

  function saveJSON(key, val) {
    try {
      localStorage.setItem(key, JSON.stringify(val));
    } catch {}
  }

  let toastTimer = null;
  function toast(msg, kind = "") {
    const el = $("toast");
    el.textContent = msg;
    el.className = "toast show" + (kind ? " " + kind : "");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove("show"), 3200);
  }

  // ---------- Network (CORS-safe Google Apps Script client) ----------
  async function apiGet(params) {
    if (!state.config.url) throw new Error("Set your Apps Script Web App URL in Sync tab.");
    const u = new URL(state.config.url);
    Object.entries(params).forEach(([k, v]) => {
      if (v !== undefined && v !== null && v !== "") u.searchParams.set(k, String(v));
    });
    if (state.config.token) u.searchParams.set("token", state.config.token);

    const res = await fetch(u.toString(), { method: "GET", redirect: "follow" });
    return parseAppsScriptResponse(res);
  }

  async function apiPost(body) {
    if (!state.config.url) throw new Error("Set your Apps Script Web App URL in Sync tab.");
    const payload = { ...body };
    if (state.config.token) payload.token = state.config.token;

    // text/plain avoids CORS OPTIONS preflight (Apps Script cannot respond to OPTIONS)
    const res = await fetch(state.config.url, {
      method: "POST",
      headers: { "Content-Type": "text/plain;charset=utf-8" },
      body: JSON.stringify(payload),
      redirect: "follow",
    });
    return parseAppsScriptResponse(res);
  }

  async function parseAppsScriptResponse(res) {
    const text = await res.text();
    const trimmed = text.trim();
    if (trimmed.startsWith("<")) {
      throw new Error("Got HTML instead of JSON. Deploy Apps Script with 'Who has access: Anyone' and use the /exec URL.");
    }
    let data;
    try {
      data = JSON.parse(trimmed);
    } catch {
      throw new Error("Invalid JSON from Apps Script: " + trimmed.slice(0, 80));
    }
    if (!data.ok) throw new Error(data.error || "Apps Script returned an error.");
    return data;
  }

  // ---------- Theme ----------
  function applyTheme(t) {
    document.documentElement.setAttribute("data-theme", t);
    localStorage.setItem(STORE_KEYS.THEME, t);
    const label = t === "auto" ? "Auto" : t === "dark" ? "Dark" : "Light";
    $("themeToggleBtn").textContent = "Theme: " + label;
  }

  // ---------- Status Pill ----------
  function updateStatusPill(mode, text) {
    const pill = $("statusPill");
    pill.className = "status-pill " + mode;
    $("statusText").textContent = text;
  }

  function refreshConnectionBadge() {
    if (!state.config.url) {
      updateStatusPill("error", "Setup needed");
    } else if (state.queue.length > 0) {
      updateStatusPill("pending", `${state.queue.length} queued`);
    } else if (state.connected) {
      updateStatusPill("connected", "Connected");
    } else {
      updateStatusPill("pending", "Saved URL");
    }
    const qBox = $("queueBox");
    if (state.queue.length > 0) {
      qBox.classList.remove("hidden");
      $("flushQueueBtn").textContent = `Retry Pending Offline Sync (${state.queue.length})`;
    } else {
      qBox.classList.add("hidden");
    }
  }

  // ---------- Targets UI ----------
  function renderTargets() {
    const t = state.targets;
    $("tgtCalLbl").textContent = "/" + t.calories;
    $("tgtProLbl").textContent = "/" + t.protein + "g";
    $("tgtWatLbl").textContent = "/" + t.water + "L";
    $("tgtPushLbl").textContent = "/" + t.pushups;
    $("t_weight").textContent = "Target " + t.targetWeight;
    $("t_cal").textContent = t.calories;
    $("t_pro").textContent = t.protein;
    $("t_carb").textContent = t.carbs;
    $("t_fat").textContent = t.fat;
    $("t_fiber").textContent = t.fiber;
    $("t_water").textContent = t.water;
    $("t_cutoff").textContent = "≤ " + t.mealCutoff;
    $("t_pushups").textContent = t.pushups;
    $("t_steps").textContent = t.steps;
    $("t_azm").textContent = t.azm;
    $("t_sleepH").textContent = t.sleepHours;
    $("t_sleepS").textContent = t.sleepScore;
    $("t_ready").textContent = t.readiness;
  }

  // ---------- Form Read/Write & Live Stats ----------
  function readFormFields() {
    const out = {};
    dailyInputs().forEach((el) => {
      const col = el.dataset.col;
      if (el.type === "checkbox") {
        out[col] = el.checked;
      } else {
        out[col] = el.value.trim();
      }
    });
    return out;
  }

  function applyFormFields(data, replaceAll = false) {
    dailyInputs().forEach((el) => {
      const col = el.dataset.col;
      const hasKey = Object.prototype.hasOwnProperty.call(data, col);
      if (!hasKey && !replaceAll) return;
      const v = hasKey ? data[col] : "";

      if (el.type === "checkbox") {
        el.checked = v === true || String(v).toLowerCase() === "true";
      } else if (v === null || v === undefined) {
        el.value = "";
      } else {
        el.value = String(v);
      }
    });
    syncVisualControls();
    updateLiveMetrics();
  }

  function syncVisualControls() {
    [
      ["f_hiit", "lbl_hiit"],
      ["f_gym", "lbl_gym"],
      ["f_supp", "lbl_supp"],
    ].forEach(([chkId, lblId]) => {
      $(lblId).classList.toggle("checked", $(chkId).checked);
    });

    document.querySelectorAll("[data-seg-target]").forEach((row) => {
      const targetVal = $(row.dataset.segTarget).value;
      row.querySelectorAll(".seg-btn").forEach((btn) => {
        btn.classList.toggle("active", btn.dataset.val === targetVal);
      });
    });
  }

  function num(id) {
    const v = parseFloat($(id).value);
    return Number.isFinite(v) ? v : 0;
  }

  function setBar(id, val, target, invertColors = false) {
    const pct = target > 0 ? Math.min(100, (val / target) * 100) : 0;
    const el = $(id);
    el.style.width = pct + "%";
    el.className = "";
    if (pct >= 90) el.classList.add(invertColors ? "warn" : "good");
    else if (pct >= 50) el.classList.add("warn");
  }

  function updateLiveMetrics() {
    const t = state.targets;
    const cal = num("f_cal");
    const pro = num("f_pro");
    const carb = num("f_carb");
    const fat = num("f_fat");
    const wat = num("f_water");
    const push = num("f_pushups");
    const macroKcal = Math.round(pro * 4 + carb * 4 + fat * 9);

    $("kpiCal").textContent = Math.round(cal);
    $("kpiPro").innerHTML = `${round1(pro)}<small>g</small>`;
    $("kpiWat").innerHTML = `${round1(wat)}<small>L</small>`;
    $("kpiPush").textContent = Math.round(push);

    setBar("barCal", cal, t.calories, false);
    setBar("barPro", pro, t.protein);
    setBar("barWat", wat, t.water);
    setBar("barPush", push, t.pushups);

    $("macroKcalCheck").textContent = `${macroKcal} kcal`;
    $("macroSplitLbl").textContent = `${round1(pro)} / ${round1(carb)} / ${round1(fat)} g`;

    const mealTime = $("f_mealTime").value;
    if (mealTime) {
      const ok = mealTime <= t.mealCutoff;
      $("cutoffBadge").innerHTML = ok
        ? `<strong style="color:var(--good)">Cutoff ✓ (${mealTime})</strong>`
        : `<strong style="color:var(--warn)">Late (${mealTime} > ${t.mealCutoff})</strong>`;
    } else {
      $("cutoffBadge").innerHTML = `Cutoff: <strong>${t.mealCutoff}</strong>`;
    }

    // Sleep stage strip
    const deep = num("f_deep"), rem = num("f_rem"), light = num("f_light"), awake = num("f_awake");
    const totalS = deep + rem + light + awake;
    $("sleepSumBadge").textContent = `${Math.round(totalS)} min staged`;
    const pct = (x) => (totalS > 0 ? Math.round((x / totalS) * 100) : 0);
    $("segDeep").style.width = pct(deep) + "%";
    $("segRem").style.width = pct(rem) + "%";
    $("segLight").style.width = pct(light) + "%";
    $("segAwake").style.width = pct(awake) + "%";
    $("pctDeep").textContent = pct(deep) + "%";
    $("pctRem").textContent = pct(rem) + "%";
    $("pctLight").textContent = pct(light) + "%";
    $("pctAwake").textContent = pct(awake) + "%";

    // Readiness badge
    const r = $("f_ready").value === "" ? null : num("f_ready");
    const rb = $("readinessBadge");
    if (r === null) {
      rb.textContent = "—";
      rb.className = "badge";
    } else if (r >= 65) {
      rb.textContent = `High (${r})`;
      rb.className = "badge good";
    } else if (r >= 30) {
      rb.textContent = `Moderate (${r})`;
      rb.className = "badge warn";
    } else {
      rb.textContent = `Low (${r})`;
      rb.className = "badge bad";
    }

    // Filled fields count
    const f = readFormFields();
    let count = 0;
    Object.values(f).forEach((v) => {
      if (typeof v === "boolean") { if (v) count++; }
      else if (v !== "") count++;
    });
    const modeNote = state.config.clearEmpty ? "overwrite blanks" : "safe merge";
    $("saveFilledCount").textContent = `${count} fields entered · ${modeNote}`;
    const todayIso = getLocalISODate();
    $("saveDateLabel").textContent = state.currentDate === todayIso ? `Today (${state.currentDate})` : state.currentDate;

    // Weekly WHtR / WHR preview
    updateTapeRatios();
    // Workout pace preview
    updateWorkoutPace();
  }

  function updateTapeRatios() {
    const lw = parseFloat($("b_lw").value);
    const hips = parseFloat($("b_hips").value);
    const h = Number(state.targets.heightCm) || 171;
    let parts = [];
    if (lw > 0 && h > 0) parts.push(`WHtR ${((lw * 2.54) / h).toFixed(2)}`);
    if (lw > 0 && hips > 0) parts.push(`WHR ${(lw / hips).toFixed(2)}`);
    $("ratioBadge").textContent = parts.length ? parts.join(" · ") : "WHtR: —";
  }

  function updateWorkoutPace() {
    const dur = parseFloat($("w_dur").value);
    const dist = parseFloat($("w_dist").value);
    if (dur > 0 && dist > 0) {
      $("paceBadge").textContent = `Pace ${(dur / dist).toFixed(2)} min/km`;
    } else {
      $("paceBadge").textContent = "Training & Workouts";
    }
  }

  function round1(x) {
    return Math.round(x * 10) / 10;
  }

  function saveDraft() {
    state.drafts[state.currentDate] = readFormFields();
    saveJSON(STORE_KEYS.DRAFTS, state.drafts);
  }

  // ---------- Quick Add Actions ----------
  function pushUndo() {
    state.undoStack.push({
      cal: $("f_cal").value,
      pro: $("f_pro").value,
      carb: $("f_carb").value,
      fat: $("f_fat").value,
      fiber: $("f_fiber").value,
      water: $("f_water").value,
      pushups: $("f_pushups").value,
    });
    if (state.undoStack.length > 20) state.undoStack.shift();
  }

  function addMacros(item) {
    pushUndo();
    $("f_cal").value = Math.round(num("f_cal") + (item.k || 0));
    $("f_pro").value = round1(num("f_pro") + (item.p || 0));
    $("f_carb").value = round1(num("f_carb") + (item.c || 0));
    $("f_fat").value = round1(num("f_fat") + (item.f || 0));
    if (item.fib) $("f_fiber").value = round1(num("f_fiber") + item.fib);
    saveDraft();
    updateLiveMetrics();
  }

  function handleQuick(kind) {
    const p = state.presets;
    if (kind === "yeast") {
      addMacros(p.yeast);
      toast(`Added 1 yeast scoop (+${p.yeast.p}g P)`);
    } else if (kind === "milk") {
      const m = $("useLowFatMilk").checked ? p.milkLF : p.milk;
      addMacros(m);
      toast(`Added HP milk (+${m.p}g P)`);
    } else if (kind === "paneer") {
      const pn = $("useLowFatPaneer").checked ? p.paneerLF : p.paneer;
      addMacros(pn);
      toast(`Added 100g paneer (+${pn.p}g P)`);
    } else if (kind === "soya") {
      const sy = p.soya || DEFAULT_PRESETS.soya;
      addMacros(sy);
      toast(`Added 30g soya chunks (+${sy.p}g P)`);
    } else if (kind === "otherP5") {
      pushUndo();
      $("f_pro").value = round1(num("f_pro") + 5);
      saveDraft(); updateLiveMetrics();
      toast("+5g protein added");
    } else if (kind === "otherP10") {
      pushUndo();
      $("f_pro").value = round1(num("f_pro") + 10);
      saveDraft(); updateLiveMetrics();
      toast("+10g protein added");
    } else if (kind === "water25") {
      pushUndo();
      $("f_water").value = round1(num("f_water") + 0.25);
      saveDraft(); updateLiveMetrics();
      toast("+250 ml water added");
    } else if (kind === "water50") {
      pushUndo();
      $("f_water").value = round1(num("f_water") + 0.5);
      saveDraft(); updateLiveMetrics();
      toast("+500 ml water added");
    } else if (kind === "push50") {
      pushUndo();
      $("f_pushups").value = Math.round(num("f_pushups") + 50);
      saveDraft(); updateLiveMetrics();
      toast("+50 pushups logged");
    } else if (kind === "push200") {
      pushUndo();
      $("f_pushups").value = state.targets.pushups || 200;
      saveDraft(); updateLiveMetrics();
      toast("Pushups target hit!");
    }
  }

  // ---------- Smart Clipboard Parser ----------
  function parseSmartPaste(text) {
    const patterns = [
      ["f_steps", /(?:steps?)\s*[:=]?\s*([\d,]+)/i],
      ["f_dist", /(?:dist(?:ance)?)\s*[:=]?\s*([\d.]+)\s*(?:km)?/i],
      ["f_azm", /(?:azm|active\s*zone\s*min(?:utes?)?)\s*[:=]?\s*(\d+)/i],
      ["f_vig", /(?:vigorous|vig\+?peak)\s*[:=]?\s*(\d+)/i],
      ["f_sed", /(?:sedentary|sed)\s*[:=]?\s*([\d.]+)/i],
      ["f_tcal", /(?:total\s*cal(?:ories)?|burn(?:ed)?|tdee)\s*[:=]?\s*([\d,]+)/i],
      ["f_acal", /(?:active\s*cal(?:ories)?)\s*[:=]?\s*([\d,]+)/i],
      ["f_cload", /(?:cardio\s*load|load)\s*[:=]?\s*(\d+)/i],
      ["f_wtload", /(?:target\s*load)\s*[:=]?\s*(\d+)/i],
      ["f_sleepH", /(?:sleep(?:\s*duration)?)\s*[:=]?\s*([\d.]+)\s*h/i],
      ["f_sleepS", /(?:sleep\s*score|score)\s*[:=]?\s*(\d+)/i],
      ["f_deep", /(?:deep)\s*[:=]?\s*(\d+)/i],
      ["f_rem", /(?:rem)\s*[:=]?\s*(\d+)/i],
      ["f_light", /(?:light)\s*[:=]?\s*(\d+)/i],
      ["f_awake", /(?:awake)\s*[:=]?\s*(\d+)/i],
      ["f_nap", /(?:nap)\s*[:=]?\s*(\d+)/i],
      ["f_ready", /(?:readiness|ready)\s*[:=]?\s*(\d+)/i],
      ["f_rhr", /(?:rhr|resting\s*hr)\s*[:=]?\s*(\d+)/i],
      ["f_hrv", /(?:hrv|rmssd)\s*[:=]?\s*(\d+)/i],
      ["f_spo2", /(?:spo2|o2)\s*[:=]?\s*([\d.]+)/i],
      ["f_br", /(?:breathing(?:\s*rate)?|br)\s*[:=]?\s*([\d.]+)/i],
      ["f_temp", /(?:temp|skin\s*temp)\s*[:=]?\s*([+-]?[\d.]+)/i],
      ["f_vo2", /(?:vo2(?:\s*max)?)\s*[:=]?\s*([\d.]+)/i],
    ];
    let filled = 0;
    patterns.forEach(([id, re]) => {
      const m = text.match(re);
      if (m) {
        $(id).value = m[1].replace(/,/g, "");
        filled++;
      }
    });
    if (/optimal/i.test(text)) { $("f_resil").value = "Optimal"; filled++; }
    else if (/balanced/i.test(text)) { $("f_resil").value = "Balanced"; filled++; }
    syncVisualControls();
    saveDraft();
    updateLiveMetrics();
    return filled;
  }

  // ---------- Date Switch & Cloud Load ----------
  async function setActiveDate(iso, tryRemote = true) {
    state.currentDate = iso;
    $("logDate").value = iso;
    $("w_date").value = iso;
    $("m_month").value = iso.slice(0, 7);
    autoSetWeekNumber(iso);

    const draft = state.drafts[iso];
    if (draft) {
      applyFormFields(draft, true);
      $("dayLoadedBadge").textContent = "Local Draft";
      $("dayLoadedBadge").className = "badge";
    } else {
      applyFormFields({}, true);
      $("dayLoadedBadge").textContent = "Blank Day";
      $("dayLoadedBadge").className = "badge";
    }

    if (tryRemote && state.config.url && state.config.autoLoad) {
      await loadDayFromSheet(iso, false);
    }
  }

  function autoSetWeekNumber(iso) {
    const start = state.targets.startDate || "2026-12-21";
    const [sy, sm, sd] = start.split("-").map(Number);
    const [y, m, d] = iso.split("-").map(Number);
    const diffDays = Math.floor((new Date(y, m - 1, d) - new Date(sy, sm - 1, sd)) / 86400000);
    if (diffDays >= 0 && diffDays < 365) {
      $("b_week").value = Math.floor(diffDays / 7) + 1;
    }
  }

  async function loadDayFromSheet(iso, loud = true) {
    try {
      const res = await apiGet({ action: "getDay", date: iso });
      state.connected = true;
      if (res.found && res.data && Object.keys(res.data).length > 0) {
        const merged = { ...(state.drafts[iso] || {}) };
        // Prefer sheet values where present so morning entries show up cleanly
        Object.entries(res.data).forEach(([k, v]) => {
          if (v !== null && v !== undefined && v !== "") merged[k] = v;
        });
        applyFormFields(merged, true);
        state.drafts[iso] = readFormFields();
        saveJSON(STORE_KEYS.DRAFTS, state.drafts);
        $("dayLoadedBadge").textContent = `Synced (Row ${res.row})`;
        $("dayLoadedBadge").className = "badge good";
        if (loud) toast(`Loaded ${iso} from Sheet`, "good");
      } else {
        $("dayLoadedBadge").textContent = "Ready to Log";
        $("dayLoadedBadge").className = "badge";
        if (loud) toast(`No entries yet for ${iso}`);
      }
      refreshConnectionBadge();
    } catch (err) {
      state.connected = false;
      refreshConnectionBadge();
      if (loud) toast(err.message, "bad");
    }
  }

  // ---------- Save Daily / Workout / Body / Monthly ----------
  function enqueue(item) {
    state.queue.push({ ...item, queuedAt: new Date().toISOString() });
    saveJSON(STORE_KEYS.QUEUE, state.queue);
    refreshConnectionBadge();
  }

  async function saveDaily() {
    const fields = readFormFields();
    saveDraft();

    const payload = {
      action: "saveDaily",
      date: state.currentDate,
      clearEmpty: Boolean(state.config.clearEmpty),
      fields,
    };

    if (!state.config.url) {
      toast("Saved locally! Paste your Apps Script URL in Sync tab to push to Google Sheets.", "warn");
      switchTab("sync");
      return;
    }

    const btn = $("saveDailyBtn");
    btn.disabled = true;
    btn.textContent = "Saving...";
    try {
      const res = await apiPost(payload);
      state.connected = true;
      $("dayLoadedBadge").textContent = `Saved (${res.updatedCount} cols)`;
      $("dayLoadedBadge").className = "badge good";
      toast(`Synced ${state.currentDate} → Row ${res.row} (${res.updatedCount} updated)`, "good");
      refreshConnectionBadge();
    } catch (err) {
      enqueue(payload);
      toast(`Saved offline (queued): ${err.message}`, "warn");
    } finally {
      btn.disabled = false;
      btn.textContent = "Save to Sheet";
    }
  }

  async function saveWorkout() {
    const payload = {
      action: "saveWorkout",
      fields: {
        "Date": $("w_date").value,
        "Workout Type": $("w_type").value,
        "Source": $("w_src").value,
        "Start Time": $("w_start").value,
        "Duration (min)": $("w_dur").value,
        "Distance (km)": $("w_dist").value,
        "Avg Cadence (spm)": $("w_cad").value,
        "Elevation Gain (m)": $("w_elev").value,
        "Avg HR (bpm)": $("w_avgHr").value,
        "Max HR (bpm)": $("w_maxHr").value,
        "Active Zone Min": $("w_azm").value,
        "Cardio Load": $("w_load").value,
        "Calories Burned": $("w_cal").value,
        "Light HR (min)": $("w_light").value,
        "Moderate HR (min)": $("w_mod").value,
        "Vigorous HR (min)": $("w_vig").value,
        "Peak HR (min)": $("w_peak").value,
        "RPE (1-10)": $("w_rpe").value,
        "Sets/Reps / Pushups Note": $("w_notes").value,
      },
    };
    const btn = $("saveWorkoutBtn");
    btn.disabled = true;
    try {
      const res = await apiPost(payload);
      toast(`Workout logged → Row ${res.row}!`, "good");
      ["w_dur","w_dist","w_cad","w_elev","w_avgHr","w_maxHr","w_azm","w_load","w_cal","w_light","w_mod","w_vig","w_peak","w_rpe","w_notes"].forEach(id => $(id).value = "");
      updateWorkoutPace();
    } catch (err) {
      enqueue(payload);
      toast(`Queued offline: ${err.message}`, "warn");
    } finally {
      btn.disabled = false;
    }
  }

  async function saveBody() {
    const payload = {
      action: "saveBody",
      week: Number($("b_week").value || 0),
      date: state.currentDate,
      fields: {
        "Body Fat (%)": $("b_bf").value,
        "Upper Waist (in)": $("b_uw").value,
        "Lower Waist (in)": $("b_lw").value,
        "Hips (in)": $("b_hips").value,
        "Chest (in)": $("b_chest").value,
        "Arm L (in)": $("b_armL").value,
        "Arm R (in)": $("b_armR").value,
        "Thigh (in)": $("b_thigh").value,
        "Neck (in)": $("b_neck").value,
        "Notes": $("b_notes").value,
      },
    };
    const btn = $("saveBodyBtn");
    btn.disabled = true;
    try {
      const res = await apiPost(payload);
      toast(`Weekly tape saved → Row ${res.row}!`, "good");
    } catch (err) {
      enqueue(payload);
      toast(`Queued offline: ${err.message}`, "warn");
    } finally {
      btn.disabled = false;
    }
  }

  async function saveMonthly() {
    const payload = {
      action: "saveMonthly",
      month: $("m_month").value,
      fields: {
        "BP Trend (Health Guardian Premium)": $("m_bpTrend").value,
        "Manual BP (Sys/Dia)": $("m_bp").value,
        "Insulin Resistance Trend (Health Guardian Premium)": $("m_irTrend").value,
        "Sleep Breathing Quality (Premium)": $("m_sbq").value,
        "Fasting Glucose (mg/dL)": $("m_glu").value,
        "HbA1c (%)": $("m_hba1c").value,
        "Notes / Lab Follow-up": $("m_notes").value,
      },
    };
    const btn = $("saveMonthlyBtn");
    btn.disabled = true;
    try {
      const res = await apiPost(payload);
      toast(`Monthly check-in saved (${res.month})!`, "good");
    } catch (err) {
      enqueue(payload);
      toast(`Queued offline: ${err.message}`, "warn");
    } finally {
      btn.disabled = false;
    }
  }

  async function flushQueue() {
    if (!state.queue.length || !state.config.url) return;
    const remaining = [];
    let okCount = 0;
    for (const item of state.queue) {
      try {
        await apiPost(item);
        okCount++;
      } catch {
        remaining.push(item);
      }
    }
    state.queue = remaining;
    saveJSON(STORE_KEYS.QUEUE, state.queue);
    refreshConnectionBadge();
    if (okCount) toast(`Synced ${okCount} queued item(s)!`, "good");
    if (remaining.length) toast(`${remaining.length} still queued — check connection`, "warn");
  }

  async function loadRecent() {
    const list = $("recentList");
    if (!state.config.url) {
      const locals = Object.keys(state.drafts).sort().reverse().slice(0, 10);
      if (!locals.length) return;
      list.innerHTML = locals.map((d) => {
        const f = state.drafts[d];
        return `<div class="history-item" data-date="${d}"><div><strong>${d}</strong><div class="history-meta">${f["Calories (kcal)"] || "—"} kcal · ${f["Protein (g)"] || "—"}g P · ${f["Pushups"] || 0} pushups</div></div><span class="badge">Local</span></div>`;
      }).join("");
      list.querySelectorAll(".history-item").forEach((el) => {
        el.onclick = () => { setActiveDate(el.dataset.date, false); switchTab("today"); };
      });
      return;
    }
    try {
      const res = await apiGet({ action: "getRecent", limit: 14 });
      if (!res.days.length) {
        list.innerHTML = `<div class="field-hint">No logged days on Sheet yet.</div>`;
        return;
      }
      list.innerHTML = res.days.map((d) => `
        <div class="history-item" data-date="${d.date}">
          <div>
            <strong>${d.date}</strong>
            <div class="history-meta">${d.weight || "—"} kg · ${d.calories || "—"} kcal · ${d.protein || "—"}g P · ${d.steps || "—"} steps</div>
          </div>
          <span class="badge good">Score ${d.sleepScore || "—"}</span>
        </div>`).join("");
      list.querySelectorAll(".history-item").forEach((el) => {
        el.onclick = () => { setActiveDate(el.dataset.date, true); switchTab("today"); };
      });
    } catch (err) {
      list.innerHTML = `<div class="field-hint">${err.message}</div>`;
    }
  }

  // ---------- Config / Presets / Export ----------
  function loadPresetsToUI() {
    const p = state.presets;
    $("p_yeast_p").value = p.yeast.p;
    $("p_yeast_k").value = p.yeast.k;
    $("p_yeast_cf").value = `${p.yeast.c}/${p.yeast.f}`;
    $("p_milk_p").value = p.milk.p;
    $("p_milk_k").value = p.milk.k;
    $("p_milk_cf").value = `${p.milk.c}/${p.milk.f}`;
    $("p_pan_p").value = p.paneer.p;
    $("p_pan_k").value = p.paneer.k;
    $("p_pan_cf").value = `${p.paneer.c}/${p.paneer.f}`;
    const sy = p.soya || DEFAULT_PRESETS.soya;
    $("p_soya_p").value = sy.p;
    $("p_soya_k").value = sy.k;
    $("p_soya_cf").value = `${sy.c}/${sy.f}`;
  }

  function parseCF(str, fallbackC, fallbackF) {
    const parts = String(str || "").split("/").map(Number);
    return [Number.isFinite(parts[0]) ? parts[0] : fallbackC, Number.isFinite(parts[1]) ? parts[1] : fallbackF];
  }

  function downloadFile(filename, content, mime) {
    const blob = new Blob([content], { type: mime });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = filename;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  }

  function exportCSV() {
    const dates = Object.keys(state.drafts).sort();
    if (!dates.length) return toast("No local drafts to export yet.", "warn");
    const headers = ["Date", ...dailyInputs().map((el) => el.dataset.col)];
    const esc = (v) => `"${String(v ?? "").replace(/"/g, '""')}"`;
    const rows = [headers.map(esc).join(",")];
    dates.forEach((d) => {
      const f = state.drafts[d];
      rows.push([d, ...headers.slice(1).map((h) => f[h] ?? "")].map(esc).join(","));
    });
    downloadFile(`akfitnessspace-backup-${getLocalISODate()}.csv`, rows.join("\n"), "text/csv");
  }

  // ---------- Navigation ----------
  function switchTab(name) {
    document.querySelectorAll(".view").forEach((v) => v.classList.remove("active"));
    document.querySelectorAll(".nav-btn").forEach((b) => b.classList.remove("active"));
    $("view-" + name).classList.add("active");
    document.querySelector(`.nav-btn[data-tab="${name}"]`).classList.add("active");
    $("saveBar").classList.toggle("hidden", name !== "today" && name !== "fitbit");
    if (name === "more") loadRecent();
  }

  // ---------- Init ----------
  function init() {
    // Migrate any legacy fos_*_v1 keys once
    [["fos_config_v1","akfs_config_v1"],["fos_targets_v1","akfs_targets_v1"],["fos_presets_v1","akfs_presets_v1"],["fos_drafts_v1","akfs_drafts_v1"],["fos_queue_v1","akfs_queue_v1"],["fos_theme_v1","akfs_theme_v1"]].forEach(([oldK, newK]) => {
      try { if (!localStorage.getItem(newK) && localStorage.getItem(oldK)) localStorage.setItem(newK, localStorage.getItem(oldK)); } catch {}
    });
    state.config = { ...state.config, ...loadJSON(STORE_KEYS.CONFIG, {}) };
    state.targets = { ...DEFAULT_TARGETS, ...loadJSON(STORE_KEYS.TARGETS, {}) };
    state.presets = { ...DEFAULT_PRESETS, ...loadJSON(STORE_KEYS.PRESETS, {}) };
    state.drafts = loadJSON(STORE_KEYS.DRAFTS, {});
    state.queue = loadJSON(STORE_KEYS.QUEUE, []);

    const savedTheme = localStorage.getItem(STORE_KEYS.THEME) || "auto";
    applyTheme(savedTheme);

    $("s_url").value = state.config.url || "";
    $("s_token").value = state.config.token || "";
    $("s_autoLoad").checked = state.config.autoLoad !== false;
    $("s_clearEmpty").checked = Boolean(state.config.clearEmpty);

    renderTargets();
    loadPresetsToUI();
    refreshConnectionBadge();
    setActiveDate(state.currentDate, Boolean(state.config.url));

    // Nav listeners
    document.querySelectorAll(".nav-btn").forEach((btn) => {
      btn.addEventListener("click", () => switchTab(btn.dataset.tab));
    });
    $("statusPill").addEventListener("click", () => switchTab("sync"));

    // Sub-tabs on More
    document.querySelectorAll(".sub-tab").forEach((btn) => {
      btn.addEventListener("click", () => {
        document.querySelectorAll(".sub-tab").forEach((b) => b.classList.remove("active"));
        document.querySelectorAll(".sub-panel").forEach((p) => p.classList.remove("active"));
        btn.classList.add("active");
        $("sub-" + btn.dataset.sub).classList.add("active");
      });
    });

    // Date bar
    $("prevDayBtn").addEventListener("click", () => setActiveDate(shiftDate(state.currentDate, -1)));
    $("nextDayBtn").addEventListener("click", () => setActiveDate(shiftDate(state.currentDate, 1)));
    $("todayBtn").addEventListener("click", () => setActiveDate(getLocalISODate()));
    $("logDate").addEventListener("change", (e) => {
      if (e.target.value) setActiveDate(e.target.value);
    });

    // Live form bindings
    dailyInputs().forEach((el) => {
      const ev = el.type === "checkbox" || el.tagName === "SELECT" ? "change" : "input";
      el.addEventListener(ev, () => {
        syncVisualControls();
        saveDraft();
        updateLiveMetrics();
      });
    });

    // Segmented controls
    document.querySelectorAll("[data-seg-target]").forEach((row) => {
      row.querySelectorAll(".seg-btn").forEach((btn) => {
        btn.addEventListener("click", () => {
          const inp = $(row.dataset.segTarget);
          inp.value = inp.value === btn.dataset.val ? "" : btn.dataset.val;
          syncVisualControls();
          saveDraft();
          updateLiveMetrics();
        });
      });
    });

    // Quick add & Undo
    document.querySelectorAll("[data-quick]").forEach((btn) => {
      btn.addEventListener("click", () => handleQuick(btn.dataset.quick));
    });
    $("undoQuickBtn").addEventListener("click", () => {
      const prev = state.undoStack.pop();
      if (!prev) return toast("Nothing to undo");
      $("f_cal").value = prev.cal;
      $("f_pro").value = prev.pro;
      $("f_carb").value = prev.carb;
      $("f_fat").value = prev.fat;
      $("f_fiber").value = prev.fiber;
      $("f_water").value = prev.water;
      $("f_pushups").value = prev.pushups;
      saveDraft();
      updateLiveMetrics();
      toast("Reverted last quick-add");
    });

    $("syncMacroKcalBtn").addEventListener("click", () => {
      const k = Math.round(num("f_pro") * 4 + num("f_carb") * 4 + num("f_fat") * 9);
      $("f_cal").value = k;
      saveDraft();
      updateLiveMetrics();
      toast(`Set Calories to ${k} kcal`);
    });

    // Smart paste
    $("smartParseBtn").addEventListener("click", () => {
      const n = parseSmartPaste($("smartPasteBox").value);
      toast(n ? `Auto-filled ${n} Fitbit field(s)` : "No recognized metrics found", n ? "good" : "warn");
    });
    $("clearPasteBtn").addEventListener("click", () => { $("smartPasteBox").value = ""; });

    // Body ratio & workout pace live updates
    ["b_lw", "b_hips"].forEach((id) => $(id).addEventListener("input", updateTapeRatios));
    ["w_dur", "w_dist"].forEach((id) => $(id).addEventListener("input", updateWorkoutPace));

    // Action buttons
    $("saveDailyBtn").addEventListener("click", saveDaily);
    $("saveWorkoutBtn").addEventListener("click", saveWorkout);
    $("saveBodyBtn").addEventListener("click", saveBody);
    $("saveMonthlyBtn").addEventListener("click", saveMonthly);
    $("flushQueueBtn").addEventListener("click", flushQueue);
    $("refreshRecentBtn").addEventListener("click", loadRecent);

    // Sync config
    $("saveConfigBtn").addEventListener("click", async () => {
      state.config.url = $("s_url").value.trim();
      state.config.token = $("s_token").value.trim();
      state.config.autoLoad = $("s_autoLoad").checked;
      state.config.clearEmpty = $("s_clearEmpty").checked;
      saveJSON(STORE_KEYS.CONFIG, state.config);
      updateLiveMetrics();
      try {
        const res = await apiGet({ action: "ping" });
        state.connected = true;
        refreshConnectionBadge();
        toast(`Connected to "${res.sheetName}" (${res.timeZone})!`, "good");
      } catch (err) {
        state.connected = false;
        refreshConnectionBadge();
        toast(err.message, "bad");
      }
    });

    $("s_autoLoad").addEventListener("change", () => {
      state.config.autoLoad = $("s_autoLoad").checked;
      saveJSON(STORE_KEYS.CONFIG, state.config);
    });
    $("s_clearEmpty").addEventListener("change", () => {
      state.config.clearEmpty = $("s_clearEmpty").checked;
      saveJSON(STORE_KEYS.CONFIG, state.config);
      updateLiveMetrics();
    });

    $("pullTargetsBtn").addEventListener("click", async () => {
      try {
        const res = await apiGet({ action: "targets" });
        state.targets = { ...DEFAULT_TARGETS, ...res.targets };
        saveJSON(STORE_KEYS.TARGETS, state.targets);
        renderTargets();
        updateLiveMetrics();
        toast("Pulled live targets from 'Start here'!", "good");
      } catch (err) {
        toast(err.message, "bad");
      }
    });

    $("loadDayBtn").addEventListener("click", () => loadDayFromSheet(state.currentDate, true));

    $("savePresetsBtn").addEventListener("click", () => {
      const [yc, yf] = parseCF($("p_yeast_cf").value, 4, 2);
      const [mc, mf] = parseCF($("p_milk_cf").value, 16, 14);
      const [pc, pf] = parseCF($("p_pan_cf").value, 4, 18);
      const [sc, sf] = parseCF($("p_soya_cf").value, 9.9, 0.2);
      state.presets = {
        ...state.presets,
        yeast: { p: num("p_yeast_p"), k: num("p_yeast_k"), c: yc, f: yf, fib: 1 },
        milk: { p: num("p_milk_p"), k: num("p_milk_k"), c: mc, f: mf, fib: 0 },
        paneer: { p: num("p_pan_p"), k: num("p_pan_k"), c: pc, f: pf, fib: 0 },
        soya: { p: num("p_soya_p"), k: num("p_soya_k"), c: sc, f: sf, fib: 3.9 },
      };
      saveJSON(STORE_KEYS.PRESETS, state.presets);
      toast("Custom presets saved!", "good");
    });

    $("themeToggleBtn").addEventListener("click", () => {
      const cur = localStorage.getItem(STORE_KEYS.THEME) || "auto";
      applyTheme(cur === "auto" ? "dark" : cur === "dark" ? "light" : "auto");
    });

    $("exportJsonBtn").addEventListener("click", () => {
      downloadFile(`akfitnessspace-backup-${getLocalISODate()}.json`, JSON.stringify({ targets: state.targets, presets: state.presets, drafts: state.drafts }, null, 2), "application/json");
    });
    $("exportCsvBtn").addEventListener("click", exportCSV);

    window.addEventListener("online", () => {
      if (state.queue.length > 0 && state.config.url) flushQueue();
    });

    if ("serviceWorker" in navigator) {
      navigator.serviceWorker.register("./sw.js").catch(() => {});
    }
  }

  document.addEventListener("DOMContentLoaded", init);
})();
