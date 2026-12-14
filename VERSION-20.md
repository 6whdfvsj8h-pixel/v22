# SpoolVault 20 · Optical colour planning

Unpublished development source. The original Firebase configuration remains in place. Use isolated fixtures. No changes to rules or safety locks in this version.

In Color Blending, choose a catalogue target or custom hex, enter a planned weight in 0.1g increments and optionally filter out insufficient stock. Only an identical recorded hex triggers the exact-code banner. Suggestions use one roll or pairs with matching material names and filament diameters. The six closest estimates use weighted RGB distance. Lower scores mean closer screen colours. Layer order, translucency, backing, lighting and purge quantities can change the result. Verify material compatibility and per-roll grams in the slicer before printing.

Printed swatches record one to three distinct rolls, ordered from bottom to top, with layers, grams, layer height, observed colour and notes. Search by sample code, spool, colour, material or notes. Download a plain-text sample label or export the records as JSON. Saved recipes flag changed or unavailable rolls. Neither planning nor logging a sample changes stock.

The swatch book lives in browser storage separately for each account and dataset, demonstration inventory or local mode. It does not sync or appear in inventory backups. The JSON export is for reference, with no import function. Clearing browser storage loses these records.

125 automated tests passed including a rendered React form round trip in JSDOM and a synthetic 118-roll calculation. App TypeScript, Vite build and isolated in-process Firestore emulator regression tests passed. Full-project type checking still lacks the JSDOM declarations in the offline dependency cache. Physical swatches, real browser downloads and normal two-browser Firebase SDK integration remain unverified.
