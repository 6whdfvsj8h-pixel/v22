import React, { useState, useMemo } from 'react';
import {
  SpoolRecord,
  UsageScopeFilter,
  UsageLogEntry,
  CostConfigState,
  ReorderListItem,
} from '../types';
import {
  computeUsageAnalytics,
  isActiveSpool,
  computeLifespanAnalytics,
  computeReorderList,
  formatReorderListAsText,
  formatReorderListAsCsv,
  formatGbp,
  roundGbp,
} from '../utils/filamentLogic';
import {
  BarChart3,
  Palette,
  AlertTriangle,
  CheckCircle2,
  History,
  Scale,
  ArrowUpRight,
  Trash2,
  Clock,
  Flame,
  ShoppingCart,
  Copy,
  Download,
  Check,
  Plus,
  Minus,
  Edit2,
  Info,
} from 'lucide-react';

interface UsageAnalyticsViewProps {
  spools: SpoolRecord[];
  slotMapSlots: Record<string, string | null>;
  usageLog: UsageLogEntry[];
  costConfig?: CostConfigState | null;
  onClearUsageLog: () => void;
  onQuickAdjustWeight: (spool: SpoolRecord, deltaGrams: number) => void;
  onOpenScaleModal: (spool: SpoolRecord) => void;
  onJumpToCatalogSearch: (query: string, stockFilter?: 'ALL' | 'LOW' | 'HEALTHY' | 'FINISHED') => void;
  onJumpToCatalogMaterial: (material: string) => void;
  onEditSpool?: (spool: SpoolRecord) => void;
}

