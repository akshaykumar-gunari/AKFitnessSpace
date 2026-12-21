/**
 * AKFitnessSpace (Akshaykumar Gunari) — Google Apps Script Backend
 * Paste into your Google Sheet via: Extensions → Apps Script
 * Deploy as Web App:
 *   - Execute as: Me
 *   - Who has access: Anyone
 *
 * Security (optional, recommended for public GitHub Pages URLs):
 *   Set SECRET_TOKEN below (or in Project Settings → Script Properties → SECRET_TOKEN).
 *   Leave empty ("") to disable token checks while testing.
 */

const SECRET_TOKEN = ""; // Optional passcode. Must match "Passcode" in app Settings if set.

const SHEET_NAMES = {
  START: "Start here",
  DAILY: "Daily log",
  WORKOUTS: "Training & Workouts",
  BODY: "Body & Monthly Vitals",
};

// Formula / auto-calculated columns that must NEVER be overwritten
const FORMULA_COLS_DAILY = new Set([
  "date",
  "day",
  "week #",
  "month #",
  "7d avg weight",
  "macro kcal check",
  "meal cutoff met?",
]);

const CHECKBOX_COLS_DAILY = new Set([
  "morning hiit",
  "evening gym / band",
  "supplements taken",
]);

const FORMULA_COLS_WORKOUT = new Set([
  "avg pace (min/km)",
]);

const FORMULA_COLS_BODY = new Set([
  "week #",
  "date",
  "avg weight (kg)",
  "est. lean mass (kg)",
  "est. fat mass (kg)",
  "waist-to-height ratio",
  "waist-to-hip ratio",
]);

// ---------- Entrypoints ----------

function doGet(e) {
  try {
    const p = (e && e.parameter) || {};
    if (!checkAuth_(p.token)) {
      return jsonOut_({ ok: false, error: "Unauthorized: invalid passcode token." });
    }

    const action = (p.action || "ping").toLowerCase();
    const ss = SpreadsheetApp.getActiveSpreadsheet();

    if (action === "ping") {
      return jsonOut_({
        ok: true,
        sheetName: ss.getName(),
        timeZone: ss.getSpreadsheetTimeZone(),
        serverTime: Utilities.formatDate(new Date(), ss.getSpreadsheetTimeZone(), "yyyy-MM-dd HH:mm:ss"),
      });
    }

    if (action === "targets") {
      return jsonOut_({ ok: true, targets: readTargets_(ss) });
    }

    if (action === "getday") {
      const dateStr = String(p.date || "").trim();
      if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) {
        return jsonOut_({ ok: false, error: "Invalid date format. Use YYYY-MM-DD." });
      }
      return jsonOut_(readDailyRow_(ss, dateStr));
    }

    if (action === "getrecent") {
      const limit = Math.min(30, Math.max(1, Number(p.limit) || 14));
      return jsonOut_(readRecentDays_(ss, limit));
    }

    return jsonOut_({ ok: false, error: "Unknown GET action: " + action });
  } catch (err) {
    return jsonOut_({ ok: false, error: String(err && err.message ? err.message : err) });
  }
}

function doPost(e) {
  const lock = LockService.getScriptLock();
  const locked = lock.tryLock(15000);
  if (!locked) {
    return jsonOut_({ ok: false, error: "Sheet is busy. Please retry in a few seconds." });
  }

  try {
    if (!e || !e.postData || !e.postData.contents) {
      return jsonOut_({ ok: false, error: "Empty POST body." });
    }

    let payload;
    try {
      payload = JSON.parse(e.postData.contents);
    } catch (parseErr) {
      return jsonOut_({ ok: false, error: "Invalid JSON payload." });
    }

    if (!checkAuth_(payload.token)) {
      return jsonOut_({ ok: false, error: "Unauthorized: invalid passcode token." });
    }

    const action = String(payload.action || "saveDaily").toLowerCase();
    const ss = SpreadsheetApp.getActiveSpreadsheet();

    if (action === "savedaily") {
      return jsonOut_(saveDailyRow_(ss, payload));
    }
    if (action === "saveworkout") {
      return jsonOut_(saveWorkoutRow_(ss, payload));
    }
    if (action === "savebody") {
      return jsonOut_(saveBodyRow_(ss, payload));
    }
    if (action === "savemonthly") {
      return jsonOut_(saveMonthlyRow_(ss, payload));
    }

    return jsonOut_({ ok: false, error: "Unknown POST action: " + action });
  } catch (err) {
    return jsonOut_({ ok: false, error: String(err && err.message ? err.message : err) });
  } finally {
    lock.releaseLock();
  }
}

