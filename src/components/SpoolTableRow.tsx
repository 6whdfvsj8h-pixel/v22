import React from 'react';
import { SpoolRecord, H2SSlotId, P3CToolId } from '../types';
import { getStockStatus, estimateRemainingLengthMeters, LOCATION_PRESETS } from '../utils/filamentLogic';
import { Scale, Edit3, Trash2, Archive, FileSpreadsheet } from 'lucide-react';

interface SpoolTableRowProps {
  spool: SpoolRecord;
  requiredGrams?:number;
  loadedSlotId?: H2SSlotId | P3CToolId | null;
  locationPresets?: string[];
  onQuickAdjustWeight: (spool: SpoolRecord, deltaGrams: number) => void;
  onQuickChangeLocation: (spool: SpoolRecord, newLocation: string) => void;
  onArchiveFinished: (spool: SpoolRecord) => void;
  onMoveToArchive: (spool: SpoolRecord) => void;
  onOpenScaleModal: (spool: SpoolRecord) => void;
  onEditSpool: (spool: SpoolRecord) => void;
  onDeleteSpool: (spool: SpoolRecord) => void;
}

export const SpoolTableRow: React.FC<SpoolTableRowProps> = ({
  spool, requiredGrams=0,
  loadedSlotId = null,
  locationPresets = LOCATION_PRESETS,
  onQuickAdjustWeight,
  onQuickChangeLocation,
  onArchiveFinished,
  onMoveToArchive,
  onOpenScaleModal,
  onEditSpool,
  onDeleteSpool,
}) => {
  const effectiveStatusNum =
    spool.status === 2 || spool.remainingWeightG <= 0 || spool.location.trim().toLowerCase() === 'finished'
      ? 2
      : 1;
  const isFinished = effectiveStatusNum === 2;
  const status = getStockStatus(spool.remainingWeightG, spool.initialWeightG, spool.location, effectiveStatusNum);
  const pct = Math.max(0, Math.min(100, Math.round((spool.remainingWeightG / Math.max(100, spool.initialWeightG)) * 100)));
  const estMeters = estimateRemainingLengthMeters(spool.remainingWeightG, spool.diameterMm, spool.material);

  const barColor =
    status === 'empty'
      ? 'bg-slate-300'
      : status === 'critical'
      ? 'bg-red-600'
      : status === 'low'
      ? 'bg-amber-600'
      : 'bg-emerald-600';

  const statusText =
    effectiveStatusNum === 2
      ? 'Status 2 · Finished'
      : status === 'critical'
      ? 'Status 1 · Critical'
      : status === 'low'
      ? 'Status 1 · Low'
      : 'Status 1 · Active';

  const statusTextColor =
    status === 'empty'
      ? 'text-slate-500 font-mono'
      : status === 'critical'
      ? 'text-red-700 font-semibold font-mono'
      : status === 'low'
      ? 'text-amber-700 font-medium font-mono'
      : 'text-slate-600 font-mono';

  const locationOptions = locationPresets.includes(spool.location)
    ? locationPresets
    : [spool.location, ...locationPresets];

  const formatDriedDate = (iso?: string | null): string => {
    if (!iso) return '';
    try {
      const d = new Date(iso);
      if (isNaN(d.getTime())) return '';
      return d.toLocaleDateString([], { month: 'short', day: 'numeric', year: 'numeric' });
    } catch {
      return '';
    }
  };

  return (
    <tr className="border-b border-slate-200/80 hover:bg-slate-50/90 transition-colors group">
      {/* Spool Code + Loaded Slot Badge */}
      <td className="py-2.5 px-3 text-xs font-mono font-semibold text-slate-900 whitespace-nowrap">
        <div className="flex items-center gap-1.5">
          <span>{spool.spoolCode}</span>
          {loadedSlotId && (
            <span
              className={`inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-mono font-bold border ${
                loadedSlotId === 'HT-1'
                  ? 'bg-amber-100 text-amber-900 border-amber-300'
                  : 'bg-emerald-50 text-emerald-800 border-emerald-200'
              }`}
            >
              Loaded: {loadedSlotId}
            </span>
          )}
        </div>
      </td>

      {/* Color Swatch & Name */}
      <td className="py-2.5 px-3">
        <div className="flex items-center gap-2.5">
          <span
            className="w-5 h-5 rounded-full border border-slate-300 shrink-0 shadow-xs"
            style={{ backgroundColor: spool.colorHex }}
            title={`Hex: ${spool.colorHex}`}
          />
          <div className="min-w-0">
            <div className="text-sm font-medium text-slate-900 truncate max-w-[180px]">
              {spool.colorName}
            </div>
            <div className="text-xs text-slate-500 truncate max-w-[180px]">
              {spool.brand} <span aria-hidden="true">·</span> <span className="font-mono">{spool.diameterMm}mm</span>
            </div>
            {spool.lastDriedDate && (
              <div className="text-[10px] font-mono text-cyan-800 font-medium mt-0.5">
                Last Dried: {formatDriedDate(spool.lastDriedDate)}
              </div>
            )}
          </div>
        </div>
      </td>

      {/* Material & Temp Metadata (Zero-Pill Unboxed Text) */}
      <td className="py-2.5 px-3 whitespace-nowrap">
        <div className="text-sm font-semibold text-slate-900">{spool.material}</div>
        <div className="text-xs text-slate-500 font-mono">
          {spool.nozzleTempC ? `${spool.nozzleTempC}°C` : '215°C'} <span aria-hidden="true">/</span>{' '}
          {spool.bedTempC ? `${spool.bedTempC}°C` : '60°C'}
        </div>
      </td>

      {/* Storage Location Quick Selector */}
      <td className="py-2.5 px-3 whitespace-nowrap">
        <div className="flex items-center gap-1.5">
          <select
            aria-label={`Change location for ${spool.spoolCode}`}
            value={spool.location}
            onChange={(e) => onQuickChangeLocation(spool, e.target.value)}
            className="px-2 py-1 text-xs font-medium text-slate-800 bg-slate-50 hover:bg-slate-100 border border-slate-200 rounded focus:outline-none focus:ring-2 focus:ring-slate-900 cursor-pointer"
          >
            {locationOptions.map((loc) => (
              <option key={loc} value={loc}>
                {loc}
              </option>
            ))}
          </select>
        </div>
        {spool.notes && (
          <div className="text-xs text-slate-500 truncate max-w-[200px] mt-0.5" title={spool.notes}>
            {spool.notes}
          </div>
        )}
      </td>

      {/* Remaining Weight & Visual Fill Bar */}
      <td className="py-2.5 px-3 text-right whitespace-nowrap">
        <div className="flex items-center justify-end gap-2">
          <div className="w-24 hidden sm:block">
            <div className="flex justify-between text-[11px] mb-1">
              <span className={statusTextColor}>{statusText}</span>
              <span className="font-mono text-slate-500">{pct}%</span>
            </div>
            <div className="w-full h-1.5 bg-slate-200 rounded-full overflow-hidden">
              <div className={`h-full ${barColor} transition-all duration-150`} style={{ width: `${pct}%` }} />
            </div>
          </div>
          <div className="text-right min-w-[82px]">
            <div className="text-sm font-mono font-semibold text-slate-900 tabular-nums">
              {spool.remainingWeightG.toLocaleString()} g
            </div>
            {requiredGrams>0&&<div className="text-xs font-semibold text-emerald-800">{Number((spool.remainingWeightG-requiredGrams).toFixed(2))}g spare</div>}
            <div className="text-[11px] font-mono text-slate-500 tabular-nums">
              of {spool.initialWeightG}g <span aria-hidden="true">·</span> ~{estMeters}m
            </div>
          </div>
        </div>
      </td>

      {/* Quick Print Deduction & Scale Tare Controls */}
      <td className="py-2.5 px-3 whitespace-nowrap">
        <div className="flex items-center justify-end gap-1">
          <button
            type="button"
            onClick={() => onQuickAdjustWeight(spool, -25)}
            disabled={spool.remainingWeightG <= 0}
            aria-label={`Deduct 25g from ${spool.spoolCode} ${spool.colorName}`}
            className="px-2 py-1 text-xs font-mono font-medium text-slate-700 bg-white border border-slate-200 rounded hover:bg-slate-100 disabled:opacity-40 transition-colors cursor-pointer whitespace-nowrap shrink-0"
            title="Subtract 25g after a small print"
          >
            -25g
          </button>
          <button
            type="button"
            onClick={() => onQuickAdjustWeight(spool, -100)}
            disabled={spool.remainingWeightG <= 0}
            aria-label={`Deduct 100g from ${spool.spoolCode} ${spool.colorName}`}
            className="px-2 py-1 text-xs font-mono font-medium text-slate-700 bg-white border border-slate-200 rounded hover:bg-slate-100 disabled:opacity-40 transition-colors cursor-pointer whitespace-nowrap shrink-0"
            title="Subtract 100g after a medium print"
          >
            -100g
          </button>
          <button
            type="button"
            onClick={() => onQuickAdjustWeight(spool, 50)}
            aria-label={`Add 50g to ${spool.spoolCode} ${spool.colorName}`}
            className="p-1 text-slate-600 bg-white border border-slate-200 rounded hover:bg-slate-100 transition-colors cursor-pointer shrink-0"
            title="Add 50g correction"
          >
            +50g
          </button>
          <button
            type="button"
            onClick={() => onOpenScaleModal(spool)}
            aria-label={`Weigh spool ${spool.spoolCode} on digital scale`}
            className="px-2 py-1 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded flex items-center gap-1 transition-colors cursor-pointer whitespace-nowrap shrink-0"
            title={`Enter gross scale weight (Tare: ${spool.emptySpoolWeightG}g)`}
          >
            <Scale className="w-3.5 h-3.5 text-slate-600" />
            <span>Weigh</span>
          </button>
        </div>
      </td>

      {/* Last Synced Workstation */}
      <td className="py-2.5 px-3 text-xs text-slate-500 whitespace-nowrap hidden xl:table-cell">
        <div className="truncate max-w-[165px]">{spool.lastModifiedByDevice}</div>
      </td>

      {/* Row Actions */}
      <td className="py-2.5 px-3 text-right whitespace-nowrap">
        <div className="flex items-center justify-end gap-1">
          {!isFinished && (
            <button
              type="button"
              onClick={() => onArchiveFinished(spool)}
              aria-label={`Mark spool ${spool.spoolCode} as Finished`}
              className="p-1.5 text-slate-500 hover:text-slate-900 hover:bg-slate-100 rounded transition-colors cursor-pointer"
              title="Mark spool as Finished (0g, archived for reference)"
            >
              <Archive className="w-4 h-4" />
            </button>
          )}
          <button
            type="button"
            onClick={() => onEditSpool(spool)}
            aria-label={`Edit spool ${spool.spoolCode}`}
            className="p-1.5 text-slate-500 hover:text-slate-900 hover:bg-slate-100 rounded transition-colors cursor-pointer"
            title="Edit spool details"
          >
            <Edit3 className="w-4 h-4" />
          </button>
          {isFinished ? (
            <>
              <button
                type="button"
                onClick={() => onMoveToArchive(spool)}
                aria-label={`Move finished spool ${spool.spoolCode} to external archive`}
                className="px-2 py-1 text-[11px] font-semibold text-emerald-800 bg-emerald-50 hover:bg-emerald-100 border border-emerald-200 rounded flex items-center gap-1 transition-colors cursor-pointer whitespace-nowrap"
                title="Export finished spool to Google Sheets / CSV and clear from SpoolVault"
              >
                <FileSpreadsheet className="w-3.5 h-3.5" />
                <span>Move to Archive</span>
              </button>
              <button
                type="button"
                onClick={() => onDeleteSpool(spool)}
                aria-label={`Delete finished spool ${spool.spoolCode}`}
                className="p-1.5 text-red-500 hover:text-red-700 hover:bg-red-50 rounded transition-colors cursor-pointer"
                title="Delete finished spool without exporting"
              >
                <Trash2 className="w-4 h-4" />
              </button>
            </>
          ) : (
            <button
              type="button"
              onClick={() => onDeleteSpool(spool)}
              aria-label={`Delete spool ${spool.spoolCode}`}
              className="p-1.5 text-slate-400 hover:text-red-600 hover:bg-red-50 rounded transition-colors cursor-pointer"
              title="Delete spool"
            >
              <Trash2 className="w-4 h-4" />
            </button>
          )}
        </div>
      </td>
    </tr>
  );
};
