import { connectSettings } from "./sdk.mjs";
import {
  CATEGORIES,
  computeExcludedCatsFromChecked,
  extractCheckedFromExcludedCats,
} from "./helpers.mjs";

const form = document.getElementById("settings-form");
const catGrid = document.getElementById("category-grid");
const favSlotSelect = document.getElementById("defaultFavSlot");
const toplistSelect = document.getElementById("defaultToplistPeriod");
const preferJpInput = document.getElementById("preferJapaneseTitle");
const bypassCwInput = document.getElementById("bypassContentWarning");
const directionSelect = document.getElementById("readingDirection");
const loadOriginalInput = document.getElementById("loadOriginal");
const useMpvInput = document.getElementById("useMpv");
const clearCacheBtn = document.getElementById("clear-cache-btn");
const statusEl = document.getElementById("status");

function setStatus(text) {
  if (statusEl) statusEl.textContent = text;
}

function renderCategories(checkedBits) {
  const checkedSet = new Set(checkedBits);
  catGrid.textContent = "";
  for (const cat of CATEGORIES) {
    const label = document.createElement("label");
    label.className = "cat-item";
    const input = document.createElement("input");
    input.type = "checkbox";
    input.value = String(cat.bit);
    input.checked = checkedSet.has(cat.bit);
    const span = document.createElement("span");
    span.textContent = cat.label;
    label.append(input, span);
    catGrid.append(label);
  }
}

function renderFavSlots(names, selectedSlot) {
  favSlotSelect.textContent = "";
  for (let i = 0; i < 10; i += 1) {
    const opt = document.createElement("option");
    opt.value = String(i);
    const label = Array.isArray(names) && names[i] ? `${i}: ${names[i]}` : `Favorites ${i}`;
    opt.textContent = label;
    if (i === selectedSlot) opt.selected = true;
    favSlotSelect.append(opt);
  }
}

async function loadLatestFavNames(sdk) {
  try {
    const snap = await sdk.storage.open("cache_favnames").read();
    let newest = null;
    for (const val of Object.values(snap.values || {})) {
      if (val && Array.isArray(val.names) && val.names.length === 10) {
        if (!newest || (val.updatedAt || 0) > (newest.updatedAt || 0)) {
          newest = val;
        }
      }
    }
    return newest ? newest.names : null;
  } catch {
    return null;
  }
}

async function init() {
  setStatus("正在读取配置...");
  let sdk;
  try {
    sdk = await connectSettings();
  } catch (err) {
    setStatus(`连接 Flare 设置桥失败：${err?.message || err}`);
    return;
  }

  const optionsStore = sdk.storage.open("options");
  let snapshot = await optionsStore.read();
  const vals = snapshot.values || {};

  const excludedCats = typeof vals.excludedCats === "number" ? vals.excludedCats : 0;
  const defaultFavSlot = typeof vals.defaultFavSlot === "number" ? vals.defaultFavSlot : 0;
  const favNames = await loadLatestFavNames(sdk);

  renderCategories(extractCheckedFromExcludedCats(excludedCats));
  renderFavSlots(favNames, defaultFavSlot);
  toplistSelect.value = typeof vals.defaultToplistPeriod === "string" ? vals.defaultToplistPeriod : "15";
  preferJpInput.checked = typeof vals.preferJapaneseTitle === "boolean" ? vals.preferJapaneseTitle : true;
  bypassCwInput.checked = typeof vals.bypassContentWarning === "boolean" ? vals.bypassContentWarning : true;
  directionSelect.value = typeof vals.readingDirection === "string" ? vals.readingDirection : "rtl";
  loadOriginalInput.checked = Boolean(vals.loadOriginal);
  useMpvInput.checked = Boolean(vals.useMpv);
  setStatus("");

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    setStatus("正在保存...");
    const checkedBits = Array.from(catGrid.querySelectorAll("input[type='checkbox']:checked")).map((el) =>
      Number(el.value),
    );
    const next = {
      excludedCats: computeExcludedCatsFromChecked(checkedBits),
      defaultFavSlot: Number(favSlotSelect.value) || 0,
      defaultToplistPeriod: toplistSelect.value || "15",
      preferJapaneseTitle: Boolean(preferJpInput.checked),
      bypassContentWarning: Boolean(bypassCwInput.checked),
      readingDirection: directionSelect.value || "rtl",
      loadOriginal: Boolean(loadOriginalInput.checked),
      useMpv: Boolean(useMpvInput.checked),
    };
    try {
      const latest = await optionsStore.read();
      snapshot = await optionsStore.write({ set: next }, { expectedRevision: latest.revision });
      setStatus("设置已保存。");
    } catch (err) {
      setStatus(`保存失败：${err?.message || err}`);
    }
  });

  clearCacheBtn.addEventListener("click", async () => {
    setStatus("正在清除缓存...");
    try {
      for (const ns of ["cache_gallery", "cache_nl"]) {
        const store = sdk.storage.open(ns);
        const snap = await store.read();
        const keys = Object.keys(snap.values || {});
        if (keys.length) {
          await store.write({ remove: keys }, { expectedRevision: snap.revision });
        }
      }
      setStatus("已清除画廊与重载节点缓存。");
    } catch (err) {
      setStatus(`清除缓存失败：${err?.message || err}`);
    }
  });
}

init();
