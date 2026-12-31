# Composer UI Test Checklist

Open `apps/composer/composer.html` and verify the changes from commit `f2504538` (`vb_picking`).

## Importing & New Document
- [ ] **Files ▾ → New Empty Document:** Clears producers and layers cleanly (keeps current symmetry) with no leftover `composer_empty` slot.
- [ ] **Files ▾ → Import Producers / Visualizers…:** Pick a local `.json` (plus `.json.bin` if it has binary data), toggle **All / Producers only / Visualizers only**, test editable IDs & collision renames (e.g. `gs → gs2`), and hit `Ctrl+Z` / `Ctrl+Y` to confirm one-step atomic Undo/Redo.
- [ ] **Files ▾ → Import from Presets…:** Browse the 42-pack preset library, filter by name, import a legacy preset (e.g. Gray-Scott, SymPix, SymDraw, or SymChaos `433[4]_01`), and verify symmetry/background stay unchanged unless checked.
- [ ] **Paste JSON:** Click **Paste JSON** in the Import dialog (or `+ → Paste JSON snippet…` / `Paste layer JSON…`) and parse/import a snippet.
- [ ] **Drag-and-drop & Files menu:** Drag a `.json` (+ optional `.json.bin`) onto **Producers** or **Visual**, and right-click a `.json` in **Files** → **Import into current document…**.
- [ ] **Always saves with `producers`:** Save a 0- or 1-producer Composer doc and check that JSON uses `params.pattern.producers`.

## Export / Copy Snippets
- [ ] **Producers right-click:** **Export producer (.json)…**, **Export producer + linked layers…**, and **Copy producer JSON**.
- [ ] **Visual right-click:** **Export layer (.json)…** and **Copy layer JSON**.

## Badges & Panel Controls
- [ ] **Producers bar & badges:** Check **Import…**, **Pause all / Resume all / Init all**, heavy-PDE count (`≥512`), `own` tag, linked layer count (`1L` / `⚠ no layer`), grid size, and live `ms` timing (with **Windows → Timing…** enabled).
- [ ] **Visual badges & warnings:** Check `sourceProducer` tags, `(missing)` / `(off)` / `⚠ mix` flags, and `Color Tiles` `source producer` option.
- [ ] **Per-app window layout:** Move/resize **Visual**, **Symmetry**, or **Transforms** in Composer and confirm another SymmHub app keeps its own positions.

## Blend Modes, Solo, Pose Helpers & Style Transfer
- [ ] **Blend modes:** Change `blend` (`normal`, `add`, `screen`, `multiply`, `lighten`, `subtract`) in any layer’s settings — verify row tag shows non-`normal` modes, no black halos on transparent areas, and clean save/reload.
- [ ] **Solo (`Alt+click` eye or right-click → Solo / Unsolo):** Test on both **Producers** and **Visual**; verify `SOLO` tag appears and Unsolo restores previous visibility states.
- [ ] **Pattern box helpers (Producers):** Test **Shared→Own**, **Own→Shared**, **Match…**, and **Reset** (both buttons and right-click menu), plus Undo/Redo.
- [ ] **Copy / Paste Style (Field layers):** Right-click a `VisualizationField` → **Copy Style**, then **Paste Style** on another Field layer — confirm palette/colormap/inks/wave/gain copy over without changing `sourceProducer`, `fieldId`, `opacity`, or `blend`.
