import React, { useState, useMemo, useRef, useEffect } from 'react';
import {
  SpoolRecord,
  P3CToolId,
  P3CSlotMapState,
  P3CNozzleSize,
} from '../types';
import {
  P3C_TOOL_IDS,
  P3C_NOZZLE_SIZES,
  LOCATION_PRESETS,
  isActiveSpool,
  estimateRemainingLengthMeters,
  getStockStatus,
  getLoadedP3CToolForSpool,
} from '../utils/filamentLogic';
import {
  Flame,
  X,
  Search,
  RotateCcw,
  Cpu,
  PackageCheck,
  Scale,
  Inbox,
} from 'lucide-react';

interface BambuP3CSlotMapProps {
  spools: SpoolRecord[];
  slotMap: P3CSlotMapState;
  locationPresets?: string[];
  onAssignSlot: (toolId: P3CToolId, spoolId: string | null) => void;
  onUnloadSlotWithSpoolUpdate: (
    toolId: P3CToolId,
    spool: SpoolRecord,
    newLocation: string,
    newRemainingWeightG: number,
    replacementSpoolId?: string | null
  ) => Promise<void> | void;
  onUpdateNozzle: (toolId: P3CToolId, nozzle: P3CNozzleSize) => void;
  onToggleUnitStatus: () => void;
  onQuickAdjustWeight?: (spool: SpoolRecord, deltaGrams: number) => Promise<void> | void;
  onOpenScaleModal?: (spool: SpoolRecord) => void;
}

