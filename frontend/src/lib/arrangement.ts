import type { Kit } from "./kit";

export const patternKeys = "ABCDEFGH";
export const maxBars = 32;
export const maxSections = 16;
export const maxRepeats = 8;
export const maxLabel = 32;

export type Section = { name: string; slot: number; bars: number };
export type Arrangement = {
  selected: number;
  bank: (number[] | null)[];
  sections: Section[];
};
export type Bar = { section: number; slot: number; rows: boolean[][] };

/** The selected slot uses the legacy kit lanes. Other slots store one 16-bit step mask per pad. */
export function emptyArrangement(): Arrangement {
  return { selected: 0, bank: Array.from(patternKeys, (_, i) => i === 0 ? null : Array(16).fill(0)), sections: [] };
}

export function readArrangement(value: unknown, pads: unknown[]): Arrangement {
  const invalid = "Invalid arrangement.";
  if (value === undefined) return emptyArrangement();
  if (!value || typeof value !== "object" || !("selected" in value) || typeof value.selected !== "number" ||
    !Number.isInteger(value.selected) || value.selected < 0 || value.selected >= patternKeys.length ||
    !("bank" in value) || !Array.isArray(value.bank) || value.bank.length !== patternKeys.length ||
    !("sections" in value) || !Array.isArray(value.sections) || value.sections.length > maxSections) throw new Error(invalid);
  const bank = value.bank.map((row, slot) => {
    if (row === null && slot === value.selected) return null;
    if (slot === value.selected || !Array.isArray(row) || row.length !== pads.length ||
      !row.every((mask, i) => Number.isInteger(mask) && mask >= 0 && mask <= 65535 && (pads[i] || !mask))) {
      throw new Error(invalid);
    }
    return row;
  });
  let total = 0;
  const sections = value.sections.map((item) => {
    if (typeof item?.name !== "string" || item.name.length > maxLabel || /[\u0000-\u001f]/.test(item.name) ||
      !Number.isInteger(item.slot) || item.slot < 0 || item.slot >= patternKeys.length ||
      !Number.isInteger(item.bars) || item.bars < 1 || item.bars > maxRepeats) throw new Error(invalid);
    total += item.bars;
    return { name: item.name, slot: item.slot, bars: item.bars };
  });
  if (total > maxBars) throw new Error(invalid);
  return { selected: value.selected, bank, sections };
}

export function patternRows(kit: Kit, slot: number) {
  const masks = kit.arrangement.bank[slot];
  return kit.pattern.lanes.map((lane, i) => masks === null ? lane.steps :
    lane.steps.map((_, step) => (masks[i] & (1 << step)) !== 0));
}

export function selectSlot(kit: Kit, slot: number, duplicate = false): Kit {
  const { selected, bank } = kit.arrangement;
  if (slot === selected) return kit;
  const rows = patternRows(kit, duplicate ? selected : slot);
  const next = bank.slice();
  next[selected] = kit.pattern.lanes.map((lane) =>
    lane.steps.reduce((mask, enabled, step) => enabled ? mask | (1 << step) : mask, 0));
  next[slot] = null;
  const lanes = kit.pattern.lanes.map((lane, index) => ({ ...lane, steps: rows[index].slice() }));
  return { ...kit, arrangement: { ...kit.arrangement, bank: next, selected: slot }, pattern: { ...kit.pattern, lanes } };
}

export function timelineBars(kit: Kit): Bar[] {
  return kit.arrangement.sections.flatMap(({ slot, bars }, section) => {
    const rows = patternRows(kit, slot);
    return Array.from({ length: bars }, () => ({ section, slot, rows }));
  });
}
