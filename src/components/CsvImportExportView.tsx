import React, { useState, useRef, useEffect } from 'react';
import { SpoolInput, SpoolRecord, WorkstationProfile } from '../types';
import { parseSpoolsFromCsv, exportSpoolsToCsv, mergeSpoolInputWithExisting, CsvSpoolField } from '../utils/filamentLogic';
import { generate100PrinterRoomSpools } from '../utils/sampleSpools';
import { Upload, Download, FileSpreadsheet, CheckCircle2, AlertTriangle, Lock } from 'lucide-react';

interface CsvImportExportViewProps {
  spools: SpoolRecord[];
  currentDevice: WorkstationProfile;
  isCloudSynced?: boolean;
  cloudDestructiveCsvLocked?: boolean;
  onBulkImportSpools: (
    newSpools: SpoolInput[],
    replaceExisting: boolean,
    providedFields?: readonly CsvSpoolField[],
    options?: {
      isDemonstrationPreset?: boolean;
      onCompleted?: (summaryText: string) => void;
    }
  ) => Promise<void>;
}

const SAMPLE_SPREADSHEET_CSV = `Spool Code,Brand,Material,Color,Location,Status,Remaining Weight (g),Initial Weight (g),Empty Spool Tare (g),Notes
1,Bambu Labs,PLA Matte,Charcoal Black,AMS1 - Slot 1,1,680,1000,250,Primary prototyping spool
2,Bambu Labs,PLA,Jade White,AMS1 - Slot 2,1,840,1000,250,Calibrated X1C
3,Prusament,PETG,Prusa Orange,AMS2 - Slot 1,1,520,1000,200,Printer replacement parts
4,Bambu Labs,PA-CF (Nylon),Carbon Black,AMS HT,1,310,1000,250,High temp hardened nozzle
5,Polymaker,ASA,Polylite Jet Black,SUNLU S4 Drier - Slot 1,1,910,1000,140,Voron enclosure parts
6,eSUN,PLA+,Fire Engine Red,Long Shelf,1,190,1000,165,Low stock - reorder soon
7,Overture,TPU 95A,High Speed Black,Printer Shelf,1,745,1000,155,Direct drive flexible
8,Polymaker,PLA,PolyTerra Charcoal,Finished,2,0,1000,140,Finished roll - status 2 when remaining weight = 0`;