export const BambuP3CSlotMap: React.FC<BambuP3CSlotMapProps> = ({
  spools,
  slotMap,
  locationPresets = LOCATION_PRESETS,
  onAssignSlot,
  onUnloadSlotWithSpoolUpdate,
  onUpdateNozzle,
  onToggleUnitStatus,
  onQuickAdjustWeight,
  onOpenScaleModal,
}) => {
  const [openToolId, setOpenToolId] = useState<P3CToolId | null>(null);
  const [openToolSpoolSnapshot, setOpenToolSpoolSnapshot] = useState<SpoolRecord | null>(null);
  const [pickerSearch, setPickerSearch] = useState<string>('');
  const [unloadLocation, setUnloadLocation] = useState<string>('Long Shelf');
  const [unloadWeightG, setUnloadWeightG] = useState<string>('0');
  const [selectedSwapSpoolId, setSelectedSwapSpoolId] = useState<string | null>(null);
  const popoverRef = useRef<HTMLDivElement | null>(null);

  // Organize unload destination options (shelves, floor, etc. excluding AMS/tools)
  const unloadDestinationOptions = useMemo(() => {
    const preferredOrder = [
      'Long Shelf',
      'Printer Shelf',
      'Dresser',
      'Floor',
      'SUNLU S4 Drier - Slot 1',
      'SUNLU S4 Drier - Slot 2',
      'SUNLU S4 Drier - Slot 3',
      'SUNLU S4 Drier - Slot 4',
      'Finished',
    ];
    const seen = new Set<string>();
    const result: string[] = [];
    for (const loc of preferredOrder) {
      seen.add(loc);
      result.push(loc);
    }
    for (const loc of locationPresets) {
      if (!seen.has(loc) && !loc.startsWith('AMS ') && !loc.startsWith('Tool ')) {
        seen.add(loc);
        result.push(loc);
      }
    }
    return result;
  }, [locationPresets]);

  // Close popover on outside click or Escape key
  useEffect(() => {
    if (!openToolId) return;
    const handleClickOutside = (e: MouseEvent) => {
      const targetNode = e.target as Node | null;
      if (
        popoverRef.current &&
        targetNode &&
        document.contains(targetNode) &&
        !popoverRef.current.contains(targetNode)
      ) {
        setOpenToolId(null);
        setOpenToolSpoolSnapshot(null);
        setPickerSearch('');
        setSelectedSwapSpoolId(null);
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setOpenToolId(null);
        setOpenToolSpoolSnapshot(null);
        setPickerSearch('');
        setSelectedSwapSpoolId(null);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [openToolId]);

  const activeSpools = useMemo(
    () =>
      spools
        .filter(isActiveSpool)
        .sort((a, b) =>
          String(a.spoolCode).localeCompare(String(b.spoolCode), undefined, { numeric: true })
        ),
    [spools]
  );

  const spoolById = useMemo(() => {
    const map = new Map<string, SpoolRecord>();
    for (const s of activeSpools) {
      map.set(s.id, s);
    }
    return map;
  }, [activeSpools]);

  const filteredPickerSpools = useMemo(() => {
    const q = pickerSearch.trim().replace(/^#/, '').toLowerCase();
    if (!q) return activeSpools;
    return activeSpools.filter(
      (s) =>
        s.spoolCode.toLowerCase().includes(q) ||
        s.brand.toLowerCase().includes(q) ||
        s.material.toLowerCase().includes(q) ||
        s.colorName.toLowerCase().includes(q) ||
        s.location.toLowerCase().includes(q)
    );
  }, [activeSpools, pickerSearch]);

  const loadedCount = useMemo(() => {
    return Object.values(slotMap.slots).filter((id) => id && spoolById.has(id)).length;
  }, [slotMap.slots, spoolById]);

  const totalGramsOnTools = useMemo(() => {
    let sum = 0;
    for (const toolId of P3C_TOOL_IDS) {
      const id = slotMap.slots[toolId];
      if (id) {
        const sp = spoolById.get(id);
        if (sp) sum += sp.remainingWeightG;
      }
    }
    return sum;
  }, [slotMap.slots, spoolById]);

  const closePopover = () => {
    setOpenToolId(null);
    setOpenToolSpoolSnapshot(null);
    setPickerSearch('');
    setSelectedSwapSpoolId(null);
  };

  const commitUnload = (replacementId: string | null) => {
    if (!openToolId) return;
    const assignedId = slotMap.slots[openToolId];
    const liveSpool = assignedId ? spoolById.get(assignedId) ?? null : null;
    const spool = liveSpool ?? openToolSpoolSnapshot;
    if (!spool) return;

    const weightNum = parseFloat(unloadWeightG);
    const validWeight = Number.isFinite(weightNum)
      ? Math.max(0, Math.min(10000, Math.round(weightNum)))
      : spool.remainingWeightG;

    onUnloadSlotWithSpoolUpdate(
      openToolId,
      spool,
      unloadLocation,
      validWeight,
      replacementId
    );

    closePopover();
  };

  const commitUnloadOrSwap = () => {
    commitUnload(selectedSwapSpoolId);
  };

  const renderToolCard = (toolId: P3CToolId) => {
    const assignedId = slotMap.slots[toolId];
    const liveSpool = assignedId ? spoolById.get(assignedId) ?? null : null;
    const isOpen = openToolId === toolId;
    const spool = isOpen ? liveSpool ?? openToolSpoolSnapshot : liveSpool;
    const selectedSwapSpool = selectedSwapSpoolId ? spoolById.get(selectedSwapSpoolId) ?? null : null;
    const currentNozzle = slotMap.nozzles[toolId] || '0.4mm Hardened';

    const pctRemaining = spool
      ? Math.max(
          0,
          Math.min(100, Math.round((spool.remainingWeightG / Math.max(100, spool.initialWeightG)) * 100))
        )
      : 0;
    const estMeters = spool
      ? estimateRemainingLengthMeters(spool.remainingWeightG, spool.diameterMm, spool.material)
      : 0;
    const stockStatus = spool
      ? getStockStatus(spool.remainingWeightG, spool.initialWeightG, spool.location, spool.status)
      : 'empty';

    return (
      <div key={toolId} className="relative">
        <div
          onClick={() => {
            if (!isOpen) {
              setOpenToolId(toolId);
              setOpenToolSpoolSnapshot(liveSpool);
              setUnloadLocation('Long Shelf');
              setUnloadWeightG(liveSpool ? String(liveSpool.remainingWeightG) : '0');
              setPickerSearch('');
              setSelectedSwapSpoolId(null);
            }
          }}
          className={`bg-white rounded-xl border transition-all cursor-pointer flex flex-col justify-between overflow-hidden shadow-xs hover:shadow-md ${
            spool ? 'border-slate-300' : 'border-dashed border-slate-300 hover:border-slate-400'
          }`}
          style={{ minHeight: '190px' }}
        >
          {/* Header Bar */}
          <div className="bg-slate-900 text-white px-3 py-2 flex items-center justify-between">
            <div className="flex items-center gap-1.5 font-mono font-bold text-xs">
              <Cpu className="w-3.5 h-3.5 text-blue-400 shrink-0" />
              <span>{toolId}</span>
              {(toolId === 'T6' || toolId === 'T8') && slotMap.unitStatus === 'Drying' && (
                <span className="inline-flex items-center px-1.5 py-0.2 rounded text-[9px] font-mono font-bold bg-amber-500 text-amber-950 animate-pulse">
                  Drying
                </span>
              )}
            </div>
            {/* Nozzle selector dropdown */}
            <div
              onClick={(e) => e.stopPropagation()}
              onMouseDown={(e) => e.stopPropagation()}
              className="relative"
            >
              <select
                aria-label={`Nozzle size for tool ${toolId}`}
                value={currentNozzle}
                onChange={(e) => onUpdateNozzle(toolId, e.target.value as P3CNozzleSize)}
                className="bg-slate-800 text-slate-200 text-[10px] font-mono font-semibold px-2 py-0.5 rounded border border-slate-700 focus:outline-none focus:ring-1 focus:ring-blue-400 cursor-pointer"
              >
                {P3C_NOZZLE_SIZES.map((size) => (
                  <option key={size} value={size}>
                    {size}
                  </option>
                ))}
              </select>
            </div>
          </div>

          {/* Body Content */}
          {spool ? (
            <div className="p-3 flex-1 flex flex-col justify-between space-y-2">
              <div>
                <div className="flex items-center justify-between gap-1.5 mb-1.5">
                  <span className="font-mono text-xs font-bold text-slate-900">
                    #{spool.spoolCode}
                  </span>
                  <span
                    className="w-7 h-7 rounded-lg border-2 border-slate-300 shadow-xs shrink-0"
                    style={{ backgroundColor: spool.colorHex }}
                    title={`Color: ${spool.colorName} (${spool.colorHex})`}
                  />
                </div>
                <div className="text-xs font-bold text-slate-800 truncate">
                  {spool.brand}
                </div>
                <div className="text-[11px] font-medium text-slate-600 truncate">
                  {spool.material}
                </div>
                <div className="text-[10px] text-slate-400 truncate">
                  {spool.colorName}
                </div>
              </div>

              {/* Weight & Progress */}
              <div className="space-y-1">
                <div className="flex items-center justify-between text-[11px] font-mono">
                  <span className="font-bold text-slate-900 tabular-nums">
                    {spool.remainingWeightG}g
                  </span>
                  <span className="text-slate-500 tabular-nums">{pctRemaining}%</span>
                </div>
                <div className="w-full bg-slate-100 rounded-full h-1.5 overflow-hidden">
                  <div
                    className={`h-full rounded-full ${
                      stockStatus === 'critical' || stockStatus === 'empty'
                        ? 'bg-red-500'
                        : stockStatus === 'low'
                        ? 'bg-amber-500'
                        : 'bg-emerald-600'
                    }`}
                    style={{ width: `${pctRemaining}%` }}
                  />
                </div>
              </div>
            </div>
          ) : (
            <div className="p-4 flex-1 flex flex-col items-center justify-center text-center text-slate-400 space-y-1">
              <Inbox className="w-6 h-6 stroke-1 text-slate-300" />
              <div className="text-xs font-medium text-slate-600">Empty Tool</div>
              <div className="text-[10px] text-slate-400">Click to load spool</div>
            </div>
          )}

          {/* Footer bar */}
          <div className="bg-slate-50 px-3 py-1.5 border-t border-slate-100 flex items-center justify-between text-[10px] text-slate-500">
            <span>{spool ? `${estMeters}m est.` : 'Ready'}</span>
            <span className="font-medium text-blue-600 hover:underline">
              {spool ? 'Manage' : 'Assign'}
            </span>
          </div>
        </div>

        {/* Slot Assignment & Unload Popover */}
        {isOpen && (
          <div
            ref={popoverRef}
            onMouseDown={(e) => e.stopPropagation()}
            role="dialog"
            aria-label={`Assign or unload active spool for tool ${toolId}`}
            className={`absolute z-40 mt-1.5 w-80 sm:w-96 max-w-[calc(100vw-2rem)] bg-white border border-slate-200 rounded-xl shadow-xl p-3.5 space-y-3 ${
              ['T6', 'T7', 'T8', 'T9'].includes(toolId)
                ? 'left-0 lg:left-auto lg:right-0'
                : 'left-0'
            }`}
          >
            <div className="flex items-center justify-between pb-2 border-b border-slate-100">
              <div>
                <div className="text-xs font-bold text-slate-900">
                  Manage Tool <span className="font-mono">{toolId}</span>
                </div>
                <div className="text-[11px] text-slate-500">
                  {spool
                    ? `Loaded: #${spool.spoolCode} · ${spool.brand} ${spool.material} (${spool.colorName})`
                    : `Tool ${toolId} is currently empty`}
                </div>
              </div>
              <button
                type="button"
                onClick={closePopover}
                aria-label="Close tool selector"
                className="p-1 text-slate-400 hover:text-slate-700 rounded cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>

            {toolId === 'T8' && currentNozzle === '0.4mm (2.85mm)' && (
              <div className="px-2.5 py-1.5 rounded-lg bg-blue-50 border border-blue-200 text-[11px] text-blue-900">
                <strong>2.85mm TPU 75A nozzle active:</strong> T8 requires 2.85mm TPU 75A unless you switch T8&apos;s nozzle dropdown above to a 1.75mm nozzle.
              </div>
            )}

            {/* Quick Weight Controls for Loaded Spool */}
            {spool && (onQuickAdjustWeight || onOpenScaleModal) && (
              <div className="flex items-center justify-between gap-1.5 bg-slate-50/80 border border-slate-200/80 rounded-lg px-2.5 py-1.5">
                <span className="text-[10px] font-semibold text-slate-600">Quick Weight:</span>
                <div className="flex items-center gap-1">
                  {onQuickAdjustWeight && (
                    <>
                      <button
                        type="button"
                        onClick={() => {
                          const nextG = Math.max(0, Math.round(spool.remainingWeightG - 25));
                          onQuickAdjustWeight(spool, -25);
                          setUnloadWeightG(String(nextG));
                          if (nextG === 0) setUnloadLocation('Finished');
                        }}
                        className="px-2 py-0.5 text-[10px] font-mono font-semibold text-slate-700 bg-white hover:bg-slate-100 border border-slate-300 rounded cursor-pointer"
                      >
                        -25g
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          const nextG = Math.max(0, Math.round(spool.remainingWeightG - 100));
                          onQuickAdjustWeight(spool, -100);
                          setUnloadWeightG(String(nextG));
                          if (nextG === 0) setUnloadLocation('Finished');
                        }}
                        className="px-2 py-0.5 text-[10px] font-mono font-semibold text-slate-700 bg-white hover:bg-slate-100 border border-slate-300 rounded cursor-pointer"
                      >
                        -100g
                      </button>
                    </>
                  )}
                  {onOpenScaleModal && (
                    <button
                      type="button"
                      onClick={() => {
                        closePopover();
                        onOpenScaleModal(spool);
                      }}
                      className="px-2 py-0.5 text-[10px] font-semibold text-blue-700 bg-blue-50 hover:bg-blue-100 border border-blue-200 rounded inline-flex items-center gap-1 cursor-pointer"
                    >
                      <Scale className="w-3 h-3" />
                      <span>Weigh</span>
                    </button>
                  )}
                </div>
              </div>
            )}

            {/* Unload Section */}
            {spool && (
              <div className="bg-slate-50 border border-slate-200/90 rounded-lg p-2.5 space-y-2.5">
                <div className="text-[11px] font-bold text-slate-800 flex items-center justify-between">
                  <span>Unload Spool #{spool.spoolCode} from {toolId}</span>
                  <span className="font-mono font-normal text-slate-500">
                    Current: {spool.remainingWeightG}g
                  </span>
                </div>

                <div className="grid grid-cols-12 gap-2">
                  <div className="col-span-7">
                    <label
                      htmlFor={`unload-loc-${toolId}`}
                      className="block text-[10px] font-semibold text-slate-600 mb-1"
                    >
                      New Storage Location
                    </label>
                    <select
                      id={`unload-loc-${toolId}`}
                      aria-label={`New storage location for unloaded spool #${spool.spoolCode}`}
                      value={unloadLocation}
                      onChange={(e) => {
                        const nextLoc = e.target.value;
                        setUnloadLocation(nextLoc);
                        if (nextLoc.trim().toLowerCase() === 'finished') {
                          setUnloadWeightG('0');
                        } else if (unloadWeightG === '0' && spool.remainingWeightG > 0) {
                          setUnloadWeightG(String(spool.remainingWeightG));
                        }
                      }}
                      className="w-full px-2 py-1.5 text-xs bg-white border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-slate-900"
                    >
                      {unloadDestinationOptions.map((loc) => (
                        <option key={loc} value={loc}>
                          {loc}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div className="col-span-5">
                    <label
                      htmlFor={`unload-weight-${toolId}`}
                      className="block text-[10px] font-semibold text-slate-600 mb-1"
                    >
                      Remaining (g)
                    </label>
                    <input
                      id={`unload-weight-${toolId}`}
                      type="number"
                      min={0}
                      max={10000}
                      aria-label={`Remaining weight in grams for unloaded spool #${spool.spoolCode}`}
                      value={unloadWeightG}
                      onChange={(e) => {
                        const val = e.target.value;
                        setUnloadWeightG(val);
                        const num = parseFloat(val);
                        if (Number.isFinite(num) && num <= 0) {
                          setUnloadLocation('Finished');
                        } else if (
                          Number.isFinite(num) &&
                          num > 0 &&
                          unloadLocation.trim().toLowerCase() === 'finished'
                        ) {
                          setUnloadLocation('Long Shelf');
                        }
                      }}
                      className="w-full px-2 py-1.5 text-xs font-mono bg-white border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-slate-900"
                    />
                  </div>
                </div>

                {selectedSwapSpool && (
                  <div className="px-2 py-1.5 rounded bg-emerald-50 border border-emerald-200 flex items-center justify-between gap-2 text-[11px] text-emerald-950">
                    <div className="flex items-center gap-1.5 min-w-0">
                      <span
                        className="w-3 h-3 rounded-full border border-emerald-400 shrink-0"
                        style={{ backgroundColor: selectedSwapSpool.colorHex }}
                      />
                      <span className="truncate font-medium">
                        Swapping in: <strong>#{selectedSwapSpool.spoolCode}</strong> · {selectedSwapSpool.material} ({selectedSwapSpool.colorName})
                      </span>
                    </div>
                    <button
                      type="button"
                      onClick={() => setSelectedSwapSpoolId(null)}
                      className="text-[10px] font-semibold text-emerald-800 hover:text-emerald-950 underline shrink-0 cursor-pointer"
                    >
                      Clear
                    </button>
                  </div>
                )}

                <div className="flex flex-col sm:flex-row gap-1.5 pt-0.5">
                  <button
                    type="button"
                    onClick={commitUnloadOrSwap}
                    className="flex-1 px-2.5 py-1.5 text-xs font-semibold text-white bg-slate-900 hover:bg-slate-800 rounded-md flex items-center justify-center gap-1.5 transition-colors cursor-pointer"
                  >
                    <PackageCheck className="w-3.5 h-3.5 shrink-0" />
                    <span>{selectedSwapSpool ? 'Swap & Update Spool' : 'Update Spool & Unload'}</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => commitUnload(null)}
                    title={`Move Spool #${spool.spoolCode} to ${unloadLocation} (${unloadWeightG || 0}g) and leave ${toolId} empty`}
                    className="px-2.5 py-1.5 text-xs font-semibold text-red-700 bg-red-50 hover:bg-red-100 border border-red-200 rounded-md flex items-center justify-center gap-1 transition-colors cursor-pointer whitespace-nowrap"
                  >
                    <RotateCcw className="w-3.5 h-3.5 shrink-0" />
                    <span>Leave Tool Empty</span>
                  </button>
                </div>
              </div>
            )}

            {/* Search to Assign / Swap Active Spool */}
            <div className="space-y-1.5">
              <div className="text-[11px] font-semibold text-slate-600 flex items-center justify-between">
                <span>
                  {spool ? 'Or swap with another active spool:' : 'Select an active spool to load:'}
                </span>
                {spool && (
                  <span className="text-[10px] font-normal text-slate-400">
                    Select below, then click Update Spool &amp; Unload
                  </span>
                )}
              </div>
              <div className="relative">
                <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="search"
                  aria-label={`Search active spools for tool ${toolId}`}
                  value={pickerSearch}
                  onChange={(e) => setPickerSearch(e.target.value)}
                  placeholder="Filter by #, material, color, brand..."
                  className="w-full pl-8 pr-2.5 py-1.5 text-xs border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-slate-900"
                />
              </div>
            </div>

            {/* Active Spool List */}
            <div className="max-h-52 overflow-y-auto divide-y divide-slate-100 pr-0.5">
              {filteredPickerSpools.length === 0 ? (
                <div className="py-4 text-center text-xs text-slate-400">
                  No matching active spools found.
                </div>
              ) : (
                filteredPickerSpools.map((candidate) => {
                  const currentToolForCandidate = getLoadedP3CToolForSpool(slotMap.slots, candidate.id);
                  const isCurrentlyInThisTool =
                    currentToolForCandidate === toolId || (spool && candidate.id === spool.id);
                  const isSelectedForSwap = selectedSwapSpoolId === candidate.id;
                  const isInAnotherTool =
                    currentToolForCandidate !== null && currentToolForCandidate !== toolId;

                  return (
                    <button
                      key={candidate.id}
                      type="button"
                      onClick={() => {
                        if (spool) {
                          if (isCurrentlyInThisTool) {
                            setSelectedSwapSpoolId(null);
                          } else {
                            setSelectedSwapSpoolId((prev) =>
                              prev === candidate.id ? null : candidate.id
                            );
                          }
                        } else {
                          onAssignSlot(toolId, candidate.id);
                          setOpenToolId(null);
                          setOpenToolSpoolSnapshot(null);
                          setPickerSearch('');
                          setSelectedSwapSpoolId(null);
                        }
                      }}
                      className={`w-full py-2 px-2 text-left flex items-center justify-between gap-2 rounded-md transition-colors cursor-pointer ${
                        isSelectedForSwap
                          ? 'bg-emerald-900 text-white'
                          : isCurrentlyInThisTool
                          ? 'bg-slate-900 text-white'
                          : 'hover:bg-slate-100 text-slate-900'
                      }`}
                    >
                      <div className="flex items-center gap-2 min-w-0">
                        <span
                          className="w-4 h-4 rounded-full border border-slate-300 shrink-0"
                          style={{ backgroundColor: candidate.colorHex }}
                        />
                        <div className="min-w-0">
                          <div className="text-xs font-semibold truncate">
                            <span className="font-mono">#{candidate.spoolCode}</span> · {candidate.brand}{' '}
                            {candidate.material}
                          </div>
                          <div
                            className={`text-[11px] truncate ${
                              isSelectedForSwap || isCurrentlyInThisTool
                                ? 'text-slate-200'
                                : 'text-slate-500'
                            }`}
                          >
                            {candidate.colorName}
                            {isInAnotherTool
                              ? ` · Moves from ${currentToolForCandidate}`
                              : candidate.location
                              ? ` · Currently: ${candidate.location}`
                              : ''}
                          </div>
                        </div>
                      </div>
                      <div className="text-right shrink-0">
                        <div
                          className={`text-xs font-mono font-semibold tabular-nums ${
                            isSelectedForSwap || isCurrentlyInThisTool ? 'text-white' : 'text-slate-900'
                          }`}
                        >
                          {candidate.remainingWeightG}g
                        </div>
                        {isSelectedForSwap ? (
                          <div className="text-[10px] font-mono text-emerald-300">Selected to Swap</div>
                        ) : isCurrentlyInThisTool ? (
                          <div className="text-[10px] font-mono text-emerald-300">Loaded</div>
                        ) : null}
                      </div>
                    </button>
                  );
                })
              )}
            </div>

            {/* Bottom confirmation bar */}
            {spool && (
              <div className="pt-2.5 border-t border-slate-200 flex items-center justify-between gap-2">
                <div className="text-[11px] text-slate-600 truncate">
                  {selectedSwapSpool ? (
                    <>
                      Unload <strong>#{spool.spoolCode}</strong> → <strong>{unloadLocation}</strong> ({unloadWeightG || 0}g) &amp; load <strong>#{selectedSwapSpool.spoolCode}</strong>
                    </>
                  ) : (
                    <>
                      Unload <strong>#{spool.spoolCode}</strong> → <strong>{unloadLocation}</strong> ({unloadWeightG || 0}g)
                    </>
                  )}
                </div>
                <button
                  type="button"
                  onClick={commitUnloadOrSwap}
                  className="px-3 py-1.5 text-xs font-semibold text-white bg-emerald-700 hover:bg-emerald-800 rounded-md flex items-center gap-1 shrink-0 cursor-pointer"
                >
                  <PackageCheck className="w-3.5 h-3.5 shrink-0" />
                  <span>{selectedSwapSpool ? 'Swap & Update Spool' : 'Update Spool & Unload'}</span>
                </button>
              </div>
            )}
          </div>
        )}
      </div>
    );
  };

  return (
    <div
      role="region"
      aria-label="Bambu Labs H3C & AMS 3H Active Slot Map"
      className="bg-white border border-slate-200 rounded-xl p-4 shadow-xs space-y-4"
    >
      {/* Header Bar */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-3 border-b border-slate-100">
        <div className="flex items-center gap-2.5">
          <div className="w-8 h-8 rounded-lg bg-slate-900 text-white flex items-center justify-center font-bold text-xs">
            H3C
          </div>
          <div>
            <div className="flex items-center gap-2">
              <h2 className="text-base font-bold text-slate-900">
                Bambu Labs H3C &amp; AMS 3H
              </h2>
              <span className="text-xs font-mono font-semibold text-blue-700 bg-blue-50 px-2 py-0.5 rounded border border-blue-200">
                9 Tools (T1–T9) · SwapTek™
              </span>
            </div>
            <p className="text-xs text-slate-500">
              Next-generation 9-slot toolchanger with dedicated T8 2.85mm TPU 75A slot
            </p>
          </div>
        </div>

        <div className="flex items-center gap-3">
          <button
            type="button"
            onClick={onToggleUnitStatus}
            aria-label="Toggle H3C Active Drying Mode"
            className={`px-3 py-1.5 text-xs font-semibold rounded-lg flex items-center gap-1.5 transition-colors cursor-pointer ${
              slotMap.unitStatus === 'Drying'
                ? 'bg-amber-600 hover:bg-amber-700 text-white animate-pulse'
                : 'bg-slate-100 hover:bg-slate-200 text-slate-700'
            }`}
          >
            <Flame className={`w-3.5 h-3.5 ${slotMap.unitStatus === 'Drying' ? 'text-amber-200' : 'text-slate-500'}`} />
            <span>{slotMap.unitStatus === 'Drying' ? 'AMS 3H Drying Active (T6 & T8)' : 'Drying: Standby'}</span>
          </button>
          <div className="text-right hidden md:block">
            <div className="text-xs font-mono font-bold text-slate-900 tabular-nums">
              {loadedCount}/9 Tools Active ({totalGramsOnTools}g)
            </div>
            <div className="text-[11px] text-slate-400">
              Slots T6 &amp; T8 feature active dual-bay dehydrators
            </div>
          </div>
        </div>
      </div>

      {/* T6 & T8 Drying Notice Banner */}
      {slotMap.unitStatus === 'Drying' && (
        <div className="bg-amber-50 border border-amber-200 rounded-lg px-3 py-2 flex items-center gap-2 text-xs text-amber-900 font-medium">
          <Flame className="w-4 h-4 text-amber-600 shrink-0 animate-bounce" />
          <span>Active chamber and dedicated slot dehydrators running on <strong>Tool 6 (T6)</strong> and <strong>Tool 8 (T8)</strong>. Switching back to Standby or unloading spools from these bays will automatically stamp their Last Dried date.</span>
        </div>
      )}

      {/* 9-Tool Cards Grid */}
      <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-9 gap-2.5">
        {P3C_TOOL_IDS.map((toolId) => renderToolCard(toolId))}
      </div>
    </div>
  );
};
