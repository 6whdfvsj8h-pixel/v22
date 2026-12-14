import { CostConfigState, SpoolRecord } from '../types';
import {
  calculateSpoolDaysLasted,
  getEffectiveSpoolPriceGbp,
  isActiveSpool,
  resolveSpoolEnteredDate,
  resolveSpoolFinishedDate,
} from './filamentLogic';

export const LIFESPAN_EXTENSION_HEADERS = [
  'Date Entered',
  'Date Finished',
  'Days Lasted',
] as const;

export const FINISHED_ARCHIVE_HEADERS = [
  'Spool Code',
  'Brand',
  'Material',
  'Color Name',
  'Color Hex',
  'Initial Weight (g)',
  'Empty Spool Tare (g)',
  'Diameter (mm)',
  'Nozzle Temp (C)',
  'Bed Temp (C)',
  'Est. Cost (GBP)',
  'Last Dried Date',
  'Notes',
  'Last Modified By',
  'Archived At',
  ...LIFESPAN_EXTENSION_HEADERS,
] as const;

export const DEFAULT_ARCHIVE_SHEET_TITLE = 'SpoolVault Finished Spools Archive';
export const DEFAULT_ARCHIVE_TAB_NAME = 'Finished Spools';

/**
 * Returns true if a spool is considered Finished (status 2, remainingWeightG <= 0, or location "Finished").
 */
export function isFinishedSpool(spool: SpoolRecord): boolean {
  return !isActiveSpool(spool);
}

/**
 * Filters a spool catalog down to currently Finished spools, sorted numerically by spool code.
 */
export function getFinishedSpools(spools: SpoolRecord[]): SpoolRecord[] {
  return spools
    .filter(isFinishedSpool)
    .sort((a, b) =>
      String(a.spoolCode || '').localeCompare(String(b.spoolCode || ''), undefined, { numeric: true })
    );
}

/**
 * Neutralizes spreadsheet formula prefixes (=, +, @) on arbitrary text fields so user notes
 * or brand strings never accidentally execute as formulas in Google Sheets.
 */
function sanitizeSheetTextCell(raw: string | null | undefined): string {
  const val = String(raw ?? '').replace(/\r\n/g, ' ').replace(/[\r\n]/g, ' ').trim();
  if (!val) return '';
  if (/^[=+@]/.test(val)) {
    return `'${val}`;
  }
  return val;
}

