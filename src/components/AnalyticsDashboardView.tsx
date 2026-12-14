import React, { useState } from 'react';
import { InventoryMetrics, SpoolRecord } from '../types';
import { BarChart3, PieChart, Layers, Scale } from 'lucide-react';

interface AnalyticsDashboardViewProps {
  metrics: InventoryMetrics;
  spools: SpoolRecord[];
  onFilterByMaterial: (material: string) => void;
  onFilterByColorSearch: (query: string) => void;
  onFilterLowStock: () => void;
  onFilterFinished: () => void;
}

const MATERIAL_CHART_COLORS = [
  '#0F172A', // Slate 900
  '#2563EB', // Blue 600
  '#059669', // Emerald 600
  '#D97706', // Amber 600
  '#7C3AED', // Violet 600
  '#DC2626', // Red 600
  '#0891B2', // Cyan 600
  '#4F46E5', // Indigo 600
  '#EA580C', // Orange 600
  '#475569', // Slate 600
  '#65A30D', // Lime 600
  '#9333EA', // Purple 600
  '#94A3B8', // Slate 400
];

export const AnalyticsDashboardView: React.FC<AnalyticsDashboardViewProps> = ({
  metrics,
  spools,
  onFilterByMaterial,
  onFilterByColorSearch,
  onFilterLowStock,
  onFilterFinished,
}) => {
  const [materialMetricMode, setMaterialMetricMode] = useState<'rolls' | 'weight'>('rolls');

  const maxMaterialRolls = Math.max(
    1,
    ...metrics.materialBreakdown.map((m) => m.spoolCount)
  );
  const maxMaterialGrams = Math.max(
    1,
    ...metrics.materialBreakdown.map((m) => m.remainingGrams)
  );
  const maxColorRolls = Math.max(
    1,
    ...metrics.colorBreakdown.map((c) => c.spoolCount)
  );

  // Compute SVG Donut segments for Color Breakdown across active spools
  const radius = 70;
  const circumference = 2 * Math.PI * radius;
  let cumulativeFraction = 0;

  const colorDonutSegments = metrics.colorBreakdown.map((item) => {
    const fraction = metrics.activeSpools > 0 ? item.spoolCount / metrics.activeSpools : 0;
    const strokeDasharray = `${fraction * circumference} ${circumference}`;
    const strokeDashoffset = -cumulativeFraction * circumference;
    cumulativeFraction += fraction;
    return {
      ...item,
      strokeDasharray,
      strokeDashoffset,
    };
  });

  // Compute Weight Distribution Histogram Buckets across all spools
  const weightBuckets = React.useMemo(() => {
    const buckets = [
      { label: 'Finished / Empty (0g · Status 2)', min: 0, max: 0, count: 0, color: 'bg-slate-400' },
      { label: 'Critical / Low (1–250g)', min: 1, max: 250, count: 0, color: 'bg-amber-600' },
      { label: 'Quarter to Half (251–500g)', min: 251, max: 500, count: 0, color: 'bg-blue-600' },
      { label: 'Half to Three-Quarter (501–750g)', min: 501, max: 750, count: 0, color: 'bg-emerald-600' },
      { label: 'Near Full / Sealed (751g+)', min: 751, max: 99999, count: 0, color: 'bg-slate-900' },
    ];
    for (const s of spools) {
      const isFin = s.status === 2 || s.remainingWeightG <= 0 || s.location.trim().toLowerCase() === 'finished';
      if (isFin) {
        buckets[0].count += 1;
      } else {
        for (let i = 1; i < buckets.length; i++) {
          const b = buckets[i];
          if (s.remainingWeightG >= b.min && s.remainingWeightG <= b.max) {
            b.count += 1;
            break;
          }
        }
      }
    }
    return buckets;
  }, [spools]);

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-4 border-b border-slate-200">
        <div>
          <h1 className="text-2xl font-bold text-slate-900 tracking-tight">
            Filament Inventory Analytics Dashboard
          </h1>
          <p className="text-sm text-slate-600 mt-1">
            Visual breakdown of <strong className="font-mono text-slate-900">{metrics.activeSpools} active rolls</strong>{' '}
            (plus <strong className="font-mono text-slate-700">{metrics.emptyCount} finished</strong> · {metrics.totalSpools} total in catalog) by polymer material type, color family, and remaining weight.
          </p>
        </div>
      </div>

      {/* Summary Statistics Strip (5 Key Metrics) */}
      <section
        aria-label="Dashboard Summary Statistics"
        className="grid grid-cols-2 lg:grid-cols-5 bg-white border border-slate-200 rounded-xl divide-y lg:divide-y-0 lg:divide-x divide-slate-200"
      >
        <div className="p-4 sm:p-5">
          <div className="text-xs font-medium text-slate-500">Total Active Rolls</div>
          <div className="mt-1 flex items-baseline justify-between gap-2">
            <span className="text-2xl font-bold font-mono tabular-nums text-slate-900">
              {metrics.activeSpools}
            </span>
            <button
              type="button"
              onClick={onFilterFinished}
              className="text-xs font-mono text-slate-600 hover:text-slate-900 underline cursor-pointer tabular-nums"
              title="Click to view or delete finished rolls"
            >
              +{metrics.emptyCount} finished ({metrics.totalSpools} total)
            </button>
          </div>
        </div>

        <div className="p-4 sm:p-5">
          <div className="text-xs font-medium text-slate-500">Avg Weight (Active Rolls)</div>
          <div className="mt-1 flex items-baseline justify-between">
            <span className="text-2xl font-bold font-mono tabular-nums text-emerald-700">
              {metrics.averageRemainingWeightG.toLocaleString()} g
            </span>
            <span className="text-xs text-slate-500 font-mono tabular-nums">
              per active roll
            </span>
          </div>
        </div>

        <div className="p-4 sm:p-5">
          <div className="text-xs font-medium text-slate-500">Total Net Filament</div>
          <div className="mt-1 flex items-baseline justify-between">
            <span className="text-2xl font-bold font-mono tabular-nums text-slate-900">
              {metrics.totalRemainingKg.toFixed(2)} kg
            </span>
            <span className="text-xs text-slate-500 font-mono tabular-nums">
              of {metrics.totalCapacityKg.toFixed(1)} kg
            </span>
          </div>
        </div>

        <div className="p-4 sm:p-5">
          <div className="text-xs font-medium text-slate-500">Material Categories</div>
          <div className="mt-1 flex items-baseline justify-between">
            <span className="text-2xl font-bold font-mono tabular-nums text-slate-900">
              {metrics.uniqueMaterials}
            </span>
            <span className="text-xs text-slate-500">
              Top: {metrics.materialBreakdown[0]?.material ?? 'N/A'}
            </span>
          </div>
        </div>

        <div className="p-4 sm:p-5 col-span-2 lg:col-span-1">
          <div className="text-xs font-medium text-slate-500">Low Stock Rolls (&le;250g)</div>
          <div className="mt-1 flex items-baseline justify-between">
            <span
              className={`text-2xl font-bold font-mono tabular-nums ${
                metrics.lowStockCount > 0 ? 'text-amber-700' : 'text-slate-900'
              }`}
            >
              {metrics.lowStockCount}
            </span>
            <button
              type="button"
              onClick={onFilterLowStock}
              className="text-xs text-slate-600 hover:text-slate-900 underline cursor-pointer"
            >
              Inspect low rolls
            </button>
          </div>
        </div>
      </section>

      {/* Primary Charts Grid: Material Type Breakdown + Color Breakdown */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-stretch">
        {/* Left Chart: Inventory Breakdown by Material Type (PLA, ABS, PETG, ASA, TPU, etc.) */}
        <section
          aria-label="Inventory Breakdown by Material Type Chart"
          className="lg:col-span-7 bg-white border border-slate-200 rounded-xl p-6 flex flex-col justify-between"
        >
          <div>
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-4 border-b border-slate-100">
              <div className="flex items-center gap-2">
                <BarChart3 className="w-5 h-5 text-slate-800 shrink-0" />
                <div>
                  <h2 className="text-base font-bold text-slate-900">
                    Active Inventory Breakdown by Material Type
                  </h2>
                  <p className="text-xs text-slate-500">
                    Click any material bar to filter your catalog by that polymer
                  </p>
                </div>
              </div>

              {/* Segmented Toggle: By Roll Count vs By Total Weight */}
              <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg self-start sm:self-auto">
                <button
                  type="button"
                  onClick={() => setMaterialMetricMode('rolls')}
                  className={`px-3 py-1 text-xs font-medium rounded-md transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                    materialMetricMode === 'rolls'
                      ? 'bg-white text-slate-900 shadow-xs font-semibold'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  By Roll Count
                </button>
                <button
                  type="button"
                  onClick={() => setMaterialMetricMode('weight')}
                  className={`px-3 py-1 text-xs font-medium rounded-md transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                    materialMetricMode === 'weight'
                      ? 'bg-white text-slate-900 shadow-xs font-semibold'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  By Remaining Weight (kg)
                </button>
              </div>
            </div>

            {/* Stacked Composition Bar across all active materials */}
            <div className="mt-4 mb-5">
              <div className="flex items-center justify-between text-xs text-slate-500 mb-1.5">
                <span>Material Share Across {metrics.activeSpools} Active Spools ({metrics.emptyCount} Finished Excluded)</span>
                <span className="font-mono tabular-nums">{metrics.totalRemainingKg.toFixed(2)} kg total</span>
              </div>
              <div className="w-full h-3 bg-slate-100 rounded-full overflow-hidden flex">
                {metrics.materialBreakdown.map((item, idx) => {
                  const pct =
                    materialMetricMode === 'rolls'
                      ? (item.spoolCount / Math.max(1, metrics.activeSpools)) * 100
                      : (item.remainingGrams / Math.max(1, metrics.totalRemainingKg * 1000)) * 100;
                  return (
                    <div
                      key={item.material}
                      style={{
                        width: `${pct}%`,
                        backgroundColor: MATERIAL_CHART_COLORS[idx % MATERIAL_CHART_COLORS.length],
                      }}
                      title={`${item.material}: ${item.spoolCount} active rolls (${(item.remainingGrams / 1000).toFixed(2)} kg)`}
                      className="h-full border-r border-white/40 last:border-r-0 transition-all duration-150"
                    />
                  );
                })}
              </div>
            </div>

            {/* Horizontal Bar Chart Rows */}
            <div className="space-y-3">
              {metrics.materialBreakdown.map((item, idx) => {
                const barPct =
                  materialMetricMode === 'rolls'
                    ? Math.round((item.spoolCount / maxMaterialRolls) * 100)
                    : Math.round((item.remainingGrams / maxMaterialGrams) * 100);
                const color = MATERIAL_CHART_COLORS[idx % MATERIAL_CHART_COLORS.length];

                return (
                  <button
                    key={item.material}
                    type="button"
                    onClick={() => onFilterByMaterial(item.material)}
                    className="w-full text-left group hover:bg-slate-50 p-1.5 -mx-1.5 rounded-lg transition-colors cursor-pointer"
                  >
                    <div className="flex items-center justify-between text-xs mb-1">
                      <div className="flex items-center gap-2">
                        <span
                          className="w-2.5 h-2.5 rounded-xs shrink-0"
                          style={{ backgroundColor: color }}
                        />
                        <span className="font-semibold text-slate-900 group-hover:underline">
                          {item.material}
                        </span>
                        <span className="text-slate-400" aria-hidden="true">·</span>
                        <span className="text-slate-500 font-mono tabular-nums">
                          Avg {item.averageRemainingGrams}g/roll
                        </span>
                      </div>
                      <div className="font-mono tabular-nums text-slate-800">
                        <strong className="font-semibold text-slate-900">
                          {item.spoolCount} {item.spoolCount === 1 ? 'roll' : 'rolls'}
                        </strong>
                        <span className="text-slate-400"> · </span>
                        <span>{(item.remainingGrams / 1000).toFixed(2)} kg</span>
                        <span className="text-slate-400"> · </span>
                        <span className="text-slate-500">{item.percentageOfRolls.toFixed(0)}%</span>
                      </div>
                    </div>
                    <div className="w-full h-2.5 bg-slate-100 rounded-full overflow-hidden">
                      <div
                        className="h-full rounded-full transition-all duration-150"
                        style={{
                          width: `${Math.max(4, barPct)}%`,
                          backgroundColor: color,
                        }}
                      />
                    </div>
                  </button>
                );
              })}
            </div>
          </div>
        </section>

        {/* Right Chart: Inventory Breakdown by Color Family (SVG Donut Chart + Swatch Bars) */}
        <section
          aria-label="Inventory Breakdown by Color Chart"
          className="lg:col-span-5 bg-white border border-slate-200 rounded-xl p-6 flex flex-col justify-between"
        >
          <div>
            <div className="flex items-center justify-between pb-4 border-b border-slate-100">
              <div className="flex items-center gap-2">
                <PieChart className="w-5 h-5 text-slate-800 shrink-0" />
                <div>
                  <h2 className="text-base font-bold text-slate-900">
                    Active Inventory Breakdown by Color
                  </h2>
                  <p className="text-xs text-slate-500">
                    Distribution across {metrics.colorBreakdown.length} active filament color families
                  </p>
                </div>
              </div>
            </div>

            {/* SVG Donut Chart + Center Summary */}
            <div className="my-5 flex flex-col sm:flex-row items-center justify-center gap-6">
              <div className="relative w-44 h-44 shrink-0 flex items-center justify-center">
                <svg className="w-44 h-44 -rotate-90" viewBox="0 0 180 180" role="img" aria-label="Color distribution donut chart">
                  <circle
                    cx="90"
                    cy="90"
                    r={radius}
                    fill="transparent"
                    stroke="#F1F5F9"
                    strokeWidth="22"
                  />
                  {colorDonutSegments.map((seg) => (
                    <circle
                      key={seg.colorGroup}
                      cx="90"
                      cy="90"
                      r={radius}
                      fill="transparent"
                      stroke={seg.colorHex === '#F8FAFC' ? '#CBD5E1' : seg.colorHex}
                      strokeWidth="22"
                      strokeDasharray={seg.strokeDasharray}
                      strokeDashoffset={seg.strokeDashoffset}
                    >
                      <title>
                        {seg.colorGroup}: {seg.spoolCount} active rolls ({(seg.remainingGrams / 1000).toFixed(2)} kg)
                      </title>
                    </circle>
                  ))}
                </svg>
                <div className="absolute inset-0 flex flex-col items-center justify-center text-center pointer-events-none">
                  <span className="text-2xl font-bold font-mono tabular-nums text-slate-900">
                    {metrics.activeSpools}
                  </span>
                  <span className="text-[11px] font-medium text-slate-500">
                    Active Rolls
                  </span>
                  <span className="text-[10px] font-mono text-slate-400 tabular-nums">
                    +{metrics.emptyCount} finished
                  </span>
                </div>
              </div>

              <div className="space-y-1.5 text-xs w-full sm:w-auto">
                <div className="font-semibold text-slate-800 mb-2">Top Active Color Families</div>
                {metrics.colorBreakdown.slice(0, 5).map((c) => (
                  <div key={c.colorGroup} className="flex items-center justify-between gap-4">
                    <div className="flex items-center gap-2">
                      <span
                        className="w-3 h-3 rounded-full border border-slate-300 shrink-0"
                        style={{ backgroundColor: c.colorHex }}
                      />
                      <span className="text-slate-700 font-medium">{c.colorGroup}</span>
                    </div>
                    <span className="font-mono font-semibold text-slate-900 tabular-nums">
                      {c.spoolCount} ({c.percentageOfRolls.toFixed(0)}%)
                    </span>
                  </div>
                ))}
              </div>
            </div>

            {/* Interactive Color Family Bar List */}
            <div className="space-y-2.5 pt-3 border-t border-slate-100">
              {metrics.colorBreakdown.map((item) => {
                const pct = Math.round((item.spoolCount / maxColorRolls) * 100);
                const searchKeyword = item.colorGroup.split(' ')[0];
                return (
                  <button
                    key={item.colorGroup}
                    type="button"
                    onClick={() => onFilterByColorSearch(searchKeyword)}
                    className="w-full text-left group hover:bg-slate-50 p-1.5 -mx-1.5 rounded-lg transition-colors cursor-pointer"
                  >
                    <div className="flex items-center justify-between text-xs mb-1">
                      <div className="flex items-center gap-2">
                        <span
                          className="w-3.5 h-3.5 rounded-full border border-slate-300 shrink-0 shadow-2xs"
                          style={{ backgroundColor: item.colorHex }}
                        />
                        <span className="font-semibold text-slate-900 group-hover:underline">
                          {item.colorGroup}
                        </span>
                      </div>
                      <div className="font-mono tabular-nums text-slate-700">
                        <strong className="text-slate-900">
                          {item.spoolCount} {item.spoolCount === 1 ? 'roll' : 'rolls'}
                        </strong>
                        <span className="text-slate-400"> · </span>
                        <span>{(item.remainingGrams / 1000).toFixed(2)} kg</span>
                      </div>
                    </div>
                    <div className="w-full h-2 bg-slate-100 rounded-full overflow-hidden">
                      <div
                        className="h-full rounded-full transition-all duration-150"
                        style={{
                          width: `${Math.max(5, pct)}%`,
                          backgroundColor: item.colorHex === '#F8FAFC' ? '#94A3B8' : item.colorHex,
                        }}
                      />
                    </div>
                  </button>
                );
              })}
            </div>
          </div>
        </section>
      </div>

      {/* Bottom Row: Remaining Weight Distribution Histogram + Material Summary Matrix */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        {/* Remaining Weight Distribution across Spools */}
        <section
          aria-label="Remaining Weight Distribution Chart"
          className="lg:col-span-5 bg-white border border-slate-200 rounded-xl p-6 space-y-4"
        >
          <div className="flex items-center justify-between pb-3 border-b border-slate-100">
            <div className="flex items-center gap-2">
              <Scale className="w-5 h-5 text-slate-800 shrink-0" />
              <div>
                <h2 className="text-base font-bold text-slate-900">
                  Spool Weight Capacity Distribution
                </h2>
                <p className="text-xs text-slate-500">
                  Avg active weight: <strong className="font-mono text-slate-900">{metrics.averageRemainingWeightG}g</strong> ·{' '}
                  <button
                    type="button"
                    onClick={onFilterFinished}
                    className="underline hover:text-slate-900 cursor-pointer"
                  >
                    Manage / Delete {metrics.emptyCount} Finished Rolls
                  </button>
                </p>
              </div>
            </div>
          </div>

          <div className="space-y-3.5 pt-1">
            {weightBuckets.map((b) => {
              const pct = metrics.totalSpools > 0 ? Math.round((b.count / metrics.totalSpools) * 100) : 0;
              return (
                <div key={b.label}>
                  <div className="flex items-center justify-between text-xs mb-1">
                    <span className="font-medium text-slate-800">{b.label}</span>
                    <span className="font-mono font-semibold text-slate-900 tabular-nums">
                      {b.count} spools ({pct}%)
                    </span>
                  </div>
                  <div className="w-full h-2.5 bg-slate-100 rounded-full overflow-hidden">
                    <div
                      className={`h-full ${b.color} rounded-full transition-all duration-150`}
                      style={{ width: `${Math.max(b.count > 0 ? 4 : 0, pct)}%` }}
                    />
                  </div>
                </div>
              );
            })}
          </div>
        </section>

        {/* Detailed Material Telemetry Table */}
        <section
          aria-label="Material Summary Table"
          className="lg:col-span-7 bg-white border border-slate-200 rounded-xl p-6"
        >
          <div className="flex items-center justify-between pb-3 border-b border-slate-100 mb-3">
            <div className="flex items-center gap-2">
              <Layers className="w-5 h-5 text-slate-800 shrink-0" />
              <div>
                <h2 className="text-base font-bold text-slate-900">
                  Active Material Type Average & Total Weight Matrix
                </h2>
                <p className="text-xs text-slate-500">
                  Quantitative summary of active roll count, total net weight, and average grams per active roll by polymer
                </p>
              </div>
            </div>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-slate-200 text-slate-500">
                  <th className="py-2 px-3">Material Type</th>
                  <th className="py-2 px-3 text-right">Active Rolls</th>
                  <th className="py-2 px-3 text-right">Share</th>
                  <th className="py-2 px-3 text-right">Total Remaining</th>
                  <th className="py-2 px-3 text-right">Avg Weight / Roll</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {metrics.materialBreakdown.map((m, idx) => (
                  <tr
                    key={m.material}
                    onClick={() => onFilterByMaterial(m.material)}
                    className="hover:bg-slate-50 cursor-pointer transition-colors"
                  >
                    <td className="py-2 px-3 font-semibold text-slate-900 flex items-center gap-2">
                      <span
                        className="w-2.5 h-2.5 rounded-xs shrink-0"
                        style={{ backgroundColor: MATERIAL_CHART_COLORS[idx % MATERIAL_CHART_COLORS.length] }}
                      />
                      <span>{m.material}</span>
                    </td>
                    <td className="py-2 px-3 text-right font-mono font-semibold text-slate-900 tabular-nums">
                      {m.spoolCount}
                    </td>
                    <td className="py-2 px-3 text-right font-mono text-slate-600 tabular-nums">
                      {m.percentageOfRolls.toFixed(1)}%
                    </td>
                    <td className="py-2 px-3 text-right font-mono font-semibold text-slate-900 tabular-nums">
                      {(m.remainingGrams / 1000).toFixed(2)} kg ({m.remainingGrams.toLocaleString()}g)
                    </td>
                    <td className="py-2 px-3 text-right font-mono text-emerald-700 font-semibold tabular-nums">
                      {m.averageRemainingGrams} g
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      </div>
    </div>
  );
};