// ---------- Auth & Helpers ----------

function getConfiguredToken_() {
  try {
    const prop = PropertiesService.getScriptProperties().getProperty("SECRET_TOKEN");
    if (prop && prop.trim()) return prop.trim();
  } catch (_) {}
  return SECRET_TOKEN.trim();
}

function checkAuth_(incomingToken) {
  const expected = getConfiguredToken_();
  if (!expected) return true;
  return String(incomingToken || "").trim() === expected;
}

function jsonOut_(obj) {
  return ContentService
    .createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}

function norm_(s) {
  return String(s || "").trim().toLowerCase().replace(/\s+/g, " ");
}

function formatDateCell_(val, tz) {
  if (val instanceof Date && !isNaN(val.getTime())) {
    return Utilities.formatDate(val, tz, "yyyy-MM-dd");
  }
  const s = String(val || "").trim();
  if (/^\d{4}-\d{2}-\d{2}/.test(s)) return s.slice(0, 10);
  return s;
}

function formatTimeCell_(val, tz) {
  if (val instanceof Date && !isNaN(val.getTime())) {
    return Utilities.formatDate(val, tz, "HH:mm");
  }
  const s = String(val || "").trim();
  const m = s.match(/(\d{1,2}):(\d{2})/);
  if (m) return m[1].padStart(2, "0") + ":" + m[2];
  return s;
}

function findHeaderRow_(sheet, requiredHeaders, maxRows, maxCols) {
  const rCount = Math.min(maxRows || 40, sheet.getLastRow());
  const cCount = Math.min(maxCols || 60, sheet.getLastColumn());
  if (rCount < 1 || cCount < 1) return null;

  const grid = sheet.getRange(1, 1, rCount, cCount).getValues();
  for (let r = 0; r < grid.length; r++) {
    const rowNorm = grid[r].map(norm_);
    const allFound = requiredHeaders.every(req => rowNorm.indexOf(norm_(req)) !== -1);
    if (allFound) {
      const colMap = {};
      for (let c = 0; c < rowNorm.length; c++) {
        if (rowNorm[c] && !(rowNorm[c] in colMap)) {
          colMap[rowNorm[c]] = c + 1; // 1-based column index
        }
      }
      return { headerRow: r + 1, colMap, rawHeaders: grid[r] };
    }
  }
  return null;
}

// ---------- Start here Targets ----------

function readTargets_(ss) {
  const sheet = ss.getSheetByName(SHEET_NAMES.START);
  if (!sheet) return {};
  const tz = ss.getSpreadsheetTimeZone();
  const vals = sheet.getRange(1, 1, Math.min(45, sheet.getLastRow()), Math.min(6, sheet.getLastColumn())).getValues();

  const labelToKey = {
    "daily calories target (kcal)": "calories",
    "protein target (g)": "protein",
    "carbs target (g)": "carbs",
    "fat target (g)": "fat",
    "fiber target (g)": "fiber",
    "water / hydration target (l)": "water",
    "daily steps target": "steps",
    "active zone minutes target": "azm",
    "active zone minutes target (min/day)": "azm",
    "sleep duration target (h)": "sleepHours",
    "sleep score target": "sleepScore",
    "daily readiness target": "readiness",
    "training days / week target": "trainingDays",
    "pushups target (/day)": "pushups",
    "last meal cutoff time": "mealCutoff",
    "target weight (kg)": "targetWeight",
    "starting weight (kg)": "startWeight",
    "height (cm)": "heightCm",
    "age (years)": "age",
    "primary goal": "goal",
    "start date": "startDate",
  };

  const out = {};
  for (let r = 0; r < vals.length; r++) {
    for (let c = 0; c < vals[r].length - 1; c++) {
      const k = labelToKey[norm_(vals[r][c])];
      if (!k) continue;
      let v = vals[r][c + 1];
      if (k === "mealCutoff") {
        v = formatTimeCell_(v, tz);
      } else if (k === "startDate") {
        v = formatDateCell_(v, tz);
      } else if (typeof v === "string") {
        v = v.trim();
      }
      if (v !== "" && v !== null && v !== undefined) {
        out[k] = v;
      }
    }
  }
  return out;
}