export const CsvImportExportView: React.FC<CsvImportExportViewProps> = ({
  spools,
  currentDevice,
  isCloudSynced = false,
  cloudDestructiveCsvLocked = false,
  onBulkImportSpools,
}) => {
  const [csvText, setCsvText] = useState<string>('');
  // Priority 2: Always default to Merge (false) in EVERY operating mode (local and cloud)
  const [replaceMode, setReplaceMode] = useState<boolean>(false);
  const [importing, setImporting] = useState<boolean>(false);
  const [statusMessage, setStatusMessage] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (cloudDestructiveCsvLocked && replaceMode) {
      setReplaceMode(false);
    }
  }, [cloudDestructiveCsvLocked, replaceMode]);

  const fileRead = useRef(0);
  const [reading, setReading] = useState(false);
  const parsedPreview = React.useMemo(
    () => parseSpoolsFromCsv(csvText, currentDevice, spools.length + 1),
    [csvText, currentDevice, spools.length]
  );
  const preview = React.useMemo(() => {
    const byCode = new Map(spools.map(s => [s.spoolCode.trim().toUpperCase(), s]));
    let updates = 0;
    const rows = parsedPreview.spools.map(row => {
      const existing = byCode.get(row.spoolCode.trim().toUpperCase());
      if (!existing) return row;
      updates++;
      return mergeSpoolInputWithExisting(existing, row, undefined, currentDevice);
    });
    return { rows, updates, additions: rows.length - updates };
  }, [spools, parsedPreview, currentDevice]);

  const handleFileUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    e.target.value = '';
    const request = ++fileRead.current;
    setReading(true);
    setCsvText('');
    setStatusMessage(null);
    const reader = new FileReader();
    const failed = () => {
      if (request !== fileRead.current) return;
      setReading(false);
      setStatusMessage({ type: 'error', text: 'Could not read this CSV. Please choose the file again.' });
    };
    reader.onerror = reader.onabort = failed;
    reader.onload = () => {
      if (request !== fileRead.current) return;
      if (typeof reader.result !== 'string') return failed();
      setReading(false);
      setCsvText(reader.result);
    };
    try { reader.readAsText(file); } catch { failed(); }
  };

  const handleRunImport = async () => {
    if (parsedPreview.errors.length > 0) {
      setStatusMessage({
        type: 'error',
        text: `CSV import blocked before any inventory change: ${parsedPreview.errors[0]}`,
      });
      return;
    }
    if (parsedPreview.spools.length === 0) {
      setStatusMessage({ type: 'error', text: 'No valid filament rows detected in the CSV text.' });
      return;
    }
    const effectiveReplaceMode = cloudDestructiveCsvLocked ? false : replaceMode;
    setImporting(true);
    setStatusMessage(null);
    try {
      await onBulkImportSpools(
        parsedPreview.spools,
        effectiveReplaceMode,
        parsedPreview.presentFields.length > 0 ? parsedPreview.presentFields : undefined,
        {
          onCompleted: (summaryText) => {
            setStatusMessage({ type: 'success', text: summaryText });
          },
        }
      );
    } catch (err) {
      setStatusMessage({
        type: 'error',
        text: err instanceof Error ? err.message : 'Failed to import CSV rows.',
      });
    } finally {
      setImporting(false);
    }
  };

  const handleLoad100RollPreset = async () => {
    if (cloudDestructiveCsvLocked || isCloudSynced) {
      setStatusMessage({
        type: 'error',
        text: 'Demonstration inventory is isolated from cloud sync and cannot overwrite cloud inventory. Sign out to local mode to explore demonstration rolls.',
      });
      return;
    }
    setImporting(true);
    setStatusMessage(null);
    try {
      const preset100 = generate100PrinterRoomSpools(currentDevice);
      await onBulkImportSpools(preset100, true, undefined, {
        isDemonstrationPreset: true,
        onCompleted: (summaryText) => {
          setStatusMessage({ type: 'success', text: summaryText });
        },
      });
    } catch (err) {
      setStatusMessage({
        type: 'error',
        text: err instanceof Error ? err.message : 'Failed to load 100-roll catalog.',
      });
    } finally {
      setImporting(false);
    }
  };

  const handleDownloadCsv = () => {
    const csvOutput = exportSpoolsToCsv(spools);
    const blob = new Blob([csvOutput], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.setAttribute('download', `spoolvault-inventory-${new Date().toISOString().slice(0, 10)}.csv`);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  };

  return (
    <div className="space-y-8">
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 pb-5 border-b border-slate-200">
        <div>
          <h1 className="text-2xl font-bold text-slate-900 tracking-tight">
            Spreadsheet CSV Import & Backup Export
          </h1>
          <p className="text-sm text-slate-600 mt-1">
            Import your existing spreadsheet `.csv` file or export your live synced database back to CSV at any time.
          </p>
        </div>
        <div className="flex items-center gap-3">
          <button
            type="button"
            onClick={handleLoad100RollPreset}
            disabled={importing || cloudDestructiveCsvLocked || isCloudSynced}
            title={
              isCloudSynced || cloudDestructiveCsvLocked
                ? 'Demonstration preset is isolated to local mode and cannot overwrite cloud inventory'
                : 'Load 100-roll demonstration inventory (requires verified recovery checkpoint and typing REPLACE)'
            }
            className="px-4 py-2 text-xs font-semibold text-slate-800 bg-white border border-slate-300 hover:bg-slate-50 disabled:opacity-40 disabled:cursor-not-allowed rounded-lg transition-colors cursor-pointer whitespace-nowrap shrink-0"
          >
            Load 100-Roll Printer Room Preset
          </button>
          <button
            type="button"
            onClick={handleDownloadCsv}
            disabled={spools.length === 0}
            className="px-4 py-2 text-xs font-semibold text-white bg-slate-900 hover:bg-slate-800 disabled:opacity-40 rounded-lg flex items-center gap-2 transition-colors cursor-pointer whitespace-nowrap shrink-0"
          >
            <Download className="w-4 h-4" />
            <span>Download CSV ({spools.length} Rolls)</span>
          </button>
        </div>
      </div>

      {cloudDestructiveCsvLocked && isCloudSynced && (
        <div
          role="note"
          className="p-4 rounded-lg border bg-amber-50 border-amber-200 text-amber-950 flex items-start gap-3 text-xs leading-relaxed"
        >
          <Lock className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
          <div>
            <p className="font-semibold">
              Destructive cloud CSV replacement is locked pending Firebase Emulator Suite verification.
            </p>
            <p className="text-amber-900 mt-0.5">
              Safe atomic in-place merge by Spool Code remains available for standard imports and preserves existing document IDs, storage slot assignments, usage history, and physical spool-code locks.
            </p>
          </div>
        </div>
      )}

      {statusMessage && (
        <div
          role="status"
          className={`p-4 rounded-lg border flex items-center gap-3 text-sm font-medium ${
            statusMessage.type === 'success'
              ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
              : 'bg-red-50 border-red-200 text-red-800'
          }`}
        >
          {statusMessage.type === 'success' ? (
            <CheckCircle2 className="w-5 h-5 text-emerald-600 shrink-0" />
          ) : (
            <AlertTriangle className="w-5 h-5 text-red-600 shrink-0" />
          )}
          <span>{statusMessage.text}</span>
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-start">
        {/* Left Column: CSV Input & Column Mapping */}
        <div className="lg:col-span-6 space-y-4 bg-white p-6 rounded-xl border border-slate-200">
          <div className="flex items-center justify-between">
            <h2 className="text-base font-bold text-slate-900 flex items-center gap-2">
              <FileSpreadsheet className="w-4 h-4 text-slate-700" />
              <span>1. Upload `.csv` File or Paste Spreadsheet Rows</span>
            </h2>
            <div>
              <input
                ref={fileInputRef}
                type="file"
                accept=".csv,text/csv,text/plain"
                onChange={handleFileUpload}
                className="hidden"
                id="csv-file-upload"
              />
              <button
                type="button"
                disabled={importing}
                onClick={() => fileInputRef.current?.click()}
                className="px-3 py-1.5 text-xs font-semibold text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-lg flex items-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap shrink-0"
              >
                <Upload className="w-3.5 h-3.5" />
                <span>Choose .CSV File</span>
              </button>
            </div>
          </div>

          <p className="text-xs text-slate-500">
            Automatically recognizes spreadsheet headers including <strong>Material</strong>, <strong>Color</strong>,{' '}
            <strong>Location</strong> (including <strong>AMS HT</strong>), <strong>Status</strong> (1 = Active, 2 = Finished), and{' '}
            <strong>Remaining Weight</strong>. Weights default to grams. A kg heading applies to unlabelled values.
            Each row needs a spool code.
          </p>

          <div>
            <label htmlFor="csv-raw-textarea" className="sr-only">
              CSV Spreadsheet Data
            </label>
            <textarea
              id="csv-raw-textarea"
              rows={10}
              value={csvText}
              disabled={importing}
              onChange={(e) => {
                fileRead.current++;
                setReading(false);
                setStatusMessage(null);
                setCsvText(e.target.value);
              }}
              className="w-full p-3 text-xs font-mono border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-slate-900 leading-relaxed"
              placeholder={SAMPLE_SPREADSHEET_CSV}
            />
          </div>

          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pt-2 border-t border-slate-100">
            <label
              className={`flex items-center gap-2 text-xs ${
                cloudDestructiveCsvLocked
                  ? 'text-slate-400 cursor-not-allowed'
                  : 'text-slate-700 cursor-pointer'
              }`}
            >
              <input
                type="checkbox"
                checked={cloudDestructiveCsvLocked ? false : replaceMode}
                disabled={cloudDestructiveCsvLocked}
                onChange={(e) => setReplaceMode(e.target.checked)}
                className="rounded border-slate-300 text-slate-900 focus:ring-slate-900 disabled:opacity-40"
              />
              <span>
                {cloudDestructiveCsvLocked
                  ? 'Replace existing spools (locked in Cloud mode — using safe in-place merge)'
                  : 'Replace existing spools (uncheck to append/merge by Spool Code)'}
              </span>
            </label>

            <button
              type="button"
              onClick={handleRunImport}
              disabled={reading || importing || parsedPreview.errors.length > 0 || parsedPreview.spools.length === 0}
              className="px-4 py-2 text-xs font-semibold text-white bg-emerald-700 hover:bg-emerald-800 disabled:opacity-40 rounded-lg transition-colors cursor-pointer whitespace-nowrap shrink-0"
            >
              {importing
                ? 'Syncing CSV to Database...'
                : cloudDestructiveCsvLocked || !replaceMode
                ? `Merge ${parsedPreview.spools.length} Spools In-Place`
                : `Replace with ${parsedPreview.spools.length} Spools`}
            </button>
          </div>
        </div>

        {/* Right Column: Live Parsed Preview */}
        <div className="lg:col-span-6 space-y-4 bg-white p-6 rounded-xl border border-slate-200">
          <div className="flex items-center justify-between">
            <h2 className="text-base font-bold text-slate-900">
              2. Live Column Mapping & Preview ({parsedPreview.spools.length} rows ready)
            </h2>
            <span className="text-xs text-slate-500 font-mono">
              Target: {currentDevice}
            </span>
          </div>

          <p aria-live="polite" className="text-xs text-slate-600">
            {reading ? 'Reading CSV…' : preview.rows.length > 0
              ? `${preview.additions} new · ${preview.updates} matching${replaceMode ? ' · ' + (spools.length - preview.updates) + ' to remove' : ''}. Showing ${Math.min(25, preview.rows.length)} of ${preview.rows.length} rows. All rows will be submitted together.`
              : 'Choose a file or paste your CSV to preview the changes.'}
          </p>
          {parsedPreview.errors.length > 0 && (
            <div
              role="alert"
              className="p-3.5 rounded-lg border bg-red-50 border-red-200 text-red-900 text-xs space-y-1.5"
            >
              <div className="flex items-center gap-2 font-semibold">
                <AlertTriangle className="w-4 h-4 text-red-600 shrink-0" />
                <span>
                  CSV Validation Failed ({parsedPreview.errors.length}{' '}
                  {parsedPreview.errors.length === 1 ? 'error' : 'errors'}) — Import Disabled
                </span>
              </div>
              <ul className="list-disc pl-5 space-y-1 text-red-800">
                {parsedPreview.errors.slice(0, 5).map((errMsg, i) => (
                  <li key={i}>{errMsg}</li>
                ))}
              </ul>
            </div>
          )}

          {Object.keys(parsedPreview.detectedColumns).length > 0 && (
            <div className="text-xs text-slate-600 bg-slate-50 p-3 rounded-lg border border-slate-200">
              <span className="font-semibold text-slate-800">Mapped Columns: </span>
              {Object.entries(parsedPreview.detectedColumns).map(([field, rawHeader], idx, arr) => (
                <React.Fragment key={field}>
                  <span>
                    {rawHeader} → <strong className="font-mono text-slate-900">{field}</strong>
                  </span>
                  {idx < arr.length - 1 && <span aria-hidden="true"> · </span>}
                </React.Fragment>
              ))}
            </div>
          )}

          <div className="overflow-x-auto border border-slate-200 rounded-lg max-h-80">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50 text-[11px] font-semibold text-slate-600">
                  <th className="py-2 px-3">Spool #</th>
                  <th className="py-2 px-3">Material</th>
                  <th className="py-2 px-3">Color</th>
                  <th className="py-2 px-3">Location</th>
                  <th className="py-2 px-3">Status</th>
                  <th className="py-2 px-3 text-right">Remaining</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 text-xs">
                {preview.rows.slice(0, 25).map((s, idx) => (
                  <tr key={`${s.spoolCode}-${idx}`} className="hover:bg-slate-50">
                    <td className="py-2 px-3 font-mono font-semibold text-slate-900 tabular-nums">{s.spoolCode}</td>
                    <td className="py-2 px-3 font-medium text-slate-800">{s.material}</td>
                    <td className="py-2 px-3">
                      <div className="flex items-center gap-2">
                        <span
                          className="w-3.5 h-3.5 rounded-full border border-slate-300 shrink-0"
                          style={{ backgroundColor: s.colorHex }}
                        />
                        <span>{s.colorName}</span>
                      </div>
                    </td>
                    <td className="py-2 px-3 text-slate-600">{s.location}</td>
                    <td className="py-2 px-3 font-mono text-slate-700 tabular-nums">{s.status}</td>
                    <td className="py-2 px-3 text-right font-mono font-semibold text-slate-900 tabular-nums">
                      {s.remainingWeightG}g
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    </div>
  );
};
