import { describe, expect, it } from "vite-plus/test";

import { isPageKey, type KeyPlace } from "./keys";

const leftAlone: KeyPlace = { consumed: false, inField: false, t3Open: false };
const pressed = (key: string) => ({ key, isComposing: false });

describe("isPageKey", () => {
  it("is a character or Escape T3 left alone, with no field focused and nothing of T3's open", () => {
    for (const key of ["g", "i", "j", "J", "1", "/", "?", ".", "Escape"]) {
      expect(isPageKey(pressed(key), leftAlone), key).toBe(true);
    }
  });

  it("is never a key typed into a field, one T3 used, or one pressed while T3 has something open", () => {
    for (const place of [{ inField: true }, { consumed: true }, { t3Open: true }]) {
      for (const key of ["j", "Escape"]) {
        expect(
          isPageKey(pressed(key), { ...leftAlone, ...place }),
          `${key} ${Object.keys(place)}`,
        ).toBe(false);
      }
    }
  });

  it("leaves d and m to T3, and the named keys to the frame", () => {
    for (const key of [
      "d",
      "m",
      "D",
      "M",
      "Enter",
      "Tab",
      " ",
      "ArrowDown",
      "F6",
      "Shift",
      "Dead",
    ]) {
      expect(isPageKey(pressed(key), leftAlone), key).toBe(false);
    }
  });

  it("waits for a composition to end", () => {
    expect(isPageKey({ key: "j", isComposing: true }, leftAlone)).toBe(false);
  });
});