// ---------- Daily log ----------

function findDailyRowIndex_(sheet, headerInfo, dateStr, tz) {
  const dateCol = headerInfo.colMap["date"];
  const startRow = headerInfo.headerRow + 1;
  const lastRow = sheet.getLastRow();
  if (lastRow < startRow) return -1;

  const dates = sheet.getRange(startRow, dateCol, lastRow - startRow + 1, 1).getValues();
  for (let i = 0; i < dates.length; i++) {
    if (formatDateCell_(dates[i][0], tz) === dateStr) {
      return startRow + i;
    }
  }
  return -1;
}

function readDailyRow_(ss, dateStr) {
  const sheet = ss.getSheetByName(SHEET_NAMES.DAILY);
  if (!sheet) return { ok: false, error: 'Tab "' + SHEET_NAMES.DAILY + '" not found.' };

  const tz = ss.getSpreadsheetTimeZone();
  const info = findHeaderRow_(sheet, ["Date", "Weight (kg)", "Calories (kcal)"], 12, 60);
  if (!info) return { ok: false, error: "Could not locate header row in Daily log." };

  const rowIdx = findDailyRowIndex_(sheet, info, dateStr, tz);
  if (rowIdx === -1) {
    return { ok: true, found: false, date: dateStr, data: {} };
  }

  const rowVals = sheet.getRange(rowIdx, 1, 1, info.rawHeaders.length).getValues()[0];
  const data = {};
  for (let c = 0; c < info.rawHeaders.length; c++) {
    const header = String(info.rawHeaders[c] || "").trim();
    if (!header) continue;
    const hNorm = norm_(header);
    let val = rowVals[c];
    if (val instanceof Date) {
      val = hNorm === "date" ? formatDateCell_(val, tz) : formatTimeCell_(val, tz);
    }
    if (hNorm === "meal cutoff met?" || hNorm === "7d avg weight" || hNorm === "macro kcal check") {
      data[header] = val === "" ? null : val;
    } else if (val !== "" && val !== null && val !== undefined) {
      data[header] = val;
    }
  }

  return { ok: true, found: true, row: rowIdx, date: dateStr, data };
}