export const UsageAnalyticsView: React.FC<UsageAnalyticsViewProps> = ({
  spools,
  slotMapSlots,
  usageLog,
  costConfig,
  onClearUsageLog,
  onQuickAdjustWeight,
  onOpenScaleModal,
  onJumpToCatalogSearch,
  onJumpToCatalogMaterial,
  onEditSpool,
}) => {
  const [scope, setScope] = useState<UsageScopeFilter>('ALL');
  const [selectedMaterial, setSelectedMaterial] = useState<string>('ALL');
  const [colorGroupingMode, setColorGroupingMode] = useState<'shade' | 'family'>('shade');
  const [brandSortMode, setBrandSortMode] = useState<'consumed' | 'finished'>('consumed');

  // Lifespan & Reorder State
  const [lifespanViewMode, setLifespanViewMode] = useState<'material' | 'color' | 'ledger'>('material');
  const [includeSingleBackupLow, setIncludeSingleBackupLow] = useState<boolean>(false);
  const [unselectedReorderKeys, setUnselectedReorderKeys] = useState<Set<string>>(new Set());
  const [reorderQuantities, setReorderQuantities] = useState<Record<string, number>>({});
  const [copiedStatus, setCopiedStatus] = useState<boolean>(false);

  const totalCatalogCount = spools.length;
  const totalActiveCount = useMemo(() => spools.filter(isActiveSpool).length, [spools]);
  const totalFinishedCount = totalCatalogCount - totalActiveCount;

  const materialOptions = useMemo(() => {
    const set = new Set<string>();
    spools.forEach((s) => {
      if (s.material) set.add(s.material);
    });
    return Array.from(set).sort();
  }, [spools]);

  const usageMetrics = useMemo(
    () => computeUsageAnalytics(spools, scope, selectedMaterial),
    [spools, scope, selectedMaterial]
  );

  const lifespanMetrics = useMemo(
    () => computeLifespanAnalytics(spools, selectedMaterial),
    [spools, selectedMaterial]
  );

  const reorderMetrics = useMemo(
    () =>
      computeReorderList(
        spools,
        costConfig,
        selectedMaterial,
        includeSingleBackupLow,
        lifespanMetrics
      ),
    [spools, costConfig, selectedMaterial, includeSingleBackupLow, lifespanMetrics]
  );

  const sortedBrands = useMemo(() => {
    const list = [...usageMetrics.brandUsageBreakdown];
    if (brandSortMode === 'finished') {
      return list.sort(
        (a, b) =>
          b.finishedRolls - a.finishedRolls ||
          b.consumedGrams - a.consumedGrams ||
          b.totalRolls - a.totalRolls
      );
    }
    return list;
  }, [usageMetrics.brandUsageBreakdown, brandSortMode]);

  const activeColorBreakdown =
    colorGroupingMode === 'shade'
      ? usageMetrics.colorShadeUsageBreakdown
      : usageMetrics.colorFamilyUsageBreakdown;

  const maxBrandConsumedGrams = Math.max(
    1,
    ...sortedBrands.map((b) => b.consumedGrams)
  );

  const maxColorConsumedGrams = Math.max(
    1,
    ...activeColorBreakdown.map((c) => c.consumedGrams)
  );

  const maxLifespanDays = Math.max(
    1,
    ...lifespanMetrics.materialRankings.map((m) => m.averageDaysLasted)
  );

  const maxColorLifespanDays = Math.max(
    1,
    ...lifespanMetrics.colorRankings.map((c) => c.averageDaysLasted)
  );

  // Reorder list handlers
  const getItemQuantity = (item: ReorderListItem): number => {
    return reorderQuantities[item.itemKey] ?? item.defaultQuantity;
  };

  const handleQuantityChange = (itemKey: string, currentQty: number, delta: number) => {
    const next = Math.max(1, Math.min(20, currentQty + delta));
    setReorderQuantities((prev) => ({ ...prev, [itemKey]: next }));
  };

  const handleToggleReorderItem = (itemKey: string) => {
    setUnselectedReorderKeys((prev) => {
      const next = new Set(prev);
      if (next.has(itemKey)) {
        next.delete(itemKey);
      } else {
        next.add(itemKey);
      }
      return next;
    });
  };

  const allReorderItemsSelected = useMemo(() => {
    if (reorderMetrics.items.length === 0) return false;
    return reorderMetrics.items.every((i) => !unselectedReorderKeys.has(i.itemKey));
  }, [reorderMetrics.items, unselectedReorderKeys]);

  const handleToggleSelectAllReorder = () => {
    if (allReorderItemsSelected) {
      // Clear all
      setUnselectedReorderKeys(new Set(reorderMetrics.items.map((i) => i.itemKey)));
    } else {
      // Select all
      setUnselectedReorderKeys(new Set());
    }
  };

  const selectedReorderItems = useMemo(() => {
    return reorderMetrics.items.filter((i) => !unselectedReorderKeys.has(i.itemKey));
  }, [reorderMetrics.items, unselectedReorderKeys]);

  const selectedTotalRolls = useMemo(() => {
    return selectedReorderItems.reduce((sum, item) => {
      return sum + getItemQuantity(item);
    }, 0);
  }, [selectedReorderItems, reorderQuantities]);

  const selectedGrandTotalGbp = useMemo(() => {
    const total = selectedReorderItems.reduce((sum, item) => {
      return sum + item.unitPriceGbp * getItemQuantity(item);
    }, 0);
    return roundGbp(total);
  }, [selectedReorderItems, reorderQuantities]);

  const handleCopyShoppingList = async () => {
    if (selectedReorderItems.length === 0) return;
    const text = formatReorderListAsText(selectedReorderItems, reorderQuantities);
    let copied = false;
    try {
      if (navigator?.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
        copied = true;
      }
    } catch {
      // Permission denied or iframe constraint; fallback below
    }

    if (!copied) {
      try {
        const textarea = document.createElement('textarea');
        textarea.value = text;
        textarea.style.position = 'fixed';
        textarea.style.opacity = '0';
        document.body.appendChild(textarea);
        textarea.focus();
        textarea.select();
        document.execCommand('copy');
        document.body.removeChild(textarea);
      } catch (err) {
        console.warn('Fallback copy failed:', err);
      }
    }

    setCopiedStatus(true);
    setTimeout(() => setCopiedStatus(false), 3000);
  };

  const handleDownloadCsv = () => {
    if (selectedReorderItems.length === 0) return;
    const csvContent = formatReorderListAsCsv(selectedReorderItems, reorderQuantities);
    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `spoolvault-reorder-${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  };

  return (
    <div className="space-y-6">
      {/* Page Header & Roll Scope Toggle */}
      <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 pb-4 border-b border-slate-100">
          <div>
            <h1 className="text-2xl font-bold text-slate-900 tracking-tight">
              Filament Usage &amp; Restock Analytics
            </h1>
            <p className="text-sm text-slate-600 mt-1">
              Consumption insights calculated from{' '}
              <strong className="font-mono text-slate-900">
                {usageMetrics.totalSpoolsInScope} rolls
              </strong>{' '}
              ({usageMetrics.activeRollsInScope} active · {usageMetrics.finishedRollsInScope} finished) and live print weight deductions.
            </p>
          </div>

          {/* Confirmed Scope Filter Toggle: All (Active + Finished) | Active Only | Finished Only */}
          <div
            role="group"
            aria-label="Filter usage metrics by spool status"
            className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg self-start lg:self-auto"
          >
            <button
              type="button"
              onClick={() => setScope('ALL')}
              className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                scope === 'ALL'
                  ? 'bg-white text-slate-900 shadow-xs font-semibold'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              All Spools ({totalCatalogCount})
            </button>
            <button
              type="button"
              onClick={() => setScope('ACTIVE')}
              className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                scope === 'ACTIVE'
                  ? 'bg-white text-emerald-800 shadow-xs font-semibold'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Active Only ({totalActiveCount})
            </button>
            <button
              type="button"
              onClick={() => setScope('FINISHED')}
              className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                scope === 'FINISHED'
                  ? 'bg-white text-slate-900 shadow-xs font-semibold'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Finished Only ({totalFinishedCount})
            </button>
          </div>
        </div>

        {/* Material Filter Strip */}
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="text-xs font-semibold text-slate-500 mr-1">Polymer Filter:</span>
          <button
            type="button"
            onClick={() => setSelectedMaterial('ALL')}
            className={`px-3 py-1 text-xs font-medium rounded-md transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
              selectedMaterial === 'ALL'
                ? 'bg-slate-900 text-white'
                : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
            }`}
          >
            All Materials ({totalCatalogCount})
          </button>
          {materialOptions.map((mat) => {
            const count = spools.filter((s) => s.material === mat).length;
            return (
              <button
                key={mat}
                type="button"
                onClick={() => setSelectedMaterial(mat)}
                className={`px-3 py-1 text-xs font-medium rounded-md transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                  selectedMaterial === mat
                    ? 'bg-slate-900 text-white'
                    : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
                }`}
              >
                {mat} ({count})
              </button>
            );
          })}
        </div>
      </div>

      {/* 5-Column Usage Summary KPI Strip */}
      <section
        aria-label="Usage Summary Statistics"
        className="grid grid-cols-2 lg:grid-cols-5 bg-white border border-slate-200 rounded-xl divide-y lg:divide-y-0 lg:divide-x divide-slate-200"
      >
        <div className="p-4 sm:p-5">
          <div className="text-xs font-medium text-slate-500">Total Consumed Filament</div>
          <div className="mt-1 flex items-baseline justify-between gap-2">
            <span className="text-2xl font-bold font-mono tabular-nums text-slate-900">
              {usageMetrics.totalConsumedKg.toFixed(2)} kg
            </span>
            <span className="text-xs font-mono text-slate-500 tabular-nums">
              {usageMetrics.totalConsumedGrams.toLocaleString()}g ({usageMetrics.overallConsumptionPct}%)
            </span>
          </div>
        </div>

        <div className="p-4 sm:p-5">
          <div className="text-xs font-medium text-slate-500">Finished Rolls (Status 2)</div>
          <div className="mt-1 flex items-baseline justify-between gap-2">
            <span className="text-2xl font-bold font-mono tabular-nums text-slate-900">
              {usageMetrics.finishedRollsInScope}
            </span>
            <button
              type="button"
              onClick={() => onJumpToCatalogSearch('', 'FINISHED')}
              className="text-xs text-slate-600 hover:text-slate-900 underline cursor-pointer font-mono tabular-nums"
            >
              Manage finished
            </button>
          </div>
        </div>

        <div className="p-4 sm:p-5">
          <div className="text-xs font-medium text-slate-500">Top Consumed Brand</div>
          <div className="mt-1 flex items-baseline justify-between gap-2">
            <span className="text-lg font-bold text-slate-900 truncate">
              {usageMetrics.mostUsedBrand?.brand ?? 'None'}
            </span>
            <span className="text-xs font-mono text-emerald-700 font-semibold tabular-nums shrink-0">
              {usageMetrics.mostUsedBrand
                ? `${(usageMetrics.mostUsedBrand.consumedGrams / 1000).toFixed(2)} kg`
                : '0 kg'}
            </span>
          </div>
        </div>

        <div className="p-4 sm:p-5">
          <div className="text-xs font-medium text-slate-500">Most Used Colour</div>
          <div className="mt-1 flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 min-w-0">
              {usageMetrics.mostUsedColor && (
                <span
                  className="w-3.5 h-3.5 rounded-full border border-slate-300 shrink-0"
                  style={{ backgroundColor: usageMetrics.mostUsedColor.colorHex }}
                />
              )}
              <span className="text-base font-bold text-slate-900 truncate">
                {usageMetrics.mostUsedColor?.colorName ?? 'None'}
              </span>
            </div>
            <span className="text-xs font-mono text-slate-600 tabular-nums shrink-0">
              {usageMetrics.mostUsedColor
                ? `${usageMetrics.mostUsedColor.consumedGrams.toLocaleString()}g`
                : '0g'}
            </span>
          </div>
        </div>

        <div className="p-4 sm:p-5 col-span-2 lg:col-span-1">
          <div className="text-xs font-medium text-slate-500">Last-Roll Reorder Watch</div>
          <div className="mt-1 flex items-baseline justify-between gap-2">
            <span
              className={`text-2xl font-bold font-mono tabular-nums ${
                usageMetrics.reorderNeededCount > 0 ? 'text-red-600' : 'text-emerald-700'
              }`}
            >
              {usageMetrics.reorderNeededCount}
            </span>
            <span className="text-xs text-slate-500 font-mono tabular-nums">
              of {usageMetrics.lowStockWatchList.length} low (&le;250g)
            </span>
          </div>
        </div>
      </section>

      {/* Primary Charts Grid: Brand Consumption & Finished Rolls + Most Used Colours */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-stretch">
        {/* Left Chart: Brand Consumption & Finished Roll Counts */}
        <section
          aria-label="Brand Consumption and Finished Roll Counts"
          className="lg:col-span-7 bg-white border border-slate-200 rounded-xl p-6 flex flex-col justify-between"
        >
          <div>
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-4 border-b border-slate-100">
              <div className="flex items-center gap-2">
                <BarChart3 className="w-5 h-5 text-slate-800 shrink-0" />
                <div>
                  <h2 className="text-base font-bold text-slate-900">
                    Brand Consumption &amp; Finished Roll Counts
                  </h2>
                  <p className="text-xs text-slate-500">
                    Consumed filament vs. remaining stock and finished rolls per brand (click any brand to inspect rolls)
                  </p>
                </div>
              </div>

              <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg self-start sm:self-auto">
                <button
                  type="button"
                  onClick={() => setBrandSortMode('consumed')}
                  className={`px-3 py-1 text-xs font-medium rounded-md transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                    brandSortMode === 'consumed'
                      ? 'bg-white text-slate-900 shadow-xs font-semibold'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  By Consumed Weight
                </button>
                <button
                  type="button"
                  onClick={() => setBrandSortMode('finished')}
                  className={`px-3 py-1 text-xs font-medium rounded-md transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                    brandSortMode === 'finished'
                      ? 'bg-white text-slate-900 shadow-xs font-semibold'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  By Finished Rolls
                </button>
              </div>
            </div>

            {sortedBrands.length === 0 ? (
              <div className="py-12 text-center text-xs text-slate-500">
                No spools match the current filter scope.
              </div>
            ) : (
              <div className="mt-4 space-y-3.5">
                {sortedBrands.map((brandItem) => {
                  const consumedBarPct = Math.round(
                    (brandItem.consumedGrams / maxBrandConsumedGrams) * 100
                  );
                  return (
                    <button
                      key={brandItem.brand}
                      type="button"
                      onClick={() => onJumpToCatalogSearch(brandItem.brand)}
                      className="w-full text-left group hover:bg-slate-50 p-2 -mx-2 rounded-lg transition-colors cursor-pointer"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2 text-xs mb-1.5">
                        <div className="flex items-center gap-2">
                          <span className="font-bold text-slate-900 group-hover:underline">
                            {brandItem.brand}
                          </span>
                          <span className="text-slate-400" aria-hidden="true">·</span>
                          <span className="font-mono text-slate-600 tabular-nums">
                            {brandItem.totalRolls} {brandItem.totalRolls === 1 ? 'roll' : 'rolls'} ({brandItem.activeRolls} active ·{' '}
                            <strong className="text-slate-900">{brandItem.finishedRolls} finished</strong>)
                          </span>
                        </div>

                        <div className="font-mono tabular-nums text-slate-700">
                          <strong className="text-slate-900 font-semibold">
                            {(brandItem.consumedGrams / 1000).toFixed(2)} kg used
                          </strong>
                          <span className="text-slate-400"> · </span>
                          <span className="text-emerald-700">
                            {(brandItem.remainingGrams / 1000).toFixed(2)} kg left
                          </span>
                          <span className="text-slate-400"> · </span>
                          <span className="text-slate-500">{brandItem.consumptionRatePct}% burned</span>
                        </div>
                      </div>

                      {/* Dual-segment bar: Consumed (Slate-900) vs Remaining (Emerald-500/30) */}
                      <div className="w-full h-3 bg-slate-100 rounded-full overflow-hidden flex">
                        <div
                          className="h-full bg-slate-900 transition-all duration-150"
                          style={{
                            width: `${Math.max(brandItem.consumedGrams > 0 ? 4 : 0, consumedBarPct)}%`,
                          }}
                          title={`${brandItem.brand}: ${brandItem.consumedGrams.toLocaleString()}g consumed`}
                        />
                      </div>
                    </button>
                  );
                })}
              </div>
            )}

            {/* Quantitative Brand Consumption Matrix Table */}
            {sortedBrands.length > 0 && (
              <div className="mt-6 pt-4 border-t border-slate-100 overflow-x-auto">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="border-b border-slate-200 text-slate-500">
                      <th className="py-2 px-2">Brand</th>
                      <th className="py-2 px-2 text-right">Consumed</th>
                      <th className="py-2 px-2 text-right">Remaining</th>
                      <th className="py-2 px-2 text-right">Active Rolls</th>
                      <th className="py-2 px-2 text-right">Finished Rolls</th>
                      <th className="py-2 px-2 text-right">Burn Rate</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {sortedBrands.map((b) => (
                      <tr
                        key={b.brand}
                        onClick={() => onJumpToCatalogSearch(b.brand)}
                        className="hover:bg-slate-50 cursor-pointer transition-colors"
                      >
                        <td className="py-2 px-2 font-semibold text-slate-900">{b.brand}</td>
                        <td className="py-2 px-2 text-right font-mono font-semibold text-slate-900 tabular-nums">
                          {(b.consumedGrams / 1000).toFixed(2)} kg ({b.consumedGrams.toLocaleString()}g)
                        </td>
                        <td className="py-2 px-2 text-right font-mono text-emerald-700 tabular-nums">
                          {(b.remainingGrams / 1000).toFixed(2)} kg
                        </td>
                        <td className="py-2 px-2 text-right font-mono text-slate-700 tabular-nums">
                          {b.activeRolls}
                        </td>
                        <td className="py-2 px-2 text-right font-mono font-semibold text-slate-900 tabular-nums">
                          {b.finishedRolls}
                        </td>
                        <td className="py-2 px-2 text-right font-mono text-slate-600 tabular-nums">
                          {b.consumptionRatePct}%
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </section>

        {/* Right Chart: Most Used Colours Ranking */}
        <section
          aria-label="Most Used Colours Ranking"
          className="lg:col-span-5 bg-white border border-slate-200 rounded-xl p-6 flex flex-col justify-between"
        >
          <div>
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-4 border-b border-slate-100">
              <div className="flex items-center gap-2">
                <Palette className="w-5 h-5 text-slate-800 shrink-0" />
                <div>
                  <h2 className="text-base font-bold text-slate-900">
                    Most Used Colours
                  </h2>
                  <p className="text-xs text-slate-500">
                    Ranked by total filament printed across active and finished rolls
                  </p>
                </div>
              </div>

              <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg self-start sm:self-auto">
                <button
                  type="button"
                  onClick={() => setColorGroupingMode('shade')}
                  className={`px-2.5 py-1 text-xs font-medium rounded-md transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                    colorGroupingMode === 'shade'
                      ? 'bg-white text-slate-900 shadow-xs font-semibold'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  Exact Shades
                </button>
                <button
                  type="button"
                  onClick={() => setColorGroupingMode('family')}
                  className={`px-2.5 py-1 text-xs font-medium rounded-md transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                    colorGroupingMode === 'family'
                      ? 'bg-white text-slate-900 shadow-xs font-semibold'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  Colour Families
                </button>
              </div>
            </div>

            {activeColorBreakdown.length === 0 ? (
              <div className="py-12 text-center text-xs text-slate-500">
                No colour usage data for this filter.
              </div>
            ) : (
              <div className="mt-4 space-y-3">
                {activeColorBreakdown.slice(0, 10).map((item, idx) => {
                  const pct = Math.round((item.consumedGrams / maxColorConsumedGrams) * 100);
                  const isLightHex =
                    item.colorHex.toUpperCase() === '#FFFFFF' ||
                    item.colorHex.toUpperCase() === '#F8FAFC' ||
                    item.colorHex.toUpperCase() === '#FEFCE8';
                  const searchKeyword =
                    colorGroupingMode === 'shade'
                      ? item.colorName
                      : item.colorGroup.split(' ')[0];

                  return (
                    <button
                      key={item.colorKey}
                      type="button"
                      onClick={() => onJumpToCatalogSearch(searchKeyword)}
                      className="w-full text-left group hover:bg-slate-50 p-1.5 -mx-1.5 rounded-lg transition-colors cursor-pointer"
                    >
                      <div className="flex items-center justify-between gap-2 text-xs mb-1">
                        <div className="flex items-center gap-2 min-w-0">
                          <span className="font-mono text-[11px] text-slate-400 w-5 shrink-0 tabular-nums">
                            {String(idx + 1).padStart(2, '0')}.
                          </span>
                          <span
                            className="w-4 h-4 rounded-full border border-slate-300 shrink-0 shadow-2xs"
                            style={{ backgroundColor: item.colorHex }}
                          />
                          <span className="font-semibold text-slate-900 group-hover:underline truncate">
                            {item.colorName}
                          </span>
                          <span className="text-slate-400 shrink-0" aria-hidden="true">·</span>
                          <span className="text-slate-500 truncate">
                            {item.materials.slice(0, 2).join(', ')}
                          </span>
                        </div>

                        <div className="font-mono tabular-nums text-slate-700 shrink-0">
                          <strong className="text-slate-900">
                            {item.consumedGrams.toLocaleString()}g
                          </strong>
                          <span className="text-slate-400"> · </span>
                          <span>
                            {item.totalRolls}r
                            {item.finishedRolls > 0 ? ` (${item.finishedRolls} fin)` : ''}
                          </span>
                        </div>
                      </div>

                      <div className="w-full h-2.5 bg-slate-100 rounded-full overflow-hidden">
                        <div
                          className="h-full rounded-full transition-all duration-150"
                          style={{
                            width: `${Math.max(item.consumedGrams > 0 ? 5 : 0, pct)}%`,
                            backgroundColor: isLightHex ? '#94A3B8' : item.colorHex,
                          }}
                        />
                      </div>
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          {/* Bottom Colour Family Consumption Summary Table to balance the 2-column grid */}
          {usageMetrics.colorFamilyUsageBreakdown.length > 0 && (
            <div className="mt-6 pt-4 border-t border-slate-100 overflow-x-auto">
              <div className="text-xs font-semibold text-slate-800 mb-2">
                Consumption by Colour Family
              </div>
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="border-b border-slate-200 text-slate-500">
                    <th className="py-1.5 px-2">Colour Family</th>
                    <th className="py-1.5 px-2 text-right">Consumed</th>
                    <th className="py-1.5 px-2 text-right">Active</th>
                    <th className="py-1.5 px-2 text-right">Finished</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {usageMetrics.colorFamilyUsageBreakdown.slice(0, 7).map((fam) => (
                    <tr
                      key={fam.colorKey}
                      onClick={() => onJumpToCatalogSearch(fam.colorGroup.split(' ')[0])}
                      className="hover:bg-slate-50 cursor-pointer transition-colors"
                    >
                      <td className="py-1.5 px-2 font-medium text-slate-900 flex items-center gap-2">
                        <span
                          className="w-2.5 h-2.5 rounded-full border border-slate-300 shrink-0"
                          style={{ backgroundColor: fam.colorHex }}
                        />
                        <span className="truncate">{fam.colorGroup}</span>
                      </td>
                      <td className="py-1.5 px-2 text-right font-mono font-semibold text-slate-900 tabular-nums">
                        {(fam.consumedGrams / 1000).toFixed(2)} kg
                      </td>
                      <td className="py-1.5 px-2 text-right font-mono text-slate-700 tabular-nums">
                        {fam.activeRolls}
                      </td>
                      <td className="py-1.5 px-2 text-right font-mono font-semibold text-slate-900 tabular-nums">
                        {fam.finishedRolls}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      </div>

      {/* Section 3: Spool Lifespan & Fastest-Used Breakdown (#3) */}
      <section
        aria-label="Spool Lifespan and Fastest-Used Breakdown"
        className="bg-white border border-slate-200 rounded-xl overflow-hidden space-y-4 p-5"
      >
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 pb-4 border-b border-slate-100">
          <div className="flex items-center gap-2.5">
            <Clock className="w-5 h-5 text-indigo-600 shrink-0" />
            <div>
              <h2 className="text-base font-bold text-slate-900">
                Spool Lifespan &amp; Fastest-Used Breakdown
              </h2>
              <p className="text-xs text-slate-500">
                Average days lasted, daily burn rates (g/day), and fastest-consumed materials &amp; colours based on completed rolls
              </p>
            </div>
          </div>

          {/* View Mode Toggle: By Material | By Colour | Completed Rolls Ledger */}
          <div
            role="group"
            aria-label="Lifespan display breakdown mode"
            className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg self-start lg:self-auto text-xs"
          >
            <button
              type="button"
              onClick={() => setLifespanViewMode('material')}
              className={`px-3 py-1.5 font-medium rounded-md transition-colors cursor-pointer whitespace-nowrap ${
                lifespanViewMode === 'material'
                  ? 'bg-white text-slate-900 shadow-xs font-semibold'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              By Material ({lifespanMetrics.materialRankings.length})
            </button>
            <button
              type="button"
              onClick={() => setLifespanViewMode('color')}
              className={`px-3 py-1.5 font-medium rounded-md transition-colors cursor-pointer whitespace-nowrap ${
                lifespanViewMode === 'color'
                  ? 'bg-white text-slate-900 shadow-xs font-semibold'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              By Colour ({lifespanMetrics.colorRankings.length})
            </button>
            <button
              type="button"
              onClick={() => setLifespanViewMode('ledger')}
              className={`px-3 py-1.5 font-medium rounded-md transition-colors cursor-pointer whitespace-nowrap ${
                lifespanViewMode === 'ledger'
                  ? 'bg-white text-slate-900 shadow-xs font-semibold'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Completed Rolls Ledger ({lifespanMetrics.completedRollsLedger.length})
            </button>
          </div>
        </div>

        {/* Lifespan KPI Cards Strip */}
        <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
          <div className="p-3 bg-slate-50 border border-slate-200/80 rounded-lg">
            <div className="text-[11px] font-medium text-slate-500">Average Roll Lifespan</div>
            <div className="mt-1 flex items-baseline gap-1.5">
              <span className="text-xl font-bold font-mono text-slate-900 tabular-nums">
                {lifespanMetrics.averageDaysPerRoll}
              </span>
              <span className="text-xs text-slate-600 font-medium">days/roll</span>
            </div>
            <div className="text-[10px] text-slate-500 mt-0.5">
              Across {lifespanMetrics.rollsWithLifespanData} roll{lifespanMetrics.rollsWithLifespanData !== 1 ? 's' : ''} with dates
            </div>
          </div>

          <div className="p-3 bg-slate-50 border border-slate-200/80 rounded-lg">
            <div className="text-[11px] font-medium text-slate-500">Fastest Polymer</div>
            <div className="mt-1 flex items-baseline gap-1.5">
              <span className="text-base font-bold text-indigo-700 truncate">
                {lifespanMetrics.fastestMaterial?.material ?? '—'}
              </span>
              {lifespanMetrics.fastestMaterial && (
                <span className="text-xs font-mono font-semibold text-slate-700 tabular-nums">
                  ~{lifespanMetrics.fastestMaterial.averageDaysLasted}d
                </span>
              )}
            </div>
            <div className="text-[10px] text-slate-500 mt-0.5">
              {lifespanMetrics.fastestMaterial
                ? `${lifespanMetrics.fastestMaterial.burnRateGPerDay}g/day · ${lifespanMetrics.fastestMaterial.finishedRollsCount} roll(s)`
                : 'No finished rolls'}
            </div>
          </div>

          <div className="p-3 bg-slate-50 border border-slate-200/80 rounded-lg">
            <div className="text-[11px] font-medium text-slate-500">Fastest Colour Shade</div>
            <div className="mt-1 flex items-center gap-1.5">
              {lifespanMetrics.fastestColor && (
                <span
                  className="w-3 h-3 rounded-full border border-slate-300 shrink-0"
                  style={{ backgroundColor: lifespanMetrics.fastestColor.colorHex }}
                />
              )}
              <span className="text-base font-bold text-slate-900 truncate">
                {lifespanMetrics.fastestColor?.colorName ?? '—'}
              </span>
              {lifespanMetrics.fastestColor && (
                <span className="text-xs font-mono font-semibold text-slate-700 tabular-nums">
                  ~{lifespanMetrics.fastestColor.averageDaysLasted}d
                </span>
              )}
            </div>
            <div className="text-[10px] text-slate-500 mt-0.5">
              {lifespanMetrics.fastestColor
                ? `${lifespanMetrics.fastestColor.burnRateGPerDay}g/day · ${lifespanMetrics.fastestColor.finishedRollsCount} roll(s)`
                : 'No finished rolls'}
            </div>
          </div>

          <div className="p-3 bg-slate-50 border border-slate-200/80 rounded-lg">
            <div className="text-[11px] font-medium text-slate-500">Overall Burn Rate</div>
            <div className="mt-1 flex items-baseline gap-1.5">
              <span className="text-xl font-bold font-mono text-emerald-800 tabular-nums">
                {lifespanMetrics.averageBurnRateGPerDay}
              </span>
              <span className="text-xs text-slate-600 font-medium">g/day</span>
            </div>
            <div className="text-[10px] text-slate-500 mt-0.5">
              Average grams consumed per active day
            </div>
          </div>
        </div>

        {/* View Content */}
        {lifespanMetrics.rollsWithLifespanData === 0 ? (
          <div className="p-6 bg-slate-50 border border-dashed border-slate-200 rounded-lg text-center space-y-1 text-xs text-slate-600">
            <Info className="w-5 h-5 text-slate-400 mx-auto mb-1" />
            <p className="font-semibold text-slate-800">
              No completed rolls have both Date Entered and Date Finished recorded yet.
            </p>
            <p className="text-slate-500">
              Whenever a spool is marked <strong>Finished</strong> (or unloaded with 0g), its Date Finished is automatically stamped. You can also backfill dates on existing finished rolls using the Edit Spool modal.
            </p>
          </div>
        ) : lifespanViewMode === 'material' ? (
          <div className="space-y-3">
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              {lifespanMetrics.materialRankings.map((m) => {
                const widthPct = Math.max(8, Math.min(100, Math.round((m.averageDaysLasted / maxLifespanDays) * 100)));
                return (
                  <button
                    key={m.material}
                    type="button"
                    onClick={() => onJumpToCatalogMaterial(m.material)}
                    className="p-3 bg-white border border-slate-200 rounded-lg text-left hover:border-slate-300 hover:shadow-xs transition-all cursor-pointer group space-y-2"
                  >
                    <div className="flex items-center justify-between text-xs">
                      <div className="font-bold text-slate-900 group-hover:text-indigo-600 transition-colors flex items-center gap-1.5">
                        <span>{m.material}</span>
                        <ArrowUpRight className="w-3.5 h-3.5 text-slate-400 group-hover:text-indigo-600 transition-colors" />
                      </div>
                      <div className="font-mono text-slate-600 tabular-nums">
                        <strong className="text-slate-900">{m.averageDaysLasted}</strong> days avg · <strong className="text-slate-900">{m.burnRateGPerDay}</strong> g/day
                      </div>
                    </div>
                    {/* Visual bar */}
                    <div className="h-2 bg-slate-100 rounded-full overflow-hidden">
                      <div
                        className="h-full bg-indigo-600 rounded-full"
                        style={{ width: `${widthPct}%` }}
                      />
                    </div>
                    <div className="flex items-center justify-between text-[11px] text-slate-500">
                      <span>{m.finishedRollsCount} completed roll{m.finishedRollsCount !== 1 ? 's' : ''}</span>
                      <span className="font-mono tabular-nums">{(m.totalConsumedGrams / 1000).toFixed(2)} kg total burned</span>
                    </div>
                  </button>
                );
              })}
            </div>
          </div>
        ) : lifespanViewMode === 'color' ? (
          <div className="space-y-3">
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              {lifespanMetrics.colorRankings.map((c) => {
                const widthPct = Math.max(8, Math.min(100, Math.round((c.averageDaysLasted / maxColorLifespanDays) * 100)));
                return (
                  <button
                    key={c.colorKey}
                    type="button"
                    onClick={() => onJumpToCatalogSearch(c.colorName)}
                    className="p-3 bg-white border border-slate-200 rounded-lg text-left hover:border-slate-300 hover:shadow-xs transition-all cursor-pointer group space-y-2"
                  >
                    <div className="flex items-center justify-between text-xs">
                      <div className="font-bold text-slate-900 flex items-center gap-2 group-hover:text-indigo-600 transition-colors">
                        <span
                          className="w-3.5 h-3.5 rounded-full border border-slate-300 shrink-0"
                          style={{ backgroundColor: c.colorHex }}
                        />
                        <span className="truncate">{c.colorName}</span>
                        <ArrowUpRight className="w-3.5 h-3.5 text-slate-400 group-hover:text-indigo-600 transition-colors" />
                      </div>
                      <div className="font-mono text-slate-600 tabular-nums whitespace-nowrap">
                        <strong className="text-slate-900">{c.averageDaysLasted}</strong> days avg · <strong className="text-slate-900">{c.burnRateGPerDay}</strong> g/day
                      </div>
                    </div>
                    <div className="h-2 bg-slate-100 rounded-full overflow-hidden">
                      <div
                        className="h-full bg-slate-800 rounded-full"
                        style={{ width: `${widthPct}%` }}
                      />
                    </div>
                    <div className="flex items-center justify-between text-[11px] text-slate-500">
                      <span>{c.colorGroup}</span>
                      <span>{c.finishedRollsCount} completed roll{c.finishedRollsCount !== 1 ? 's' : ''}</span>
                    </div>
                  </button>
                );
              })}
            </div>
          </div>
        ) : (
          /* Completed Rolls Ledger */
          <div className="overflow-x-auto border border-slate-200 rounded-lg">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50 text-[11px] font-semibold text-slate-600">
                  <th className="py-2.5 px-3">Spool #</th>
                  <th className="py-2.5 px-3">Brand &amp; Material</th>
                  <th className="py-2.5 px-3">Colour</th>
                  <th className="py-2.5 px-3">Date Entered</th>
                  <th className="py-2.5 px-3">Date Finished</th>
                  <th className="py-2.5 px-3 text-right">Days Lasted</th>
                  <th className="py-2.5 px-3 text-right">Burn Rate</th>
                  {onEditSpool && <th className="py-2.5 px-3 text-right">Action</th>}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {lifespanMetrics.completedRollsLedger.map((item) => (
                  <tr key={item.spoolId} className="hover:bg-slate-50 transition-colors">
                    <td className="py-2.5 px-3 font-mono font-bold text-slate-900 tabular-nums">
                      #{item.spoolCode}
                    </td>
                    <td className="py-2.5 px-3 text-slate-800">
                      {item.brand} <span className="text-slate-400">·</span> {item.material}
                    </td>
                    <td className="py-2.5 px-3">
                      <div className="flex items-center gap-2">
                        <span
                          className="w-3 h-3 rounded-full border border-slate-300 shrink-0"
                          style={{ backgroundColor: item.colorHex }}
                        />
                        <span className="font-medium text-slate-800">{item.colorName}</span>
                      </div>
                    </td>
                    <td className="py-2.5 px-3 font-mono text-slate-600 tabular-nums">
                      {item.enteredDate}
                    </td>
                    <td className="py-2.5 px-3 font-mono text-slate-600 tabular-nums">
                      {item.finishedDate}
                    </td>
                    <td className="py-2.5 px-3 text-right font-mono font-bold text-indigo-700 tabular-nums">
                      {item.daysLasted} day{item.daysLasted !== 1 ? 's' : ''}
                    </td>
                    <td className="py-2.5 px-3 text-right font-mono font-semibold text-slate-900 tabular-nums">
                      {item.burnRateGPerDay} g/day
                    </td>
                    {onEditSpool && (
                      <td className="py-2.5 px-3 text-right">
                        <button
                          type="button"
                          onClick={() => onEditSpool(item.spool)}
                          className="px-2 py-1 text-[11px] font-medium text-slate-600 hover:text-slate-900 bg-slate-100 hover:bg-slate-200 rounded inline-flex items-center gap-1 cursor-pointer transition-colors"
                        >
                          <Edit2 className="w-3 h-3" />
                          <span>Edit Dates</span>
                        </button>
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* Section 4: One-Click GBP Reorder List (#6) */}
      <section
        aria-label="One-Click GBP Reorder List"
        className="bg-white border border-slate-200 rounded-xl overflow-hidden space-y-4 p-5"
      >
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-4 border-b border-slate-100">
          <div className="flex items-center gap-2.5">
            <ShoppingCart className="w-5 h-5 text-emerald-700 shrink-0" />
            <div>
              <h2 className="text-base font-bold text-slate-900">
                One-Click GBP Reorder List
              </h2>
              <p className="text-xs text-slate-500">
                Depleted and critical rolls lacking a healthy backup, grouped by Brand + Material + Colour and priced in GBP (£)
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-3 self-start sm:self-auto text-xs">
            <label className="flex items-center gap-2 text-slate-700 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={includeSingleBackupLow}
                onChange={(e) => setIncludeSingleBackupLow(e.target.checked)}
                className="w-4 h-4 rounded border-slate-300 text-slate-900 focus:ring-slate-900 cursor-pointer"
              />
              <span>Include low rolls with 1 backup</span>
            </label>

            <div className="flex items-center gap-2 font-mono tabular-nums">
              <span className="px-2 py-0.5 rounded text-[11px] font-semibold bg-red-100 text-red-800">
                {reorderMetrics.outOfStockCount} Out of Stock
              </span>
              <span className="px-2 py-0.5 rounded text-[11px] font-semibold bg-amber-100 text-amber-800">
                {reorderMetrics.lowStockCount} Low Stock
              </span>
            </div>
          </div>
        </div>

        {reorderMetrics.items.length === 0 ? (
          <div className="p-8 text-center space-y-2 bg-slate-50 border border-dashed border-slate-200 rounded-lg">
            <CheckCircle2 className="w-6 h-6 text-emerald-600 mx-auto" />
            <p className="text-sm font-semibold text-slate-900">
              All filaments are well stocked!
            </p>
            <p className="text-xs text-slate-500">
              No depleted or critical rolls currently require reordering for the selected filter.
            </p>
          </div>
        ) : (
          <>
            <div className="overflow-x-auto border border-slate-200 rounded-lg">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50 text-[11px] font-semibold text-slate-600">
                    <th className="py-2.5 px-3 w-8">
                      <input
                        type="checkbox"
                        checked={allReorderItemsSelected}
                        onChange={handleToggleSelectAllReorder}
                        aria-label="Select or deselect all items"
                        className="w-4 h-4 rounded border-slate-300 text-slate-900 focus:ring-slate-900 cursor-pointer"
                      />
                    </th>
                    <th className="py-2.5 px-3">Status</th>
                    <th className="py-2.5 px-3">Brand &amp; Colour</th>
                    <th className="py-2.5 px-3">Material</th>
                    <th className="py-2.5 px-3">Trigger Reason &amp; Stock</th>
                    <th className="py-2.5 px-3">Typical Lifespan</th>
                    <th className="py-2.5 px-3 text-center">Order Qty</th>
                    <th className="py-2.5 px-3 text-right">Unit Price</th>
                    <th className="py-2.5 px-3 text-right">Subtotal</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {reorderMetrics.items.map((item) => {
                    const isSelected = !unselectedReorderKeys.has(item.itemKey);
                    const qty = getItemQuantity(item);
                    const lineSubtotal = roundGbp(item.unitPriceGbp * qty);

                    return (
                      <tr
                        key={item.itemKey}
                        className={`transition-colors ${
                          isSelected ? 'bg-white hover:bg-slate-50' : 'bg-slate-50/60 opacity-60 hover:opacity-90'
                        }`}
                      >
                        <td className="py-3 px-3">
                          <input
                            type="checkbox"
                            checked={isSelected}
                            onChange={() => handleToggleReorderItem(item.itemKey)}
                            aria-label={`Select ${item.brand} ${item.material} ${item.colorName}`}
                            className="w-4 h-4 rounded border-slate-300 text-slate-900 focus:ring-slate-900 cursor-pointer"
                          />
                        </td>
                        <td className="py-3 px-3 whitespace-nowrap">
                          {item.urgency === 'out_of_stock' ? (
                            <span className="px-2 py-0.5 rounded text-[11px] font-bold bg-red-100 text-red-800">
                              Out of Stock
                            </span>
                          ) : (
                            <span className="px-2 py-0.5 rounded text-[11px] font-semibold bg-amber-100 text-amber-800">
                              Low Stock
                            </span>
                          )}
                        </td>
                        <td className="py-3 px-3">
                          <div className="flex items-center gap-2">
                            <span
                              className="w-3.5 h-3.5 rounded-full border border-slate-300 shrink-0"
                              style={{ backgroundColor: item.colorHex }}
                            />
                            <div>
                              <div className="font-bold text-slate-900">
                                {item.brand} · {item.colorName}
                              </div>
                              <div className="text-[11px] text-slate-500 font-mono">
                                Spool codes: {item.matchingSpoolCodes.map((c) => `#${c}`).join(', ')}
                              </div>
                            </div>
                          </div>
                        </td>
                        <td className="py-3 px-3 font-medium text-slate-800">
                          {item.material}
                        </td>
                        <td className="py-3 px-3">
                          <div className="text-slate-800 font-medium">{item.triggerReason}</div>
                          <div className="text-[11px] text-slate-500">
                            {item.healthyBackupCount === 0
                              ? 'Zero backup rolls in inventory'
                              : `${item.healthyBackupCount} backup roll (>250g) in stock`}
                          </div>
                        </td>
                        <td className="py-3 px-3 font-mono text-slate-600 tabular-nums">
                          {item.typicalDaysPerRoll !== null && item.typicalDaysPerRoll !== undefined
                            ? `~${item.typicalDaysPerRoll}d/roll`
                            : '—'}
                        </td>
                        <td className="py-3 px-3">
                          <div className="flex items-center justify-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => handleQuantityChange(item.itemKey, qty, -1)}
                              disabled={qty <= 1}
                              aria-label="Decrease quantity"
                              className="w-6 h-6 rounded flex items-center justify-center bg-slate-100 hover:bg-slate-200 disabled:opacity-30 disabled:cursor-not-allowed text-slate-700 font-bold cursor-pointer"
                            >
                              <Minus className="w-3 h-3" />
                            </button>
                            <span className="w-6 text-center font-mono font-bold text-slate-900 tabular-nums">
                              {qty}
                            </span>
                            <button
                              type="button"
                              onClick={() => handleQuantityChange(item.itemKey, qty, 1)}
                              disabled={qty >= 20}
                              aria-label="Increase quantity"
                              className="w-6 h-6 rounded flex items-center justify-center bg-slate-100 hover:bg-slate-200 disabled:opacity-30 disabled:cursor-not-allowed text-slate-700 font-bold cursor-pointer"
                            >
                              <Plus className="w-3 h-3" />
                            </button>
                          </div>
                        </td>
                        <td className="py-3 px-3 text-right font-mono font-medium text-slate-700 tabular-nums">
                          {formatGbp(item.unitPriceGbp)}
                        </td>
                        <td className="py-3 px-3 text-right font-mono font-bold text-slate-900 tabular-nums">
                          {formatGbp(lineSubtotal)}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            {/* Bottom Actions & Tally Strip */}
            <div className="p-4 bg-slate-50 border border-slate-200 rounded-lg flex flex-col sm:flex-row sm:items-center justify-between gap-4">
              <div className="space-y-0.5">
                <div className="text-xs font-medium text-slate-500">
                  Order Summary ({selectedReorderItems.length} line item{selectedReorderItems.length !== 1 ? 's' : ''} selected)
                </div>
                <div className="flex items-baseline gap-2">
                  <span className="text-xl font-bold font-mono text-slate-900 tabular-nums">
                    {selectedTotalRolls} roll{selectedTotalRolls !== 1 ? 's' : ''}
                  </span>
                  <span className="text-slate-400">·</span>
                  <span className="text-xs text-slate-600 font-medium">Estimated Total:</span>
                  <span className="text-xl font-bold font-mono text-emerald-700 tabular-nums">
                    {formatGbp(selectedGrandTotalGbp)}
                  </span>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={handleCopyShoppingList}
                  disabled={selectedReorderItems.length === 0}
                  className="px-3.5 py-2 text-xs font-semibold rounded-lg bg-slate-900 hover:bg-slate-800 disabled:opacity-40 disabled:cursor-not-allowed text-white inline-flex items-center gap-1.5 shadow-xs transition-colors cursor-pointer"
                >
                  {copiedStatus ? (
                    <>
                      <Check className="w-3.5 h-3.5 text-emerald-400" />
                      <span>Copied to Clipboard!</span>
                    </>
                  ) : (
                    <>
                      <Copy className="w-3.5 h-3.5" />
                      <span>Copy Shopping List</span>
                    </>
                  )}
                </button>

                <button
                  type="button"
                  onClick={handleDownloadCsv}
                  disabled={selectedReorderItems.length === 0}
                  className="px-3.5 py-2 text-xs font-semibold rounded-lg bg-white border border-slate-300 hover:bg-slate-100 disabled:opacity-40 disabled:cursor-not-allowed text-slate-700 inline-flex items-center gap-1.5 transition-colors cursor-pointer"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>Download Reorder CSV</span>
                </button>
              </div>
            </div>
          </>
        )}
      </section>

      {/* Section 5: Low-Stock & Restock Watch List (Backup-Aware) */}
      <section
        aria-label="Low-Stock and Restock Watch List"
        className="bg-white border border-slate-200 rounded-xl overflow-hidden"
      >
        <div className="p-5 border-b border-slate-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <AlertTriangle className="w-5 h-5 text-amber-600 shrink-0" />
            <div>
              <h2 className="text-base font-bold text-slate-900">
                Low-Stock &amp; Restock Watch List (&le;250g Remaining)
              </h2>
              <p className="text-xs text-slate-500">
                Cross-checks every low active roll against your shelf inventory to flag whether a backup spool (&gt;250g) is already in stock
              </p>
            </div>
          </div>

          <div className="flex items-center gap-3 text-xs font-mono tabular-nums">
            <span className="text-red-700 font-semibold">
              {usageMetrics.reorderNeededCount} Last Roll (No Backup)
            </span>
            <span className="text-slate-300" aria-hidden="true">·</span>
            <span className="text-emerald-700 font-semibold">
              {usageMetrics.lowStockWatchList.length - usageMetrics.reorderNeededCount} Covered by Shelf Backup
            </span>
          </div>
        </div>

        {usageMetrics.lowStockWatchList.length === 0 ? (
          <div className="p-10 text-center space-y-2">
            <CheckCircle2 className="w-6 h-6 text-emerald-600 mx-auto" />
            <p className="text-sm font-semibold text-slate-900">
              No active spools are at or below 250g for this filter.
            </p>
            <p className="text-xs text-slate-500">
              All active rolls have healthy remaining filament capacity (&gt;250g).
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50 text-[11px] font-semibold text-slate-600">
                  <th className="py-2.5 px-4">Spool #</th>
                  <th className="py-2.5 px-4">Colour &amp; Brand</th>
                  <th className="py-2.5 px-4">Material</th>
                  <th className="py-2.5 px-4">Location</th>
                  <th className="py-2.5 px-4 text-right">Remaining</th>
                  <th className="py-2.5 px-4">Shelf Backup Status</th>
                  <th className="py-2.5 px-4 text-right">Quick Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {usageMetrics.lowStockWatchList.map((item) => {
                  const { spool, status, backupCount, backupLocations, totalBackupGrams } = item;
                  const loadedSlot =
                    Object.entries(slotMapSlots).find(([, id]) => id === spool.id)?.[0] ?? null;
                  const consumedG = Math.max(0, (spool.initialWeightG || 1000) - spool.remainingWeightG);

                  return (
                    <tr key={spool.id} className="hover:bg-slate-50/80 transition-colors">
                      <td className="py-3 px-4 font-mono font-bold text-slate-900 tabular-nums whitespace-nowrap">
                        #{spool.spoolCode}
                      </td>
                      <td className="py-3 px-4">
                        <div className="flex items-center gap-2.5">
                          <span
                            className="w-4 h-4 rounded-full border border-slate-300 shrink-0"
                            style={{ backgroundColor: spool.colorHex }}
                          />
                          <div>
                            <div className="font-semibold text-slate-900">{spool.colorName}</div>
                            <div className="text-[11px] text-slate-500">{spool.brand}</div>
                          </div>
                        </div>
                      </td>
                      <td className="py-3 px-4 font-medium text-slate-800 whitespace-nowrap">
                        <button
                          type="button"
                          onClick={() => onJumpToCatalogMaterial(spool.material)}
                          className="hover:underline cursor-pointer"
                        >
                          {spool.material}
                        </button>
                      </td>
                      <td className="py-3 px-4 text-slate-700 whitespace-nowrap">
                        <span>{spool.location}</span>
                        {loadedSlot && (
                          <>
                            <span className="text-slate-400" aria-hidden="true"> · </span>
                            <span className="font-mono font-semibold text-emerald-700">
                              Loaded {loadedSlot}
                            </span>
                          </>
                        )}
                      </td>
                      <td className="py-3 px-4 text-right font-mono tabular-nums whitespace-nowrap">
                        <div
                          className={`font-bold ${
                            status === 'critical' ? 'text-red-600' : 'text-amber-700'
                          }`}
                        >
                          {spool.remainingWeightG}g left
                        </div>
                        <div className="text-[11px] text-slate-400">
                          {consumedG}g used
                        </div>
                      </td>
                      <td className="py-3 px-4">
                        {backupCount === 0 ? (
                          <div className="text-red-700 font-semibold flex items-center gap-1.5">
                            <AlertTriangle className="w-3.5 h-3.5 text-red-600 shrink-0" />
                            <span>Last Roll · No Shelf Backup (&gt;250g)</span>
                          </div>
                        ) : (
                          <div className="text-emerald-800 font-medium">
                            <span className="font-semibold">
                              {backupCount} Backup {backupCount === 1 ? 'Roll' : 'Rolls'}
                            </span>
                            <span className="text-slate-400" aria-hidden="true"> · </span>
                            <span className="font-mono tabular-nums">
                              {totalBackupGrams.toLocaleString()}g
                            </span>
                            <span className="text-slate-500">
                              {' '}on {backupLocations.slice(0, 2).join(', ')}
                            </span>
                          </div>
                        )}
                      </td>
                      <td className="py-3 px-4 text-right whitespace-nowrap">
                        <div className="inline-flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => onQuickAdjustWeight(spool, -25)}
                            className="px-2 py-1 text-[11px] font-mono font-semibold text-slate-700 bg-slate-100 hover:bg-slate-200 rounded transition-colors cursor-pointer"
                            title="Deduct 25g from this spool"
                          >
                            -25g
                          </button>
                          <button
                            type="button"
                            onClick={() => onOpenScaleModal(spool)}
                            className="px-2.5 py-1 text-[11px] font-semibold text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded inline-flex items-center gap-1 transition-colors cursor-pointer"
                            title="Open Digital Scale Tare calculator"
                          >
                            <Scale className="w-3 h-3" />
                            <span>Tare</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => onJumpToCatalogSearch(spool.colorName)}
                            className="px-2.5 py-1 text-[11px] font-semibold text-slate-700 hover:text-slate-900 inline-flex items-center gap-0.5 cursor-pointer"
                            title="View matching spools in Inventory"
                          >
                            <span>Inspect</span>
                            <ArrowUpRight className="w-3 h-3" />
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* Section 4: Recent Print & Weight-Deduction Activity Log */}
      <section
        aria-label="Recent Print and Weight-Deduction Activity Log"
        className="bg-white border border-slate-200 rounded-xl p-6 space-y-4"
      >
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-3 border-b border-slate-100">
          <div className="flex items-center gap-2">
            <History className="w-5 h-5 text-slate-800 shrink-0" />
            <div>
              <h2 className="text-base font-bold text-slate-900">
                Recent Weight-Change Activity Log
              </h2>
              <p className="text-xs text-slate-500">
                Automatically records filament deductions when you use -25g, -100g, Scale Tare, or Slot Unload
              </p>
            </div>
          </div>

          {usageLog.length > 0 && (
            <button
              type="button"
              onClick={onClearUsageLog}
              className="px-3 py-1.5 text-xs font-medium text-slate-600 hover:text-red-700 bg-slate-100 hover:bg-red-50 rounded-lg inline-flex items-center gap-1.5 transition-colors cursor-pointer self-start sm:self-auto"
            >
              <Trash2 className="w-3.5 h-3.5" />
              <span>Clear Activity Log</span>
            </button>
          )}
        </div>

        {usageLog.length === 0 ? (
          <div className="py-8 text-center text-xs text-slate-500 space-y-1">
            <p className="font-medium text-slate-700">
              No live weight deductions recorded in this session yet.
            </p>
            <p>
              Whenever you click <strong>-25g</strong>, <strong>-100g</strong>, apply a <strong>Scale Tare</strong> weight, or unload an AMS slot with a lower weight, each deduction will be logged here with a timestamp.
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-slate-200 text-slate-500">
                  <th className="py-2 px-3">Time</th>
                  <th className="py-2 px-3">Spool</th>
                  <th className="py-2 px-3">Brand &amp; Material</th>
                  <th className="py-2 px-3">Source</th>
                  <th className="py-2 px-3 text-right">Filament Used</th>
                  <th className="py-2 px-3 text-right">Remaining After</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {usageLog.slice(0, 30).map((entry) => {
                  const formattedDate = (() => {
                    try {
                      const d = new Date(entry.timestamp);
                      return d.toLocaleString([], {
                        month: 'short',
                        day: 'numeric',
                        hour: '2-digit',
                        minute: '2-digit',
                      });
                    } catch {
                      return entry.timestamp;
                    }
                  })();

                  return (
                    <tr key={entry.id} className="hover:bg-slate-50">
                      <td className="py-2 px-3 font-mono text-slate-500 tabular-nums whitespace-nowrap">
                        {formattedDate}
                      </td>
                      <td className="py-2 px-3">
                        <div className="flex items-center gap-2">
                          <span
                            className="w-3 h-3 rounded-full border border-slate-300 shrink-0"
                            style={{ backgroundColor: entry.colorHex }}
                          />
                          <span className="font-mono font-bold text-slate-900">
                            #{entry.spoolCode}
                          </span>
                          <span className="font-medium text-slate-800">{entry.colorName}</span>
                        </div>
                      </td>
                      <td className="py-2 px-3 text-slate-700">
                        {entry.brand} <span aria-hidden="true">·</span> {entry.material}
                      </td>
                      <td className="py-2 px-3 text-slate-600">{entry.source}{entry.device && <div className="text-xs text-slate-500">{entry.device}</div>}</td>
                      <td className="py-2 px-3 text-right font-mono font-bold text-slate-900 tabular-nums">
                        -{entry.gramsUsed}g
                      </td>
                      <td className="py-2 px-3 text-right font-mono text-emerald-700 tabular-nums">
                        {entry.remainingAfterG}g
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
};
