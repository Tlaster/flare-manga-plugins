export const CATEGORIES = [
  { id: "doujinshi", bit: 2, label: "同人志 (Doujinshi)" },
  { id: "manga", bit: 4, label: "漫画 (Manga)" },
  { id: "artistcg", bit: 8, label: "画师 CG (Artist CG)" },
  { id: "gamecg", bit: 16, label: "游戏 CG (Game CG)" },
  { id: "western", bit: 512, label: "欧美 (Western)" },
  { id: "nonh", bit: 256, label: "非成人 (Non-H)" },
  { id: "imageset", bit: 32, label: "图集 (Image Set)" },
  { id: "cosplay", bit: 64, label: "Cosplay" },
  { id: "asianporn", bit: 128, label: "亚洲写真 (Asian Porn)" },
  { id: "misc", bit: 1, label: "杂项 (Misc)" },
];

export const ALL_CATEGORY_BITS = CATEGORIES.map((c) => c.bit);
export const ALL_CATS_MASK = 1023;

export function computeExcludedCatsFromChecked(checkedBits) {
  let shownMask = 0;
  for (const bit of checkedBits) {
    if (Number.isInteger(bit) && bit > 0) {
      shownMask |= bit;
    }
  }
  return ALL_CATS_MASK & ~shownMask;
}

export function extractCheckedFromExcludedCats(excludedCats) {
  const mask = Number.isFinite(Number(excludedCats)) ? Math.max(0, Math.min(ALL_CATS_MASK, Math.trunc(Number(excludedCats)))) : 0;
  return ALL_CATEGORY_BITS.filter((bit) => (mask & bit) === 0);
}
