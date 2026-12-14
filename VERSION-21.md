# SpoolVault 21 · Inventory usability and keyboard access

Unpublished development source. Original Firebase configuration retained. Use isolated fixtures only. No deployment, changes to Firestore rules or changes to cloud restore and replacement locks.

Find spool opens Inventory, clears filters and focuses the search field. Combine terms across brand, colour, material, notes, code and location. T1 through T9 search actual tool assignments. Standard Inventory navigation retains filters. Location shortcuts clear unrelated filters.

Under Which spool can finish this print?, enter slicer grams including waste and an optional reserve in grams. Blank reserve means zero. Both fields support two decimal places. The filter considers active rolls with enough remaining weight, including an exact fit. Spare grams are calculated after the reserve. No stock is deducted. This checks weight only. Use material and search filters for other requirements.

The scale form focuses gross weight, displays net weight, rejects gross below tare and net above 10,000g, and warns that saving a true zero marks the roll finished. Scale and spool forms support Escape and keyboard focus return. The header wraps, common controls have larger targets, and navigation, filters and sorting expose their current state to assistive technology.

131 automated tests passed, including rendered JSDOM tests for navigation, weight boundaries, cancellation and focus. App TypeScript, Vite build and the in-process Firestore emulator regression suite passed. The offline cache still lacks @types/jsdom for full project type checking. A clean locked install, real browser and screen reader checks and normal two-client Firebase SDK testing remain outstanding.