function escapeGoogleSheetsCsvCell(val: string | number): string {
  const str = String(val ?? '');
  if (str.includes(',') || str.includes('"') || str.includes('\n') || str.includes('\r')) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

/**
 * Formats currently Finished spools into 2D row values suitable for Google Sheets API
 * `values:append` calls (matching FINISHED_ARCHIVE_HEADERS).
 */
export function formatFinishedSpoolsAsSheetRows(
  spools: SpoolRecord[],
  costConfig?: CostConfigState | null,
  archivedAtIso: string = new Date().toISOString()
): (string | number)[][] {
  const finishedOnly = getFinishedSpools(spools);
  const archivedDate = archivedAtIso.slice(0, 10);

  return finishedOnly.map((s) => {
    const estCostGbp = getEffectiveSpoolPriceGbp(s, costConfig);
    const lastDried = s.lastDriedDate ? String(s.lastDriedDate).slice(0, 10) : '';
    const enteredDate = resolveSpoolEnteredDate(s);
    const finishedDate = resolveSpoolFinishedDate(s) || archivedDate;
    const daysLasted = calculateSpoolDaysLasted(enteredDate, finishedDate);
    return [
      sanitizeSheetTextCell(s.spoolCode),
      sanitizeSheetTextCell(s.brand),
      sanitizeSheetTextCell(s.material),
      sanitizeSheetTextCell(s.colorName),
      sanitizeSheetTextCell(s.colorHex),
      Math.round(Number(s.initialWeightG) || 0),
      Math.round(Number(s.emptySpoolWeightG) || 0),
      Number(s.diameterMm) || 1.75,
      sanitizeSheetTextCell(s.nozzleTempC),
      sanitizeSheetTextCell(s.bedTempC),
      Number(estCostGbp.toFixed(2)),
      lastDried,
      sanitizeSheetTextCell(s.notes),
      sanitizeSheetTextCell(s.lastModifiedByDevice),
      archivedDate,
      enteredDate,
      finishedDate,
      daysLasted !== null ? daysLasted : '',
    ];
  });
}

/**
 * Formats currently Finished spools as a Google Sheets-compatible RFC-4180 CSV string
 * with UTF-8 BOM support for clean direct import into Google Sheets.
 */
export function formatFinishedSpoolsForGoogleSheetsCsv(
  spools: SpoolRecord[],
  costConfig?: CostConfigState | null,
  archivedAtIso: string = new Date().toISOString(),
  includeBom: boolean = true
): string {
  const rows = formatFinishedSpoolsAsSheetRows(spools, costConfig, archivedAtIso);
  const headerLine = FINISHED_ARCHIVE_HEADERS.map(escapeGoogleSheetsCsvCell).join(',');
  const dataLines = rows.map((row) => row.map(escapeGoogleSheetsCsvCell).join(','));
  const csvBody = [headerLine, ...dataLines].join('\r\n');
  return includeBom ? `\uFEFF${csvBody}` : csvBody;
}

/**
 * Triggers a browser download of finished spools formatted as a Google Sheets-compatible CSV file.
 */
export function downloadFinishedSpoolsCsv(
  spools: SpoolRecord[],
  costConfig?: CostConfigState | null,
  archivedAtIso: string = new Date().toISOString()
): { filename: string; rowCount: number } {
  const finished = getFinishedSpools(spools);
  if (finished.length === 0) {
    throw new Error('No finished spools available to export.');
  }
  const csvContent = formatFinishedSpoolsForGoogleSheetsCsv(finished, costConfig, archivedAtIso, true);
  const filename = `spoolvault-finished-archive-${archivedAtIso.slice(0, 10)}.csv`;
  const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.setAttribute('download', filename);
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
  return { filename, rowCount: finished.length };
}

/**
 * Extracts a Google Sheets spreadsheet ID from either a full Google Sheets URL
 * or a raw spreadsheet ID string.
 */
export function extractSpreadsheetIdFromInput(rawInput: string): string | null {
  const trimmed = (rawInput || '').trim();
  if (!trimmed) return null;

  const urlMatch = trimmed.match(/\/spreadsheets\/d\/([a-zA-Z0-9-_]{15,})/);
  if (urlMatch && urlMatch[1]) {
    return urlMatch[1];
  }

  if (/^[a-zA-Z0-9-_]{15,128}$/.test(trimmed)) {
    return trimmed;
  }

  return null;
}

function quoteSheetTabName(tabName: string): string {
  const safe = (tabName || DEFAULT_ARCHIVE_TAB_NAME).replace(/'/g, "''");
  return `'${safe}'`;
}

export interface CreatedArchiveSpreadsheet {
  spreadsheetId: string;
  spreadsheetTitle: string;
  sheetTitle: string;
  spreadsheetUrl: string;
}

/**
 * Creates a new Google Sheet configured for SpoolVault Finished Spools Archive
 * with a frozen header row ready for appended records.
 */
export async function createFinishedArchiveSpreadsheet(
  accessToken: string,
  title: string = DEFAULT_ARCHIVE_SHEET_TITLE
): Promise<CreatedArchiveSpreadsheet> {
  if (!accessToken) {
    throw new Error('Google Sheets session token is missing. Please connect Google Sheets first.');
  }

  const createRes = await fetch('https://sheets.googleapis.com/v4/spreadsheets', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      properties: {
        title: title.trim() || DEFAULT_ARCHIVE_SHEET_TITLE,
      },
      sheets: [
        {
          properties: {
            title: DEFAULT_ARCHIVE_TAB_NAME,
            gridProperties: {
              frozenRowCount: 1,
            },
          },
        },
      ],
    }),
  });

  if (!createRes.ok) {
    const errText = await createRes.text().catch(() => '');
    if (createRes.status === 401 || createRes.status === 403) {
      throw new Error('Google Sheets access expired or was not granted. Please reconnect Google Sheets and try again.');
    }
    throw new Error(`Unable to create Google Sheet (${createRes.status}): ${errText.slice(0, 200)}`);
  }

  const created = await createRes.json();
  const spreadsheetId: string = created.spreadsheetId;
  const spreadsheetTitle: string = created.properties?.title || title;
  const sheetTitle: string = created.sheets?.[0]?.properties?.title || DEFAULT_ARCHIVE_TAB_NAME;
  const spreadsheetUrl: string =
    created.spreadsheetUrl || `https://docs.google.com/spreadsheets/d/${spreadsheetId}/edit`;

  // Write the column headers into Row 1 immediately (Columns A through R)
  const headerRange = encodeURIComponent(`${quoteSheetTabName(sheetTitle)}!A1:R1`);
  const headerRes = await fetch(
    `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(spreadsheetId)}/values/${headerRange}?valueInputOption=RAW`,
    {
      method: 'PUT',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        values: [[...FINISHED_ARCHIVE_HEADERS]],
      }),
    }
  );

  if (!headerRes.ok) {
    // Non-fatal: the append step will also check and write headers if empty
    console.warn('Header initialization warning:', headerRes.status);
  }

  return {
    spreadsheetId,
    spreadsheetTitle,
    sheetTitle,
    spreadsheetUrl,
  };
}

export interface GoogleSheetsExportResult {
  spreadsheetId: string;
  spreadsheetTitle: string;
  sheetTitle: string;
  spreadsheetUrl: string;
  appendedRows: number;
}

/**
 * Exports currently Finished spools to a Google Sheets spreadsheet via the Sheets API v4.
 * Dynamically inspects spreadsheet metadata to discover the actual tab name (never assuming "Sheet1"),
 * ensures the header row exists if row 1 is empty, and appends all finished spool rows.
 */