function readRecentDays_(ss, limit) {
  const sheet = ss.getSheetByName(SHEET_NAMES.DAILY);
  if (!sheet) return { ok: false, error: 'Tab "' + SHEET_NAMES.DAILY + '" not found.' };

  const tz = ss.getSpreadsheetTimeZone();
  const info = findHeaderRow_(sheet, ["Date", "Weight (kg)", "Calories (kcal)"], 12, 60);
  if (!info) return { ok: false, error: "Could not locate header row in Daily log." };

  const startRow = info.headerRow + 1;
  const lastRow = sheet.getLastRow();
  if (lastRow < startRow) return { ok: true, days: [] };

  const grid = sheet.getRange(startRow, 1, lastRow - startRow + 1, info.rawHeaders.length).getValues();
  const cm = info.colMap;
  const get = (row, name) => {
    const col = cm[norm_(name)];
    return col ? row[col - 1] : "";
  };

  const logged = [];
  for (let i = 0; i < grid.length; i++) {
    const r = grid[i];
    const hasData = [
      "Weight (kg)", "Calories (kcal)", "Protein (g)", "Steps", "Sleep Duration (h)",
      "Sleep Score", "Daily Readiness (0-100)", "Resting HR (bpm)", "Pushups",
    ].some(k => get(r, k) !== "" && get(r, k) !== null);
    const hasChecks = Boolean(get(r, "Morning HIIT")) || Boolean(get(r, "Evening Gym / Band")) || Boolean(get(r, "Supplements Taken"));

    if (hasData || hasChecks) {
      logged.push({
        date: formatDateCell_(get(r, "Date"), tz),
        weight: get(r, "Weight (kg)"),
        calories: get(r, "Calories (kcal)"),
        protein: get(r, "Protein (g)"),
        water: get(r, "Water (L)"),
        steps: get(r, "Steps"),
        sleepHours: get(r, "Sleep Duration (h)"),
        sleepScore: get(r, "Sleep Score"),
        readiness: get(r, "Daily Readiness (0-100)"),
        rhr: get(r, "Resting HR (bpm)"),
        hrv: get(r, "HRV RMSSD (ms)"),
        pushups: get(r, "Pushups"),
        hiit: Boolean(get(r, "Morning HIIT")),
        gym: Boolean(get(r, "Evening Gym / Band")),
      });
    }
  }

  logged.sort((a, b) => (a.date < b.date ? 1 : -1));
  return { ok: true, days: logged.slice(0, limit) };
}

function saveDailyRow_(ss, payload) {
  const sheet = ss.getSheetByName(SHEET_NAMES.DAILY);
  if (!sheet) return { ok: false, error: 'Tab "' + SHEET_NAMES.DAILY + '" not found.' };

  const tz = ss.getSpreadsheetTimeZone();
  const dateStr = String(payload.date || "").trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) {
    return { ok: false, error: "Invalid date format. Use YYYY-MM-DD." };
  }

  const fields = payload.fields || {};
  const clearEmpty = Boolean(payload.clearEmpty);
  const info = findHeaderRow_(sheet, ["Date", "Weight (kg)", "Calories (kcal)"], 12, 60);
  if (!info) return { ok: false, error: "Could not locate header row in Daily log." };

  const rowIdx = findDailyRowIndex_(sheet, info, dateStr, tz);
  if (rowIdx === -1) {
    return {
      ok: false,
      error: "Date " + dateStr + " was not found in Daily log. Check your Start Date on 'Start here'.",
    };
  }

  let updatedCount = 0;
  const skipped = [];

  for (const rawKey of Object.keys(fields)) {
    const keyNorm = norm_(rawKey);
    if (FORMULA_COLS_DAILY.has(keyNorm)) {
      skipped.push(rawKey);
      continue;
    }
    const colIdx = info.colMap[keyNorm];
    if (!colIdx) continue;

    let val = fields[rawKey];

    // Checkbox handling
    if (CHECKBOX_COLS_DAILY.has(keyNorm)) {
      if (val === undefined || val === null || val === "") {
        if (!clearEmpty) continue;
        val = false;
      } else {
        val = val === true || String(val).toLowerCase() === "true";
      }
      sheet.getRange(rowIdx, colIdx).setValue(val);
      updatedCount++;
      continue;
    }

    // Blank handling (preserve existing morning/evening cells during partial merge!)
    if (val === "" || val === null || val === undefined) {
      if (clearEmpty) {
        sheet.getRange(rowIdx, colIdx).clearContent();
        updatedCount++;
      }
      continue;
    }

    // Time field formatting
    if (keyNorm === "last meal time") {
      const m = String(val).match(/^(\d{1,2}):(\d{2})/);
      if (m) {
        const hhmm = m[1].padStart(2, "0") + ":" + m[2];
        const cell = sheet.getRange(rowIdx, colIdx);
        cell.setValue(hhmm);
        cell.setNumberFormat("HH:mm");
        updatedCount++;
        continue;
      }
    }

    // Parse numeric strings cleanly
    if (typeof val === "string" && val.trim() !== "" && !isNaN(Number(val)) &&
        keyNorm !== "caffeine / coffee" && keyNorm !== "notes") {
      val = Number(val);
    }

    sheet.getRange(rowIdx, colIdx).setValue(val);
    updatedCount++;
  }

  SpreadsheetApp.flush();

  // Read back calculated columns for instant feedback in mobile UI
  const readBack = readDailyRow_(ss, dateStr);
  return {
    ok: true,
    row: rowIdx,
    date: dateStr,
    updatedCount,
    skipped,
    calculated: {
      week: readBack.data["Week #"],
      avgWeight7d: readBack.data["7d Avg Weight"],
      macroKcal: readBack.data["Macro kcal Check"],
      cutoffMet: readBack.data["Meal Cutoff Met?"],
    },
  };
}

