import {useFormFocus} from './useFormFocus';
import React, { useState } from 'react';
import { SpoolRecord } from '../types';
import { BRAND_EMPTY_SPOOL_WEIGHTS, calculateNetRemainingWeight } from '../utils/filamentLogic';
import { Scale, X } from 'lucide-react';

interface ScaleTareModalProps {
  spool: SpoolRecord;
  onClose: () => void;
  onApplyWeight: (spool: SpoolRecord, newRemainingWeightG: number, newEmptyTareG: number) => Promise<boolean>;
}

export const ScaleTareModal: React.FC<ScaleTareModalProps> = ({ spool, onClose, onApplyWeight }) => {
  const [grossScaleWeight, setGrossScaleWeight] = useState<string>(
    String(spool.remainingWeightG + spool.emptySpoolWeightG)
  );
  const [emptyTareWeight, setEmptyTareWeight] = useState<string>(String(spool.emptySpoolWeightG));
  const [failed, setFailed] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const formFocus=useFormFocus('#gross-scale-input',submitting,onClose);

  const grossNum = parseFloat(grossScaleWeight) || 0;
  const tareNum = parseFloat(emptyTareWeight) || 0;
  const netFilamentGrams = calculateNetRemainingWeight(grossNum, tareNum);

  const invalid=!grossScaleWeight || !emptyTareWeight || !Number.isInteger(grossNum) || !Number.isInteger(tareNum) ||
    tareNum<0 || tareNum>2000 || grossNum>12000 ? 'Enter whole grams. Gross weight must be 0–12,000g and tare 0–2,000g.'
    : grossNum<tareNum ? 'Gross weight cannot be less than the empty spool weight.'
    : grossNum-tareNum>10000 ? 'Net filament weight cannot exceed 10,000g.' : '';
  const lock=React.useRef(false);
  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if(invalid || lock.current)return;
    lock.current=true;
    setFailed(false);
    setSubmitting(true);
    try {
      const saved = await onApplyWeight(spool, netFilamentGrams, Math.max(0, Math.min(2000, Math.round(tareNum))));
      if (saved) onClose();
      else setFailed(true);
    } catch {
      setFailed(true);
    } finally {
      lock.current=false;
      setSubmitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4"
      {...formFocus} role="dialog"
      aria-modal="true"
      aria-labelledby="scale-tare-title"
    >
      <div className="bg-white border border-slate-200 rounded-xl max-w-md w-full p-4 sm:p-6 shadow-xl max-h-[calc(100dvh-2rem)] overflow-y-auto">
        <div className="flex items-center justify-between pb-4 border-b border-slate-200">
          <div className="flex items-center gap-2.5">
            <Scale className="w-5 h-5 text-slate-800" />
            <h2 id="scale-tare-title" className="text-lg font-bold text-slate-900">
              Digital Scale Tare Calculator
            </h2>
          </div>
          <button
            type="button"
            disabled={submitting} onClick={onClose}
            aria-label="Close scale calculator"
            className="p-1.5 text-slate-400 hover:text-slate-700 rounded-lg cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="mt-4 space-y-4">
          <div className="flex items-center justify-between text-xs text-slate-600 bg-slate-50 px-3 py-2.5 rounded-lg border border-slate-200">
            <div>
              <span className="font-mono font-semibold text-slate-900">{spool.spoolCode}</span>
              <span aria-hidden="true"> · </span>
              <span className="font-medium text-slate-900">{spool.brand} {spool.material}</span>
              <span aria-hidden="true"> · </span>
              <span>{spool.colorName}</span>
            </div>
            <span
              className="w-4 h-4 rounded-full border border-slate-300 shrink-0"
              style={{ backgroundColor: spool.colorHex }}
            />
          </div>

          <div>
            <label htmlFor="gross-scale-input" className="block text-xs font-semibold text-slate-700 mb-1">
              Total Gross Weight on Scale (Spool + Filament in grams)
            </label>
            <input
              id="gross-scale-input"
              type="number"
              min={0}
              max={12000}
              required
              value={grossScaleWeight}
              onChange={(e) => setGrossScaleWeight(e.target.value)}
              className="w-full px-3 py-2 text-base font-mono border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-slate-900"
              placeholder="e.g. 895"
            />
          </div>

          <div>
            <div className="flex items-center justify-between gap-2 mb-1.5">
              <label htmlFor="tare-spool-input" className="block text-xs font-semibold text-slate-700 whitespace-nowrap shrink-0">
                Empty Spool Tare (g)
              </label>
              <select
                aria-label="Select brand empty spool preset"
                onChange={(e) => {
                  if (e.target.value) setEmptyTareWeight(e.target.value);
                }}
                value=""
                className="text-xs text-slate-600 border border-slate-200 rounded px-2 py-0.5 bg-slate-50"
              >
                <option value="">Brand Tare Presets...</option>
                {Object.entries(BRAND_EMPTY_SPOOL_WEIGHTS).map(([label, weight]) => (
                  <option key={label} value={String(weight)}>
                    {label} ({weight}g)
                  </option>
                ))}
              </select>
            </div>
            <input
              id="tare-spool-input"
              type="number"
              min={0}
              max={2000}
              required
              value={emptyTareWeight}
              onChange={(e) => setEmptyTareWeight(e.target.value)}
              className="w-full px-3 py-2 text-sm font-mono border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-slate-900"
            />
          </div>

          <div className="bg-slate-900 text-white p-4 rounded-lg flex items-center justify-between">
            <div>
              <div className="text-xs text-slate-300">Calculated Net Remaining Filament</div>
              <div className="text-[11px] text-slate-400 font-mono">
                {Math.round(grossNum)}g gross − {Math.round(tareNum)}g empty spool
              </div>
            </div>
            <div className="text-2xl font-mono font-bold tabular-nums text-emerald-400">
              <output aria-label="Net filament weight">{invalid ? "—" : netFilamentGrams.toLocaleString()+" g"}</output>
            </div>
          </div>

          {invalid && <p role="alert" className="text-red-800 text-sm">{invalid}</p>}
          {!invalid && netFilamentGrams===0 && <p role="status" className="text-amber-900 text-sm">Saving zero grams will mark this spool as finished.</p>}
          {failed && <p role="alert">Weight could not be saved. Check the inventory and activity log before retrying.</p>}
          <div className="flex items-center justify-end gap-2 pt-2">
            <button
              type="button"
              disabled={submitting} onClick={onClose}
              className="px-4 py-2 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-lg transition-colors cursor-pointer whitespace-nowrap shrink-0"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={submitting || !!invalid}
              className="px-4 py-2 text-xs font-semibold text-white bg-slate-900 hover:bg-slate-800 rounded-lg transition-colors cursor-pointer whitespace-nowrap shrink-0"
            >
              {submitting ? 'Syncing...' : 'Save Net Weight'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
