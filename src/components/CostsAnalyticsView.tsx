import React, { useMemo, useState } from 'react';
import {
  BrandMaterialCostRow,
  CostConfigState,
  SpoolRecord,
  SpoolValuationItem,
  UsageScopeFilter,
} from '../types';
import {
  MATERIAL_PRESETS,
  computeCostAnalytics,
  formatGbp,
  getBuiltInBrandMaterialDefaultGbp,
  roundGbp,
} from '../utils/filamentLogic';
import {
  PoundSterling,
  RotateCcw,
  Search,
  Check,
  Tag,
  SlidersHorizontal,
  Plus,
  Layers,
  TrendingDown,
} from 'lucide-react';

interface CostsAnalyticsViewProps {
  spools: SpoolRecord[];
  costConfig: CostConfigState;
  onUpdateBrandMaterialDefault: (brand: string, material: string, newPriceGbp: number) => void;
  onBulkUpdateBrandMaterialDefaults?: (
    rules: Array<{ brand: string; material: string; newPriceGbp: number }>,
    summaryLabel: string,
    onCompleted?: () => void
  ) => void;
  onUpdateSpoolPriceOverride: (
    spoolCode: string,
    customPriceGbp: number | null,
    brand?: string,
    material?: string
  ) => void;
  onResetAllCostOverrides: () => void;
  onEditSpool: (spool: SpoolRecord) => void;
}