// ---------- Training & Workouts (Part C Session Log) ----------

function saveWorkoutRow_(ss, payload) {
  const sheet = ss.getSheetByName(SHEET_NAMES.WORKOUTS);
  if (!sheet) return { ok: false, error: 'Tab "' + SHEET_NAMES.WORKOUTS + '" not found.' };

  const info = findHeaderRow_(sheet, ["Date", "Workout Type", "Start Time", "Duration (min)"], 50, 30);
  if (!info) return { ok: false, error: "Could not locate Workout Session Log header row." };

  const dateCol = info.colMap["date"];
  const startRow = info.headerRow + 1;
  const maxScan = Math.max(startRow + 65, sheet.getLastRow() + 1);
  const existingDates = sheet.getRange(startRow, dateCol, maxScan - startRow + 1, 1).getValues();

  let targetRow = -1;
  for (let i = 0; i < existingDates.length; i++) {
    if (String(existingDates[i][0] || "").trim() === "") {
      targetRow = startRow + i;
      break;
    }
  }
  if (targetRow === -1) targetRow = sheet.getLastRow() + 1;

  const fields = payload.fields || {};
  let updatedCount = 0;
  for (const rawKey of Object.keys(fields)) {
    const keyNorm = norm_(rawKey);
    if (FORMULA_COLS_WORKOUT.has(keyNorm)) continue;
    const colIdx = info.colMap[keyNorm];
    if (!colIdx) continue;
    let val = fields[rawKey];
    if (val === "" || val === null || val === undefined) continue;
    if (typeof val === "string" && !isNaN(Number(val)) &&
        keyNorm !== "date" && keyNorm !== "start time" && keyNorm !== "sets/reps / pushups note") {
      val = Number(val);
    }
    const cell = sheet.getRange(targetRow, colIdx);
    cell.setValue(val);
    if (keyNorm === "date") cell.setNumberFormat("yyyy-mm-dd");
    if (keyNorm === "start time") cell.setNumberFormat("HH:mm");
    updatedCount++;
  }

  SpreadsheetApp.flush();
  return { ok: true, row: targetRow, updatedCount };
}

// ---------- Body & Monthly Vitals ----------