export async function exportFinishedSpoolsToGoogleSheet(params: {
  accessToken: string;
  spreadsheetId: string;
  preferredTabName?: string;
  spools: SpoolRecord[];
  costConfig?: CostConfigState | null;
  archivedAtIso?: string;
}): Promise<GoogleSheetsExportResult> {
  const {
    accessToken,
    spreadsheetId,
    preferredTabName,
    spools,
    costConfig,
    archivedAtIso = new Date().toISOString(),
  } = params;

  if (!accessToken) {
    throw new Error('Google Sheets session token is missing. Please connect Google Sheets first.');
  }

  const cleanId = extractSpreadsheetIdFromInput(spreadsheetId);
  if (!cleanId) {
    throw new Error('Please enter a valid Google Sheets URL or Spreadsheet ID.');
  }

  const rows = formatFinishedSpoolsAsSheetRows(spools, costConfig, archivedAtIso);
  if (rows.length === 0) {
    throw new Error('No finished spools were found to export.');
  }

  // Step 1: Fetch spreadsheet metadata to discover actual tab names (avoid hardcoding "Sheet1")
  const metaRes = await fetch(
    `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(cleanId)}?fields=properties.title,spreadsheetUrl,sheets.properties.title`,
    {
      headers: {
        Authorization: `Bearer ${accessToken}`,
      },
    }
  );

  if (!metaRes.ok) {
    if (metaRes.status === 401 || metaRes.status === 403) {
      throw new Error('Google Sheets permission expired or denied. Click "Reconnect Google Sheets" and try again.');
    }
    if (metaRes.status === 404) {
      throw new Error('Google Sheet not found. Check that the URL or Spreadsheet ID is correct and belongs to your account.');
    }
    const errText = await metaRes.text().catch(() => '');
    throw new Error(`Could not open Google Sheet (${metaRes.status}): ${errText.slice(0, 200)}`);
  }

  const meta = await metaRes.json();
  const spreadsheetTitle: string = meta.properties?.title || 'SpoolVault Archive';
  const spreadsheetUrl: string =
    meta.spreadsheetUrl || `https://docs.google.com/spreadsheets/d/${cleanId}/edit`;
  const tabTitles: string[] = Array.isArray(meta.sheets)
    ? meta.sheets
        .map((s: { properties?: { title?: string } }) => s?.properties?.title)
        .filter((t: unknown): t is string => typeof t === 'string' && t.length > 0)
    : [];

  if (tabTitles.length === 0) {
    throw new Error('The target Google Sheet does not contain any worksheet tabs.');
  }

  const resolvedTabTitle =
    (preferredTabName && tabTitles.find((t) => t.toLowerCase() === preferredTabName.trim().toLowerCase())) ||
    tabTitles[0];

  const quotedTab = quoteSheetTabName(resolvedTabTitle);

  // Step 2: Check whether Row 1 is empty or needs P1:R1 lifespan headers appended
  let needsHeaderRow = false;
  const checkRange = encodeURIComponent(`${quotedTab}!A1:R1`);
  const checkRes = await fetch(
    `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(cleanId)}/values/${checkRange}`,
    {
      headers: {
        Authorization: `Bearer ${accessToken}`,
      },
    }
  );

  if (checkRes.ok) {
    const checkData = await checkRes.json();
    const existingValues = checkData?.values;
    if (!Array.isArray(existingValues) || existingValues.length === 0 || existingValues[0].length === 0) {
      needsHeaderRow = true;
    } else if (existingValues[0].length <= 15) {
      // Existing sheet has legacy A1:O1 headers; non-destructively add P1:R1 lifespan headers
      const extRange = encodeURIComponent(`${quotedTab}!P1:R1`);
      await fetch(
        `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(cleanId)}/values/${extRange}?valueInputOption=RAW`,
        {
          method: 'PUT',
          headers: {
            Authorization: `Bearer ${accessToken}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            values: [[...LIFESPAN_EXTENSION_HEADERS]],
          }),
        }
      ).catch((err) => {
        console.warn('Could not auto-fill P1:R1 headers on existing sheet:', err);
      });
    }
  }

  const valuesToAppend: (string | number)[][] = needsHeaderRow
    ? [[...FINISHED_ARCHIVE_HEADERS], ...rows]
    : rows;

  // Step 3: Append rows across Columns A through R
  const appendRange = encodeURIComponent(`${quotedTab}!A:R`);
  const appendRes = await fetch(
    `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(cleanId)}/values/${appendRange}:append?valueInputOption=USER_ENTERED&insertDataOption=INSERT_ROWS`,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        values: valuesToAppend,
      }),
    }
  );

  if (!appendRes.ok) {
    if (appendRes.status === 401 || appendRes.status === 403) {
      throw new Error('Google Sheets write permission expired or denied. Please reconnect Google Sheets and retry.');
    }
    const errText = await appendRes.text().catch(() => '');
    throw new Error(`Failed to append finished spools to Google Sheet (${appendRes.status}): ${errText.slice(0, 200)}`);
  }

  return {
    spreadsheetId: cleanId,
    spreadsheetTitle,
    sheetTitle: resolvedTabTitle,
    spreadsheetUrl,
    appendedRows: rows.length,
  };
}
