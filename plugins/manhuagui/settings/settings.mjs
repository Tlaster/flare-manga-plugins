import { connectSettings } from "./sdk.mjs";

const form = document.querySelector("#settings-form");
const showR18Input = document.querySelector("#showR18");
const imageCdnSelect = document.querySelector("#imageCdn");
const directionSelect = document.querySelector("#readingDirection");
const saveButton = document.querySelector("#save-btn");
const statusEl = document.querySelector("#status");

function setStatus(message, kind) {
  statusEl.textContent = message;
  statusEl.className = kind ? `status ${kind}` : "status";
}

function normalizeImageCdn(value) {
  return value === "i" || value === "cf" || value === "auto" ? value : "auto";
}

function normalizeDirection(value) {
  return value === "rtl" || value === "ltr" || value === "webtoon" ? value : "rtl";
}

async function init() {
  saveButton.disabled = true;
  try {
    const sdk = await connectSettings();
    const store = sdk.storage.open("options");
    let snapshot = await store.read(["showR18", "imageCdn", "readingDirection"]);

    showR18Input.checked = snapshot.values.showR18 === true;
    imageCdnSelect.value = normalizeImageCdn(snapshot.values.imageCdn);
    directionSelect.value = normalizeDirection(snapshot.values.readingDirection);
    saveButton.disabled = false;

    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      saveButton.disabled = true;
      setStatus("正在保存…", "");
      const nextValues = {
        showR18: showR18Input.checked,
        imageCdn: normalizeImageCdn(imageCdnSelect.value),
        readingDirection: normalizeDirection(directionSelect.value),
      };
      try {
        const result = await store.write(
          { set: nextValues },
          { expectedRevision: snapshot.revision },
        );
        snapshot = { values: nextValues, revision: result.revision };
        setStatus("设置已保存。", "ok");
      } catch (error) {
        if (error && error.code === "storage.conflict") {
          snapshot = await store.read(["showR18", "imageCdn", "readingDirection"]);
          showR18Input.checked = snapshot.values.showR18 === true;
          imageCdnSelect.value = normalizeImageCdn(snapshot.values.imageCdn);
          directionSelect.value = normalizeDirection(snapshot.values.readingDirection);
          setStatus("设置已在别处更新，已刷新最新值，请重新保存。", "err");
        } else {
          setStatus(error && error.message ? error.message : "保存失败", "err");
        }
      } finally {
        saveButton.disabled = false;
      }
    });
  } catch (error) {
    setStatus(error && error.message ? error.message : "无法连接到 Flare 设置桥接", "err");
  }
}

init();