function saveBodyRow_(ss, payload) {
  const sheet = ss.getSheetByName(SHEET_NAMES.BODY);
  if (!sheet) return { ok: false, error: 'Tab "' + SHEET_NAMES.BODY + '" not found.' };

  const tz = ss.getSpreadsheetTimeZone();
  const info = findHeaderRow_(sheet, ["Week #", "Date", "Lower Waist (in)"], 25, 25);
  if (!info) return { ok: false, error: "Could not locate Weekly Body Measurements header row." };

  const weekNum = Number(payload.week || 0);
  const dateStr = String(payload.date || "").trim();
  const startRow = info.headerRow + 1;
  const maxRows = Math.min(60, sheet.getLastRow() - startRow + 1);
  if (maxRows < 1) return { ok: false, error: "No week rows found." };

  const weekCol = info.colMap["week #"];
  const dateCol = info.colMap["date"];
  const rangeVals = sheet.getRange(startRow, Math.min(weekCol, dateCol), maxRows, Math.abs(dateCol - weekCol) + 1).getValues();

  let targetRow = -1;
  for (let i = 0; i < rangeVals.length; i++) {
    const rowWeek = Number(sheet.getRange(startRow + i, weekCol).getValue());
    const rowDate = formatDateCell_(sheet.getRange(startRow + i, dateCol).getValue(), tz);
    if ((weekNum > 0 && rowWeek === weekNum) || (dateStr && rowDate === dateStr)) {
      targetRow = startRow + i;
      break;
    }
  }

  // Fallback: match week window containing dateStr
  if (targetRow === -1 && /^\d{4}-\d{2}-\d{2}$/.test(dateStr)) {
    const targetMs = new Date(dateStr + "T00:00:00").getTime();
    for (let i = 0; i < maxRows; i++) {
      const rd = formatDateCell_(sheet.getRange(startRow + i, dateCol).getValue(), tz);
      if (/^\d{4}-\d{2}-\d{2}$/.test(rd)) {
        const startMs = new Date(rd + "T00:00:00").getTime();
        if (targetMs >= startMs && targetMs < startMs + 7 * 86400000) {
          targetRow = startRow + i;
          break;
        }
      }
    }
  }

  if (targetRow === -1) {
    return { ok: false, error: "Matching week not found in Body & Monthly Vitals." };
  }

  const fields = payload.fields || {};
  let updatedCount = 0;
  for (const rawKey of Object.keys(fields)) {
    const keyNorm = norm_(rawKey);
    if (FORMULA_COLS_BODY.has(keyNorm)) continue;
    const colIdx = info.colMap[keyNorm];
    if (!colIdx) continue;
    let val = fields[rawKey];
    if (val === "" || val === null || val === undefined) continue;
    if (typeof val === "string" && !isNaN(Number(val)) && keyNorm !== "notes") {
      val = Number(val);
    }
    sheet.getRange(targetRow, colIdx).setValue(val);
    updatedCount++;
  }

  SpreadsheetApp.flush();
  return { ok: true, row: targetRow, updatedCount };
}

function saveMonthlyRow_(ss, payload) {
  const sheet = ss.getSheetByName(SHEET_NAMES.BODY);
  if (!sheet) return { ok: false, error: 'Tab "' + SHEET_NAMES.BODY + '" not found.' };

  const tz = ss.getSpreadsheetTimeZone();
  const info = findHeaderRow_(sheet, ["Month", "Fasting Glucose (mg/dL)", "HbA1c (%)"], 90, 20);
  if (!info) return { ok: false, error: "Could not locate Monthly Clinical & Health Guardian header row." };

  const monthPrefix = String(payload.month || "").trim().slice(0, 7); // YYYY-MM
  if (!/^\d{4}-\d{2}$/.test(monthPrefix)) {
    return { ok: false, error: "Invalid month format. Use YYYY-MM." };
  }

  const monthCol = info.colMap["month"];
  const startRow = info.headerRow + 1;
  let targetRow = -1;
  for (let i = 0; i < 15 && startRow + i <= sheet.getLastRow(); i++) {
    const val = formatDateCell_(sheet.getRange(startRow + i, monthCol).getValue(), tz);
    if (val.startsWith(monthPrefix)) {
      targetRow = startRow + i;
      break;
    }
  }
  if (targetRow === -1) {
    return { ok: false, error: "Month " + monthPrefix + " not found in Body & Monthly Vitals." };
  }

  const skip = new Set(["month", "avg rhr (bpm)", "avg hrv (ms)", "avg sleep score", "avg spo2 (%)"]);
  const fields = payload.fields || {};
  let updatedCount = 0;
  for (const rawKey of Object.keys(fields)) {
    const keyNorm = norm_(rawKey);
    if (skip.has(keyNorm)) continue;
    const colIdx = info.colMap[keyNorm];
    if (!colIdx) continue;
    let val = fields[rawKey];
    if (val === "" || val === null || val === undefined) continue;
    if (typeof val === "string" && !isNaN(Number(val)) &&
        keyNorm !== "manual bp (sys/dia)" && keyNorm !== "notes / lab follow-up") {
      val = Number(val);
    }
    sheet.getRange(targetRow, colIdx).setValue(val);
    updatedCount++;
  }

  SpreadsheetApp.flush();
  return { ok: true, row: targetRow, month: monthPrefix, updatedCount };
}