export const CostsAnalyticsView: React.FC<CostsAnalyticsViewProps> = ({
  spools,
  costConfig,
  onUpdateBrandMaterialDefault,
  onBulkUpdateBrandMaterialDefaults,
  onUpdateSpoolPriceOverride,
  onResetAllCostOverrides,
  onEditSpool,
}) => {
  const [ 
    scope,
    setScope
  ] = useState<UsageScopeFilter>('ALL');
  const [materialFilter, setMaterialFilter] = useState<string>('ALL');
  const [ledgerSearch, setLedgerSearch] = useState<string>('');
  const [pricingFilter, setPricingFilter] = useState<'ALL' | 'CUSTOM' | 'DEFAULT'>('ALL');

  // Inline drafts for Brand + Material Default Price Table
  const [defaultDrafts, setDefaultDrafts] = useState<Record<string, string>>({});
  // Inline drafts for Individual Spool Ledger
  const [spoolDrafts, setSpoolDrafts] = useState<Record<string, string>>({});

  const materialOptions = useMemo(() => {
    const set = new Set<string>();
    spools.forEach((s) => {
      if (s.material) set.add(s.material.trim());
    });
    return Array.from(set).sort();
  }, [spools]);

  const allBrandChoices = useMemo(() => {
    const set = new Set<string>();
    spools.forEach((s) => {
      if (s.brand && s.brand.trim()) set.add(s.brand.trim());
    });
    ['Bambu Labs', 'Prusament', 'Polymaker', 'eSUN', 'SUNLU', 'Elegoo', 'Overture', 'Hatchbox'].forEach(
      (b) => set.add(b)
    );
    return Array.from(set).sort((a, b) => a.localeCompare(b));
  }, [spools]);

  const allMaterialChoices = useMemo(() => {
    const set = new Set<string>();
    spools.forEach((s) => {
      if (s.material && s.material.trim()) set.add(s.material.trim());
    });
    MATERIAL_PRESETS.forEach((m) => set.add(m));
    return Array.from(set);
  }, [spools]);

  const analytics = useMemo(
    () => computeCostAnalytics(spools, costConfig, scope, materialFilter),
    [spools, costConfig, scope, materialFilter]
  );

  // Quick pre-set form for adding/updating any Brand + Material default price
  const initialBrand = allBrandChoices[0] || 'Bambu Labs';
  const [quickBrandSelect, setQuickBrandSelect] = useState<string>(initialBrand);
  const [customBrandInput, setCustomBrandInput] = useState<string>('');
  const [quickMaterialSelect, setQuickMaterialSelect] = useState<string>('PLA');
  const [customMaterialInput, setCustomMaterialInput] = useState<string>('');
  const [quickPrice, setQuickPrice] = useState<string>(() => {
    const firstRow = analytics.brandMaterialTable[0];
    return firstRow ? firstRow.defaultPriceGbp.toFixed(2) : '16.99';
  });
  const [inlineRuleNotice, setInlineRuleNotice] = useState<string | null>(null);
  const [recentlyUpdatedKeys, setRecentlyUpdatedKeys] = useState<string[]>([]);

  const effectiveQuickBrand =
    quickBrandSelect === '__CUSTOM_BRAND__' ? customBrandInput.trim() : quickBrandSelect;
  const effectiveQuickMaterial =
    quickMaterialSelect === '__CUSTOM_MATERIAL__' ? customMaterialInput.trim() : quickMaterialSelect;

  // Materials that currently exist in inventory for the selected brand
  const brandSpecificMaterials = useMemo(() => {
    if (
      !effectiveQuickBrand ||
      effectiveQuickBrand === '__ALL_BRANDS__' ||
      quickBrandSelect === '__CUSTOM_BRAND__'
    ) {
      return [];
    }
    const lowerBrand = effectiveQuickBrand.toLowerCase();
    return analytics.brandMaterialTable.filter(
      (r) => r.brand.trim().toLowerCase() === lowerBrand
    );
  }, [analytics.brandMaterialTable, effectiveQuickBrand, quickBrandSelect]);

  const syncQuickPriceForSelection = (nextBrandSel: string, nextMatSel: string) => {
    const resolvedBrand =
      nextBrandSel === '__CUSTOM_BRAND__'
        ? customBrandInput.trim() || 'Bambu Labs'
        : nextBrandSel === '__ALL_BRANDS__'
        ? allBrandChoices[0] || 'Bambu Labs'
        : nextBrandSel;

    if (nextMatSel === '__ALL_MATERIALS__') {
      const matchForBrand = analytics.brandMaterialTable.find(
        (r) => r.brand.trim().toLowerCase() === resolvedBrand.toLowerCase()
      );
      if (matchForBrand) {
        setQuickPrice(matchForBrand.defaultPriceGbp.toFixed(2));
        return;
      }
      setQuickPrice(getBuiltInBrandMaterialDefaultGbp(resolvedBrand, 'PLA').toFixed(2));
      return;
    }

    const resolvedMat =
      nextMatSel === '__CUSTOM_MATERIAL__' ? customMaterialInput.trim() || 'PLA' : nextMatSel;

    const existingRow = analytics.brandMaterialTable.find(
      (r) =>
        r.brand.trim().toLowerCase() === resolvedBrand.toLowerCase() &&
        r.material.trim().toLowerCase() === resolvedMat.toLowerCase()
    );
    if (existingRow) {
      setQuickPrice(existingRow.defaultPriceGbp.toFixed(2));
    } else {
      setQuickPrice(getBuiltInBrandMaterialDefaultGbp(resolvedBrand, resolvedMat).toFixed(2));
    }
  };

  const filteredLedger = useMemo(() => {
    const q = ledgerSearch.trim().toLowerCase();
    return analytics.spoolValuations
      .filter((item) => {
        if (pricingFilter === 'CUSTOM' && !item.hasCustomOverride) return false;
        if (pricingFilter === 'DEFAULT' && item.hasCustomOverride) return false;
        if (!q) return true;
        return (
          item.spool.spoolCode.toLowerCase().includes(q) ||
          item.spool.brand.toLowerCase().includes(q) ||
          item.spool.material.toLowerCase().includes(q) ||
          item.spool.colorName.toLowerCase().includes(q) ||
          item.spool.location.toLowerCase().includes(q)
        );
      })
      .sort((a, b) =>
        String(a.spool.spoolCode).localeCompare(String(b.spool.spoolCode), undefined, {
          numeric: true,
        })
      );
  }, [analytics.spoolValuations, ledgerSearch, pricingFilter]);

  const showRuleFeedback = (message: string, keys: string[]) => {
    setInlineRuleNotice(message);
    setRecentlyUpdatedKeys(keys);
    setTimeout(() => {
      setInlineRuleNotice((prev) => (prev === message ? null : prev));
    }, 5000);
  };

  const handleCommitBrandDefault = (row: BrandMaterialCostRow) => {
    const raw = defaultDrafts[row.key];
    if (raw === undefined) return;
    const parsed = Number(raw);
    if (Number.isFinite(parsed) && parsed >= 0 && parsed <= 1000) {
      const rounded = roundGbp(parsed);
      onUpdateBrandMaterialDefault(row.brand, row.material, rounded);
      showRuleFeedback(
        `Updated ${row.brand} · ${row.material} default price to ${formatGbp(rounded)} (${row.totalRolls} spool${row.totalRolls === 1 ? '' : 's'})`,
        [row.key]
      );
    }
    setDefaultDrafts((prev) => {
      const next = { ...prev };
      delete next[row.key];
      return next;
    });
  };

  const handleCommitSpoolOverride = (item: SpoolValuationItem) => {
    const code = item.spool.spoolCode;
    const raw = spoolDrafts[code];
    if (raw === undefined) return;
    const parsed = Number(raw);
    if (Number.isFinite(parsed) && parsed >= 0 && parsed <= 1000) {
      onUpdateSpoolPriceOverride(code, roundGbp(parsed), item.spool.brand, item.spool.material);
    }
    setSpoolDrafts((prev) => {
      const next = { ...prev };
      delete next[code];
      return next;
    });
  };

  const handleQuickRuleSubmit = (e: React.FormEvent) => {
    e.preventDefault();

    // 1. Also commit any pending inline table edits in defaultDrafts first
    const dirtyRowKeys = Object.keys(defaultDrafts);
    const updatedFromDrafts: string[] = [];
    for (const key of dirtyRowKeys) {
      const matchingRow = analytics.brandMaterialTable.find((r) => r.key === key);
      const rawVal = defaultDrafts[key];
      const numVal = Number(rawVal);
      if (matchingRow && Number.isFinite(numVal) && numVal >= 0 && numVal <= 1000) {
        if (Math.abs(numVal - matchingRow.defaultPriceGbp) >= 0.005) {
          onUpdateBrandMaterialDefault(matchingRow.brand, matchingRow.material, roundGbp(numVal));
          updatedFromDrafts.push(key);
        }
      }
    }

    // 2. Apply the top-bar Brand + Material rule
    const parsed = Number(quickPrice);
    if (!Number.isFinite(parsed) || parsed < 0 || parsed > 1000) {
      if (updatedFromDrafts.length > 0) {
        setDefaultDrafts({});
        showRuleFeedback(
          `Applied ${updatedFromDrafts.length} edited table price${updatedFromDrafts.length === 1 ? '' : 's'}.`,
          updatedFromDrafts
        );
      }
      return;
    }

    const rounded = roundGbp(parsed);
    const affectedKeys: string[] = [...updatedFromDrafts];

    const applyBulkRules = (
      rules: Array<{ brand: string; material: string; newPriceGbp: number }>,
      feedbackText: string,
      summaryLabel: string
    ) => {
      const ruleKeys = rules.map(
        (r) => `${r.brand.trim().toLowerCase()}::${r.material.trim().toLowerCase()}`
      );
      if (rules.length > 1 && onBulkUpdateBrandMaterialDefaults) {
        onBulkUpdateBrandMaterialDefaults(rules, summaryLabel, () => {
          setDefaultDrafts((prev) => {
            const next = { ...prev };
            ruleKeys.forEach((k) => delete next[k]);
            return next;
          });
          showRuleFeedback(feedbackText, [...affectedKeys, ...ruleKeys]);
        });
        return;
      }
      rules.forEach((r) => onUpdateBrandMaterialDefault(r.brand, r.material, r.newPriceGbp));
      setDefaultDrafts((prev) => {
        const next = { ...prev };
        ruleKeys.forEach((k) => delete next[k]);
        return next;
      });
      showRuleFeedback(feedbackText, [...affectedKeys, ...ruleKeys]);
    };

    if (effectiveQuickBrand === '__ALL_BRANDS__' && effectiveQuickMaterial === '__ALL_MATERIALS__') {
      const rules = analytics.brandMaterialTable.map((row) => ({
        brand: row.brand,
        material: row.material,
        newPriceGbp: rounded,
      }));
      applyBulkRules(
        rules,
        `Set default price across all ${rules.length} Brand + Material combinations to ${formatGbp(rounded)}.`,
        `All ${rules.length} Brand + Material default prices → ${formatGbp(rounded)}`
      );
      return;
    }

    if (effectiveQuickBrand === '__ALL_BRANDS__') {
      const targetMat = effectiveQuickMaterial || 'PLA';
      const matchingRows = analytics.brandMaterialTable.filter(
        (r) => r.material.trim().toLowerCase() === targetMat.toLowerCase()
      );
      const brandsToUpdate =
        matchingRows.length > 0 ? matchingRows.map((r) => r.brand) : allBrandChoices;
      const rules = brandsToUpdate.map((b) => ({
        brand: b,
        material: targetMat,
        newPriceGbp: rounded,
      }));
      applyBulkRules(
        rules,
        `Set default price for all ${targetMat} brands (${rules.length} rules) to ${formatGbp(rounded)}.`,
        `All ${targetMat} brands (${rules.length} rules) → ${formatGbp(rounded)}`
      );
      return;
    }

    if (!effectiveQuickBrand) return;

    if (effectiveQuickMaterial === '__ALL_MATERIALS__') {
      const rowsForBrand = analytics.brandMaterialTable.filter(
        (r) => r.brand.trim().toLowerCase() === effectiveQuickBrand.toLowerCase()
      );
      const materialsToUpdate =
        rowsForBrand.length > 0 ? rowsForBrand.map((r) => r.material) : ['PLA'];
      let totalSpoolsAffected = 0;
      rowsForBrand.forEach((r) => {
        totalSpoolsAffected += r.totalRolls;
      });
      const rules = materialsToUpdate.map((m) => ({
        brand: effectiveQuickBrand,
        material: m,
        newPriceGbp: rounded,
      }));
      applyBulkRules(
        rules,
        `Set default price for all ${effectiveQuickBrand} materials (${materialsToUpdate.length} type${materialsToUpdate.length === 1 ? '' : 's'}, ${totalSpoolsAffected} spools) to ${formatGbp(rounded)}.`,
        `All ${effectiveQuickBrand} materials (${rules.length} rules) → ${formatGbp(rounded)}`
      );
      return;
    }

    if (!effectiveQuickMaterial) return;

    const targetKey = `${effectiveQuickBrand.trim().toLowerCase()}::${effectiveQuickMaterial.trim().toLowerCase()}`;
    onUpdateBrandMaterialDefault(effectiveQuickBrand, effectiveQuickMaterial, rounded);
    affectedKeys.push(targetKey);

    setDefaultDrafts((prev) => {
      const next = { ...prev };
      affectedKeys.forEach((k) => delete next[k]);
      return next;
    });

    const matchedRow = analytics.brandMaterialTable.find((r) => r.key === targetKey);
    const rollCount = matchedRow ? matchedRow.totalRolls : 0;
    showRuleFeedback(
      `Set default price for ${effectiveQuickBrand} · ${effectiveQuickMaterial} to ${formatGbp(rounded)}${
        rollCount > 0 ? ` (${rollCount} spool${rollCount === 1 ? '' : 's'} updated)` : ' (pre-set rule added to table)'
      }.`,
      affectedKeys
    );
  };

  // Sort brandMaterialTable so any recently updated pre-set rule with 0 rolls is immediately visible at the top
  const displayedBrandMaterialRows = useMemo(() => {
    const rows = [...analytics.brandMaterialTable];
    if (recentlyUpdatedKeys.length === 0) return rows;
    return rows.sort((a, b) => {
      const aRecent = recentlyUpdatedKeys.includes(a.key) && a.totalRolls === 0 ? 1 : 0;
      const bRecent = recentlyUpdatedKeys.includes(b.key) && b.totalRolls === 0 ? 1 : 0;
      if (aRecent !== bRecent) return bRecent - aRecent;
      return (
        b.totalInitialValueGbp - a.totalInitialValueGbp ||
        b.totalRolls - a.totalRolls ||
        a.brand.localeCompare(b.brand)
      );
    });
  }, [analytics.brandMaterialTable, recentlyUpdatedKeys]);

  const totalCountAll = spools.length;
  const activeCountAll = spools.filter(
    (s) => s.status !== 2 && s.remainingWeightG > 0 && s.location.trim().toLowerCase() !== 'finished'
  ).length;
  const finishedCountAll = totalCountAll - activeCountAll;

  return (
    <div className="space-y-6">
      {/* Top Control Header: Scope Toggle + Material Filter */}
      <section
        aria-label="Filament Costs Scope and Polymer Filter"
        className="bg-white border border-slate-200 rounded-xl p-4 sm:p-5 flex flex-col lg:flex-row lg:items-center justify-between gap-4"
      >
        <div>
          <div className="flex items-center gap-2">
            <PoundSterling className="w-5 h-5 text-slate-900" />
            <h1 className="text-base sm:text-lg font-bold text-slate-900">
              Filament Costs &amp; Stock Valuation (£ GBP)
            </h1>
          </div>
          <p className="text-xs text-slate-600 mt-1">
            Set standard default prices by <strong>Brand + Material</strong>, override individual spools for sale or bulk discounts, and track <strong>Initial Spend</strong> vs. <strong>Current Remaining Value</strong>.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          {/* Active + Finished Scope Filter Toggle */}
          <div
            role="group"
            aria-label="Filter cost metrics by spool status"
            className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg"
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
              All Spools ({totalCountAll})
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
              Active Only ({activeCountAll})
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
              Finished Only ({finishedCountAll})
            </button>
          </div>

          <select
            aria-label="Filter cost valuation by polymer"
            value={materialFilter}
            onChange={(e) => setMaterialFilter(e.target.value)}
            className="px-3 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-slate-900"
          >
            <option value="ALL">All Polymers ({materialOptions.length})</option>
            {materialOptions.map((m) => (
              <option key={m} value={m}>
                {m}
              </option>
            ))}
          </select>
        </div>
      </section>

      {/* Section A: 5-Column Financial KPI Strip (£ GBP) */}
      <section
        aria-label="Financial Valuation Summary KPIs"
        className="grid grid-cols-2 lg:grid-cols-5 bg-white border border-slate-200 rounded-xl divide-y lg:divide-y-0 lg:divide-x divide-slate-200"
      >
        <div className="p-4 sm:p-5">
          <div className="text-xs font-medium text-slate-500">Initial Purchase Value</div>
          <div className="mt-1 flex items-baseline justify-between gap-2">
            <span className="text-2xl font-bold font-mono tabular-nums text-slate-900">
              {formatGbp(analytics.totalInitialSpendGbp)}
            </span>
            <span className="text-xs font-mono tabular-nums text-slate-500">
              {analytics.totalSpoolsInScope} rolls
            </span>
          </div>
          <div className="mt-1 text-[11px] text-slate-500 font-mono tabular-nums">
            Avg {formatGbp(analytics.averageRollPriceGbp)} / roll
          </div>
        </div>

        <div className="p-4 sm:p-5">
          <div className="text-xs font-medium text-slate-500">Current Remaining Value</div>
          <div className="mt-1 flex items-baseline justify-between gap-2">
            <span className="text-2xl font-bold font-mono tabular-nums text-emerald-700">
              {formatGbp(analytics.totalCurrentValueGbp)}
            </span>
            <span className="text-xs font-mono tabular-nums text-emerald-700 font-semibold">
              {analytics.remainingValuePct}% left
            </span>
          </div>
          <div className="mt-1 text-[11px] text-slate-500">
            Original cost minus proportion used
          </div>
        </div>

        <div className="p-4 sm:p-5">
          <div className="text-xs font-medium text-slate-500">Consumed Filament Value</div>
          <div className="mt-1 flex items-baseline justify-between gap-2">
            <span className="text-2xl font-bold font-mono tabular-nums text-slate-900">
              {formatGbp(analytics.totalConsumedValueGbp)}
            </span>
            <span className="text-xs font-mono tabular-nums text-slate-500">
              {100 - analytics.remainingValuePct}% used
            </span>
          </div>
          <div className="mt-1 text-[11px] text-slate-500">
            Printed across {analytics.activeRollsInScope} active + {analytics.finishedRollsInScope} finished
          </div>
        </div>

        <div className="p-4 sm:p-5">
          <div className="text-xs font-medium text-slate-500">Average Material Rate</div>
          <div className="mt-1 flex items-baseline justify-between gap-2">
            <span className="text-2xl font-bold font-mono tabular-nums text-slate-900">
              {formatGbp(analytics.averageCostPerKgGbp)}
            </span>
            <span className="text-xs font-mono tabular-nums text-slate-500">per kg</span>
          </div>
          <div className="mt-1 text-[11px] text-slate-500 font-mono tabular-nums">
            {formatGbp(analytics.averageCostPer100gGbp)} per 100g printed
          </div>
        </div>

        <div className="p-4 sm:p-5 col-span-2 lg:col-span-1">
          <div className="text-xs font-medium text-slate-500">Sale / Bulk-Discount Rolls</div>
          <div className="mt-1 flex items-baseline justify-between gap-2">
            <span className="text-2xl font-bold font-mono tabular-nums text-slate-900">
              {analytics.customOverrideCount}
            </span>
            <span
              className={`text-xs font-mono tabular-nums font-semibold ${
                analytics.totalDiscountSavingsGbp > 0
                  ? 'text-emerald-700'
                  : analytics.totalDiscountSavingsGbp < 0
                  ? 'text-amber-700'
                  : 'text-slate-500'
              }`}
            >
              {analytics.totalDiscountSavingsGbp >= 0
                ? `Saved ${formatGbp(analytics.totalDiscountSavingsGbp)}`
                : `+${formatGbp(Math.abs(analytics.totalDiscountSavingsGbp))} vs default`}
            </span>
          </div>
          <div className="mt-1 text-[11px] text-slate-500">
            Individual spool overrides active
          </div>
        </div>
      </section>

      {/* Section B: Brand & Material Default Price Table + Location Valuation Sidebar */}
      <div className="grid grid-cols-1 xl:grid-cols-3 gap-6">
        {/* Brand & Material Default Price Table (2/3 width on desktop) */}
        <section
          aria-label="Brand and Material Default Price Table"
          className="xl:col-span-2 bg-white border border-slate-200 rounded-xl overflow-hidden flex flex-col"
        >
          <div className="p-4 sm:p-5 border-b border-slate-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <div className="flex items-center gap-2">
                <SlidersHorizontal className="w-4 h-4 text-slate-700" />
                <h2 className="text-sm font-bold text-slate-900">
                  Brand &amp; Material Default Price Table (£ GBP)
                </h2>
              </div>
              <p className="text-xs text-slate-500 mt-0.5">
                Select a <strong>Brand</strong> and <strong>Material</strong> below (or edit any row directly in the table) to update default roll prices across matching spools.
              </p>
            </div>
          </div>

          {/* Quick Add / Update Rule Bar */}
          <form
            onSubmit={handleQuickRuleSubmit}
            className="px-4 py-3 bg-slate-50 border-b border-slate-200 space-y-2.5"
          >
            <div className="flex flex-wrap items-end gap-2.5">
              <div className="flex-1 min-w-[160px]">
                <label htmlFor="quick-rule-brand" className="block text-[11px] font-semibold text-slate-600 mb-1">
                  Brand
                </label>
                <select
                  id="quick-rule-brand"
                  value={quickBrandSelect}
                  onChange={(e) => {
                    const nextBrandSel = e.target.value;
                    setQuickBrandSelect(nextBrandSel);
                    syncQuickPriceForSelection(nextBrandSel, quickMaterialSelect);
                  }}
                  className="w-full px-2.5 py-1.5 text-xs font-medium bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-slate-900"
                >
                  <optgroup label="Brands in Catalog & Presets">
                    {allBrandChoices.map((b) => (
                      <option key={b} value={b}>
                        {b}
                      </option>
                    ))}
                  </optgroup>
                  <optgroup label="Batch & Custom Options">
                    <option value="__ALL_BRANDS__">All Brands in Catalog</option>
                    <option value="__CUSTOM_BRAND__">+ Custom Brand Name...</option>
                  </optgroup>
                </select>
              </div>

              {quickBrandSelect === '__CUSTOM_BRAND__' && (
                <div className="flex-1 min-w-[140px]">
                  <label htmlFor="quick-rule-custom-brand" className="block text-[11px] font-semibold text-slate-600 mb-1">
                    Custom Brand Name
                  </label>
                  <input
                    id="quick-rule-custom-brand"
                    type="text"
                    value={customBrandInput}
                    onChange={(e) => setCustomBrandInput(e.target.value)}
                    placeholder="e.g. Eryone"
                    className="w-full px-2.5 py-1.5 text-xs bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-slate-900"
                  />
                </div>
              )}

              <div className="flex-1 min-w-[180px]">
                <label htmlFor="quick-rule-material" className="block text-[11px] font-semibold text-slate-600 mb-1">
                  Material / Type
                </label>
                <select
                  id="quick-rule-material"
                  value={quickMaterialSelect}
                  onChange={(e) => {
                    const nextMatSel = e.target.value;
                    setQuickMaterialSelect(nextMatSel);
                    syncQuickPriceForSelection(quickBrandSelect, nextMatSel);
                  }}
                  className="w-full px-2.5 py-1.5 text-xs font-medium bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-slate-900"
                >
                  <option value="__ALL_MATERIALS__">
                    All Materials for {effectiveQuickBrand === '__ALL_BRANDS__' ? 'All Brands' : effectiveQuickBrand || 'Brand'}
                  </option>
                  {brandSpecificMaterials.length > 0 && (
                    <optgroup label={`${effectiveQuickBrand} Materials in Catalog`}>
                      {brandSpecificMaterials.map((row) => (
                        <option key={row.key} value={row.material}>
                          {row.material} ({row.totalRolls} spool{row.totalRolls === 1 ? '' : 's'} · currently {formatGbp(row.defaultPriceGbp)})
                        </option>
                      ))}
                    </optgroup>
                  )}
                  <optgroup label="All Polymer Types">
                    {allMaterialChoices.map((m) => (
                      <option key={m} value={m}>
                        {m}
                      </option>
                    ))}
                  </optgroup>
                  <optgroup label="Custom">
                    <option value="__CUSTOM_MATERIAL__">+ Custom Material Type...</option>
                  </optgroup>
                </select>
              </div>

              {quickMaterialSelect === '__CUSTOM_MATERIAL__' && (
                <div className="flex-1 min-w-[140px]">
                  <label htmlFor="quick-rule-custom-material" className="block text-[11px] font-semibold text-slate-600 mb-1">
                    Custom Material
                  </label>
                  <input
                    id="quick-rule-custom-material"
                    type="text"
                    value={customMaterialInput}
                    onChange={(e) => setCustomMaterialInput(e.target.value)}
                    placeholder="e.g. PLA High Speed"
                    className="w-full px-2.5 py-1.5 text-xs bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-slate-900"
                  />
                </div>
              )}

              <div className="w-32">
                <label htmlFor="quick-rule-price" className="block text-[11px] font-semibold text-slate-600 mb-1">
                  Default Price (£)
                </label>
                <div className="relative">
                  <span className="absolute left-2.5 top-1/2 -translate-y-1/2 text-xs font-mono text-slate-500">
                    £
                  </span>
                  <input
                    id="quick-rule-price"
                    type="number"
                    step="0.01"
                    min="0"
                    max="1000"
                    value={quickPrice}
                    onChange={(e) => setQuickPrice(e.target.value)}
                    className="w-full pl-6 pr-2 py-1.5 text-xs font-mono font-semibold bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-slate-900 tabular-nums"
                  />
                </div>
              </div>

              <button
                type="submit"
                className="px-3.5 py-1.5 text-xs font-semibold text-white bg-slate-900 hover:bg-slate-800 rounded-lg flex items-center gap-1.5 cursor-pointer whitespace-nowrap shrink-0"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>Set Default Price</span>
              </button>
            </div>

            {inlineRuleNotice && (
              <div
                role="status"
                className="px-3 py-1.5 bg-emerald-50 border border-emerald-200 rounded-lg text-xs font-medium text-emerald-900 flex items-center justify-between gap-2"
              >
                <span className="flex items-center gap-1.5">
                  <Check className="w-3.5 h-3.5 text-emerald-700 shrink-0" />
                  <span>{inlineRuleNotice}</span>
                </span>
                <button
                  type="button"
                  onClick={() => setInlineRuleNotice(null)}
                  className="text-[11px] text-emerald-700 hover:underline cursor-pointer"
                >
                  Dismiss
                </button>
              </div>
            )}
          </form>

          {/* Table of Brand + Material Defaults */}
          <div className="overflow-x-auto max-h-[480px] overflow-y-auto">
            <table className="w-full text-left border-collapse">
              <thead className="sticky top-0 z-10 bg-slate-50 shadow-2xs">
                <tr className="border-b border-slate-200 text-[11px] font-semibold text-slate-600">
                  <th className="py-2.5 px-3 whitespace-nowrap">Brand &amp; Material</th>
                  <th className="py-2.5 px-3 whitespace-nowrap">Spools</th>
                  <th className="py-2.5 px-3 whitespace-nowrap">Default Roll Price (£)</th>
                  <th className="py-2.5 px-3 text-right whitespace-nowrap">Initial Spend</th>
                  <th className="py-2.5 px-3 text-right whitespace-nowrap">Consumed</th>
                  <th className="py-2.5 px-3 text-right whitespace-nowrap">Current Value</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 text-xs">
                {displayedBrandMaterialRows.map((row) => {
                  const draftVal =
                    defaultDrafts[row.key] !== undefined
                      ? defaultDrafts[row.key]
                      : row.defaultPriceGbp.toFixed(2);
                  const isDirty =
                    defaultDrafts[row.key] !== undefined &&
                    Math.abs((Number(defaultDrafts[row.key]) || 0) - row.defaultPriceGbp) >= 0.005;
                  const isRecentlyUpdated = recentlyUpdatedKeys.includes(row.key);
                  const pctRemaining =
                    row.totalInitialValueGbp > 0
                      ? Math.round((row.totalCurrentValueGbp / row.totalInitialValueGbp) * 100)
                      : 0;

                  return (
                    <tr
                      key={row.key}
                      className={`transition-colors ${
                        isRecentlyUpdated
                          ? 'bg-emerald-50/70 hover:bg-emerald-50'
                          : 'hover:bg-slate-50/80'
                      }`}
                    >
                      <td className="py-2.5 px-3">
                        <button
                          type="button"
                          onClick={() => {
                            if (allBrandChoices.includes(row.brand)) {
                              setQuickBrandSelect(row.brand);
                            } else {
                              setQuickBrandSelect('__CUSTOM_BRAND__');
                              setCustomBrandInput(row.brand);
                            }
                            if (allMaterialChoices.includes(row.material)) {
                              setQuickMaterialSelect(row.material);
                            } else {
                              setQuickMaterialSelect('__CUSTOM_MATERIAL__');
                              setCustomMaterialInput(row.material);
                            }
                            setQuickPrice(row.defaultPriceGbp.toFixed(2));
                          }}
                          className="text-left group cursor-pointer"
                          title="Click to load this Brand + Material into the top price bar"
                        >
                          <div className="font-semibold text-slate-900 group-hover:underline flex items-center gap-1.5">
                            <span>
                              {row.brand} <span className="text-slate-400">·</span>{' '}
                              <span className="font-mono text-slate-800">{row.material}</span>
                            </span>
                            {isRecentlyUpdated && (
                              <span className="px-1.5 py-0.5 text-[10px] font-semibold bg-emerald-100 text-emerald-800 rounded">
                                Updated
                              </span>
                            )}
                          </div>
                        </button>
                        <div className="text-[11px] text-slate-500 font-mono tabular-nums">
                          {formatGbp(row.costPerKgGbp)}/kg
                          {row.customOverrideRolls > 0 && (
                            <span className="ml-2 text-amber-700 font-sans">
                              · {row.customOverrideRolls} custom sale roll{row.customOverrideRolls > 1 ? 's' : ''}
                            </span>
                          )}
                        </div>
                      </td>

                      <td className="py-2.5 px-3 font-mono tabular-nums text-slate-700 whitespace-nowrap">
                        {row.totalRolls > 0 ? (
                          <>
                            <span className="font-semibold text-slate-900">{row.totalRolls}</span>{' '}
                            <span className="text-[11px] text-slate-500">
                              ({row.activeRolls} act / {row.finishedRolls} fin)
                            </span>
                          </>
                        ) : (
                          <span className="inline-flex items-center px-2 py-0.5 text-[10px] font-sans font-medium bg-slate-100 text-slate-600 rounded">
                            0 spools (Pre-set)
                          </span>
                        )}
                      </td>

                      <td className="py-2.5 px-3 whitespace-nowrap">
                        <div className="flex items-center gap-1.5">
                          <div className="relative w-24">
                            <span className="absolute left-2 top-1/2 -translate-y-1/2 text-xs font-mono text-slate-500">
                              £
                            </span>
                            <input
                              type="number"
                              step="0.01"
                              min="0"
                              max="1000"
                              aria-label={`Default GBP price for ${row.brand} ${row.material}`}
                              value={draftVal}
                              onChange={(e) =>
                                setDefaultDrafts((prev) => ({
                                  ...prev,
                                  [row.key]: e.target.value,
                                }))
                              }
                              onBlur={() => {
                                if (isDirty) {
                                  handleCommitBrandDefault(row);
                                }
                              }}
                              onKeyDown={(e) => {
                                if (e.key === 'Enter') {
                                  e.preventDefault();
                                  handleCommitBrandDefault(row);
                                }
                              }}
                              className="w-full pl-5 pr-2 py-1 text-xs font-mono font-semibold border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-slate-900 tabular-nums bg-white"
                            />
                          </div>
                          {isDirty && (
                            <button
                              type="button"
                              onMouseDown={(e) => e.preventDefault()}
                              onClick={() => handleCommitBrandDefault(row)}
                              className="px-2 py-1 text-[11px] font-semibold text-white bg-emerald-700 hover:bg-emerald-800 rounded-md flex items-center gap-1 cursor-pointer"
                              title="Apply default price to all non-overridden spools of this Brand + Material"
                            >
                              <Check className="w-3 h-3" />
                              <span>Apply</span>
                            </button>
                          )}
                          {row.isModifiedDefault && !isDirty && (
                            <button
                              type="button"
                              onClick={() => {
                                onUpdateBrandMaterialDefault(
                                  row.brand,
                                  row.material,
                                  row.builtInDefaultGbp
                                );
                                showRuleFeedback(
                                  `Reset ${row.brand} · ${row.material} to standard UK default (${formatGbp(row.builtInDefaultGbp)})`,
                                  [row.key]
                                );
                              }}
                              className="p-1 text-slate-400 hover:text-slate-700 rounded cursor-pointer"
                              title={`Reset to UK standard default (${formatGbp(row.builtInDefaultGbp)})`}
                            >
                              <RotateCcw className="w-3.5 h-3.5" />
                            </button>
                          )}
                        </div>
                      </td>

                      <td className="py-2.5 px-3 text-right font-mono tabular-nums text-slate-700 whitespace-nowrap">
                        {formatGbp(row.totalInitialValueGbp)}
                      </td>

                      <td className="py-2.5 px-3 text-right font-mono tabular-nums text-slate-500 whitespace-nowrap">
                        {formatGbp(row.totalConsumedValueGbp)}
                      </td>

                      <td className="py-2.5 px-3 text-right whitespace-nowrap">
                        <div className="font-mono font-bold tabular-nums text-emerald-700">
                          {formatGbp(row.totalCurrentValueGbp)}
                        </div>
                        <div className="w-24 ml-auto mt-1 h-1.5 bg-slate-200 rounded-full overflow-hidden flex">
                          <div
                            className="bg-emerald-600 h-full"
                            style={{ width: `${pctRemaining}%` }}
                          />
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </section>

        {/* Storage Location & Hardware Valuation Breakdown (1/3 width on desktop) */}
        <section
          aria-label="Stock Value by Storage Location"
          className="bg-white border border-slate-200 rounded-xl p-4 sm:p-5 flex flex-col space-y-4"
        >
          <div>
            <div className="flex items-center gap-2">
              <Layers className="w-4 h-4 text-slate-700" />
              <h2 className="text-sm font-bold text-slate-900">
                Valuation by Printer Room Location
              </h2>
            </div>
            <p className="text-xs text-slate-500 mt-0.5">
              Compares <strong>Current Remaining Value</strong> (emerald) vs. <strong>Consumed Value</strong> (slate) across hardware bays and shelves.
            </p>
          </div>

          <div className="space-y-2.5 max-h-[430px] overflow-y-auto pr-1">
            {analytics.locationValuations.map((loc) => {
              const remainPct =
                loc.initialValueGbp > 0
                  ? Math.round((loc.currentValueGbp / loc.initialValueGbp) * 100)
                  : 0;
              return (
                <div
                  key={loc.locationGroup}
                  className="p-3 bg-slate-50 border border-slate-200/80 rounded-lg space-y-1.5"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-slate-900 truncate">
                      {loc.locationGroup}
                    </span>
                    <span className="text-[11px] font-mono tabular-nums text-slate-500 shrink-0">
                      {loc.spoolCount} roll{loc.spoolCount === 1 ? '' : 's'}
                    </span>
                  </div>

                  <div className="flex items-baseline justify-between text-xs font-mono tabular-nums">
                    <div>
                      <span className="text-slate-500">Current: </span>
                      <strong className="text-emerald-700">
                        {formatGbp(loc.currentValueGbp)}
                      </strong>
                    </div>
                    <div className="text-[11px] text-slate-500">
                      Initial {formatGbp(loc.initialValueGbp)} · Used {formatGbp(loc.consumedValueGbp)}
                    </div>
                  </div>

                  <div className="w-full h-2 bg-slate-200 rounded-full overflow-hidden flex">
                    <div
                      className="bg-emerald-600 h-full transition-all"
                      style={{ width: `${remainPct}%` }}
                      title={`Current remaining value: ${formatGbp(loc.currentValueGbp)} (${remainPct}%)`}
                    />
                  </div>
                </div>
              );
            })}
          </div>

          <div className="pt-3 mt-auto border-t border-slate-200 flex items-center justify-between text-xs text-slate-600">
            <span className="flex items-center gap-1.5">
              <TrendingDown className="w-3.5 h-3.5 text-slate-500" />
              <span>Proportional weight valuation</span>
            </span>
            <span className="font-mono font-semibold text-slate-900 tabular-nums">
              {formatGbp(analytics.totalCurrentValueGbp)} / {formatGbp(analytics.totalInitialSpendGbp)}
            </span>
          </div>
        </section>
      </div>

      {/* Section C: Individual Spool Cost & Sale/Bulk-Discount Override Ledger */}
      <section
        aria-label="Individual Spool Cost and Sale Override Ledger"
        className="bg-white border border-slate-200 rounded-xl overflow-hidden"
      >
        <div className="p-4 sm:p-5 border-b border-slate-200 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div>
            <div className="flex items-center gap-2">
              <Tag className="w-4 h-4 text-slate-800" />
              <h2 className="text-sm font-bold text-slate-900">
                Individual Spool Cost &amp; Sale / Bulk-Discount Overrides
              </h2>
            </div>
            <p className="text-xs text-slate-500 mt-0.5">
              Every spool automatically inherits its <strong>Brand + Material</strong> default price unless you enter a custom sale or bulk-discount price below.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            <div className="relative w-64">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="search"
                aria-label="Search spool cost ledger"
                value={ledgerSearch}
                onChange={(e) => setLedgerSearch(e.target.value)}
                placeholder="Search #ID, colour, brand..."
                className="w-full pl-8 pr-3 py-1.5 text-xs border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-slate-900"
              />
            </div>

            <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg">
              <button
                type="button"
                onClick={() => setPricingFilter('ALL')}
                className={`px-2.5 py-1 text-xs font-medium rounded-md cursor-pointer whitespace-nowrap ${
                  pricingFilter === 'ALL'
                    ? 'bg-white text-slate-900 shadow-xs font-semibold'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                All ({analytics.spoolValuations.length})
              </button>
              <button
                type="button"
                onClick={() => setPricingFilter('CUSTOM')}
                className={`px-2.5 py-1 text-xs font-medium rounded-md cursor-pointer whitespace-nowrap ${
                  pricingFilter === 'CUSTOM'
                    ? 'bg-white text-amber-800 shadow-xs font-semibold'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                Sale / Custom ({analytics.customOverrideCount})
              </button>
              <button
                type="button"
                onClick={() => setPricingFilter('DEFAULT')}
                className={`px-2.5 py-1 text-xs font-medium rounded-md cursor-pointer whitespace-nowrap ${
                  pricingFilter === 'DEFAULT'
                    ? 'bg-white text-slate-900 shadow-xs font-semibold'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                Brand Default ({analytics.spoolValuations.length - analytics.customOverrideCount})
              </button>
            </div>

            {analytics.customOverrideCount > 0 && (
              <button
                type="button"
                onClick={onResetAllCostOverrides}
                className="px-3 py-1.5 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-lg flex items-center gap-1 cursor-pointer whitespace-nowrap"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                <span>Reset All Overrides</span>
              </button>
            )}
          </div>
        </div>

        <div className="overflow-x-auto max-h-[540px] overflow-y-auto">
          <table className="w-full text-left border-collapse">
            <thead className="sticky top-0 z-10 bg-slate-50 shadow-2xs">
              <tr className="border-b border-slate-200 text-[11px] font-semibold text-slate-600">
                <th className="py-2.5 px-3 whitespace-nowrap">Code</th>
                <th className="py-2.5 px-3 whitespace-nowrap">Colour &amp; Brand</th>
                <th className="py-2.5 px-3 whitespace-nowrap">Material &amp; Location</th>
                <th className="py-2.5 px-3 text-right whitespace-nowrap">Remaining %</th>
                <th className="py-2.5 px-3 whitespace-nowrap">Pricing Source</th>
                <th className="py-2.5 px-3 whitespace-nowrap">Purchase Price (£)</th>
                <th className="py-2.5 px-3 text-right whitespace-nowrap">Consumed Value</th>
                <th className="py-2.5 px-3 text-right whitespace-nowrap">Current Value</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 text-xs">
              {filteredLedger.length === 0 ? (
                <tr>
                  <td colSpan={8} className="py-8 text-center text-slate-500">
                    No spools match the active cost ledger filter.
                  </td>
                </tr>
              ) : (
                filteredLedger.map((item) => {
                  const { spool } = item;
                  const code = spool.spoolCode;
                  const draftPrice =
                    spoolDrafts[code] !== undefined
                      ? spoolDrafts[code]
                      : item.effectivePriceGbp.toFixed(2);
                  const isDirty =
                    spoolDrafts[code] !== undefined &&
                    Math.abs((Number(spoolDrafts[code]) || 0) - item.effectivePriceGbp) >= 0.005;
                  const pctLeft = Math.round(item.proportionRemaining * 100);

                  return (
                    <tr
                      key={spool.id}
                      className={`hover:bg-slate-50/80 transition-colors ${
                        item.hasCustomOverride ? 'bg-amber-50/20' : ''
                      }`}
                    >
                      <td className="py-2.5 px-3 font-mono font-bold text-slate-900 whitespace-nowrap">
                        <button
                          type="button"
                          onClick={() => onEditSpool(spool)}
                          className="hover:underline cursor-pointer"
                          title="Open spool details modal"
                        >
                          #{spool.spoolCode}
                        </button>
                      </td>

                      <td className="py-2.5 px-3">
                        <div className="flex items-center gap-2.5">
                          <span
                            className="w-4 h-4 rounded-full border border-slate-300 shrink-0"
                            style={{ backgroundColor: spool.colorHex || '#64748B' }}
                          />
                          <div>
                            <div className="font-semibold text-slate-900">{spool.colorName}</div>
                            <div className="text-[11px] text-slate-500">{spool.brand}</div>
                          </div>
                        </div>
                      </td>

                      <td className="py-2.5 px-3 whitespace-nowrap">
                        <div className="font-mono font-semibold text-slate-800">{spool.material}</div>
                        <div className="text-[11px] text-slate-500">{spool.location}</div>
                      </td>

                      <td className="py-2.5 px-3 text-right font-mono tabular-nums whitespace-nowrap">
                        {item.isActive ? (
                          <div>
                            <span className="font-semibold text-slate-900">
                              {spool.remainingWeightG}g
                            </span>{' '}
                            <span className="text-slate-500">({pctLeft}%)</span>
                          </div>
                        ) : (
                          <span className="text-slate-400">Finished (0g)</span>
                        )}
                      </td>

                      <td className="py-2.5 px-3 whitespace-nowrap">
                        {item.hasCustomOverride ? (
                          <div className="space-y-0.5">
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 text-[11px] font-semibold bg-amber-100 text-amber-900 rounded-md">
                              <Tag className="w-3 h-3" />
                              <span>
                                Custom Override{' '}
                                {item.discountDeltaGbp > 0
                                  ? `(-${formatGbp(item.discountDeltaGbp)})`
                                  : `(+${formatGbp(Math.abs(item.discountDeltaGbp))})`}
                              </span>
                            </span>
                            <div className="text-[10px] text-slate-500 font-mono">
                              Default: {formatGbp(item.defaultPriceGbp)}
                            </div>
                          </div>
                        ) : (
                          <span className="text-[11px] text-slate-600 font-mono">
                            Brand Default ({formatGbp(item.defaultPriceGbp)})
                          </span>
                        )}
                      </td>

                      <td className="py-2.5 px-3 whitespace-nowrap">
                        <div className="flex items-center gap-1.5">
                          <div className="relative w-24">
                            <span className="absolute left-2 top-1/2 -translate-y-1/2 text-xs font-mono text-slate-500">
                              £
                            </span>
                            <input
                              type="number"
                              step="0.01"
                              min="0"
                              max="1000"
                              aria-label={`Purchase price in GBP for Spool #${spool.spoolCode}`}
                              value={draftPrice}
                              onChange={(e) =>
                                setSpoolDrafts((prev) => ({
                                  ...prev,
                                  [code]: e.target.value,
                                }))
                              }
                              onKeyDown={(e) => {
                                if (e.key === 'Enter') {
                                  e.preventDefault();
                                  handleCommitSpoolOverride(item);
                                }
                              }}
                              className={`w-full pl-5 pr-2 py-1 text-xs font-mono font-semibold border rounded-md focus:outline-none focus:ring-2 focus:ring-slate-900 tabular-nums bg-white ${
                                item.hasCustomOverride
                                  ? 'border-amber-400 text-amber-950'
                                  : 'border-slate-300 text-slate-900'
                              }`}
                            />
                          </div>

                          {isDirty && (
                            <button
                              type="button"
                              onClick={() => handleCommitSpoolOverride(item)}
                              className="px-2 py-1 text-[11px] font-semibold text-white bg-slate-900 hover:bg-slate-800 rounded-md flex items-center gap-1 cursor-pointer"
                            >
                              <Check className="w-3 h-3" />
                              <span>Save</span>
                            </button>
                          )}

                          {item.hasCustomOverride && !isDirty && (
                            <button
                              type="button"
                              onClick={() =>
                                onUpdateSpoolPriceOverride(
                                  code,
                                  null,
                                  spool.brand,
                                  spool.material
                                )
                              }
                              className="px-2 py-1 text-[11px] font-medium text-slate-600 hover:text-slate-900 bg-slate-100 hover:bg-slate-200 rounded-md flex items-center gap-1 cursor-pointer"
                              title={`Reset Spool #${code} to Brand + Material default (${formatGbp(item.defaultPriceGbp)})`}
                            >
                              <RotateCcw className="w-3 h-3" />
                              <span>Reset</span>
                            </button>
                          )}
                        </div>
                      </td>

                      <td className="py-2.5 px-3 text-right font-mono tabular-nums text-slate-600 whitespace-nowrap">
                        {formatGbp(item.consumedValueGbp)}
                      </td>

                      <td className="py-2.5 px-3 text-right font-mono font-bold tabular-nums text-emerald-700 whitespace-nowrap">
                        {formatGbp(item.currentValueGbp)}
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
};
