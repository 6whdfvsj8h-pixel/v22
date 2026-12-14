import React, { useState, useMemo } from 'react';
import { SpoolRecord, StorageLocationConfig, P3CSlotMapState, P3CToolId } from '../types';
import {
  getStockStatus,
  P3C_TOOL_IDS,
  getToolLocationForP3CTool,
  isAms3PLocation,
  isLegacyH2SHardwareName,
  LOCATION_PRESETS,
} from '../utils/filamentLogic';
import {
  MapPin,
  Plus,
  Box,
  Archive,
  Flame,
  Cpu,
  Edit3,
  Trash2,
  X,
  Search,
  PackageCheck,
  ArrowLeftRight,
  Wrench,
} from 'lucide-react';

export interface HardwareSlotActionPayload {
  p3cToolId?: P3CToolId | null;
  slotTargetLocation: string;
  slotLabel: string;
  outgoingSpool: SpoolRecord | null;
  newLocation: string;
  newRemainingWeightG: number;
  replacementSpoolId?: string | null;
}

interface StorageLocationsViewProps {
  spools: SpoolRecord[];
  locations: StorageLocationConfig[];
  p3cSlotMap: P3CSlotMapState;
  locationPresets?: string[];
  onSelectLocationFilter: (location: string) => void;
  onEditSpool: (spool: SpoolRecord) => void;
  onDeleteSpool: (spool: SpoolRecord) => void;
  onOpenAddForLocation: (location: string) => void;
  onSwapOrUnloadHardwareSlot?: (payload: HardwareSlotActionPayload) => Promise<void> | void;
  onAddLocation: (input: Omit<StorageLocationConfig, 'id'>) => Promise<void>;
  onAmendLocation: (existing: StorageLocationConfig, updated: Omit<StorageLocationConfig, 'id'>) => Promise<void>;
  onRequestDeleteLocation: (locationToDelete: StorageLocationConfig) => void;
}

export const StorageLocationsView: React.FC<StorageLocationsViewProps> = ({
  spools,
  locations,
  p3cSlotMap,
  locationPresets = LOCATION_PRESETS,
  onSelectLocationFilter,
  onEditSpool,
  onDeleteSpool,
  onOpenAddForLocation,
  onSwapOrUnloadHardwareSlot,
  onAddLocation,
  onAmendLocation,
  onRequestDeleteLocation,
}) => {
  // Location management modal state (Add / Amend only; deletions use DestructiveConfirmDialog)
  const [modalMode, setModalMode] = useState<'add' | 'amend' | null>(null);
  const [targetLocation, setTargetLocation] = useState<StorageLocationConfig | null>(null);
  const [locName, setLocName] = useState('');
  const [locCategory, setLocCategory] = useState<'hardware' | 'shelf'>('shelf');
  const [locSlotCount, setLocSlotCount] = useState('1');
  const [locSubtitle, setLocSubtitle] = useState('');
  const [formError, setFormError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  // Hardware Slot Swap / Unload modal state (for H3C Tools T1–T9, SUNLU S4 Drier, etc.)
  const [activeHardwareSlotModal, setActiveHardwareSlotModal] = useState<{
    unitName: string;
    slotName: string;
    shortLabel: string;
    p3cToolId: P3CToolId | null;
    currentSpool: SpoolRecord | null;
  } | null>(null);
  const [slotUnloadLocation, setSlotUnloadLocation] = useState<string>('Long Shelf');
  const [slotUnloadWeightG, setSlotUnloadWeightG] = useState<string>('0');
  const [slotPickerSearch, setSlotPickerSearch] = useState<string>('');
  const [slotSelectedSwapSpoolId, setSlotSelectedSwapSpoolId] = useState<string | null>(null);
  const [slotModalError, setSlotModalError] = useState<string | null>(null);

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
      if (!seen.has(loc) && !isAms3PLocation(loc)) {
        seen.add(loc);
        result.push(loc);
      }
    }
    return result;
  }, [locationPresets]);

  const openHardwareSlotManager = (params: {
    unitName: string;
    slotName: string;
    shortLabel: string;
    p3cToolId: P3CToolId | null;
    currentSpool: SpoolRecord | null;
  }) => {
    setActiveHardwareSlotModal(params);
    setSlotPickerSearch('');
    setSlotSelectedSwapSpoolId(null);
    setSlotModalError(null);
    if (params.currentSpool) {
      setSlotUnloadLocation('Long Shelf');
      setSlotUnloadWeightG(String(params.currentSpool.remainingWeightG));
    }
  };

  const closeHardwareSlotManager = () => {
    setActiveHardwareSlotModal(null);
    setSlotPickerSearch('');
    setSlotSelectedSwapSpoolId(null);
    setSlotModalError(null);
  };

  const openAddModal = () => {
    setModalMode('add');
    setTargetLocation(null);
    setLocName('');
    setLocCategory('shelf');
    setLocSlotCount('1');
    setLocSubtitle('');
    setFormError(null);
  };

  const openAmendModal = (loc: StorageLocationConfig) => {
    setModalMode('amend');
    setTargetLocation(loc);
    setLocName(loc.name);
    setLocCategory(loc.category);
    setLocSlotCount(String(loc.slotCount || 1));
    setLocSubtitle(loc.subtitle || '');
    setFormError(null);
  };

  const closeModal = () => {
    setModalMode(null);
    setTargetLocation(null);
    setFormError(null);
  };

  // Separate active vs finished spools
  const activeOnlySpools = React.useMemo(
    () =>
      spools
        .filter(
          (s) =>
            s.status !== 2 &&
            s.remainingWeightG > 0 &&
            s.location.trim().toLowerCase() !== 'finished'
        )
        .sort((a, b) =>
          String(a.spoolCode).localeCompare(String(b.spoolCode), undefined, { numeric: true })
        ),
    [spools]
  );

  const finishedSpools = React.useMemo(
    () =>
      spools.filter(
        (s) =>
          s.status === 2 ||
          s.remainingWeightG <= 0 ||
          s.location.trim().toLowerCase() === 'finished'
      ),
    [spools]
  );

  const activeSpoolById = React.useMemo(() => {
    const map = new Map<string, SpoolRecord>();
    for (const s of activeOnlySpools) {
      map.set(s.id, s);
    }
    return map;
  }, [activeOnlySpools]);

  const filteredHardwarePickerSpools = useMemo(() => {
    const q = slotPickerSearch.trim().replace(/^#/, '').toLowerCase();
    if (!q) return activeOnlySpools;
    return activeOnlySpools.filter(
      (s) =>
        s.spoolCode.toLowerCase().includes(q) ||
        s.brand.toLowerCase().includes(q) ||
        s.material.toLowerCase().includes(q) ||
        s.colorName.toLowerCase().includes(q) ||
        s.location.toLowerCase().includes(q)
    );
  }, [activeOnlySpools, slotPickerSearch]);

  const byActiveLocation = React.useMemo(() => {
    const map = new Map<string, SpoolRecord[]>();
    for (const s of activeOnlySpools) {
      const list = map.get(s.location) || [];
      list.push(s);
      map.set(s.location, list);
    }
    return map;
  }, [activeOnlySpools]);

  const countSpoolsForLocationConfig = React.useCallback(
    (loc: StorageLocationConfig): number => {
      let count = (byActiveLocation.get(loc.name) || []).length;
      if (loc.category === 'hardware' && loc.slotCount > 1) {
        for (let i = 1; i <= loc.slotCount; i++) {
          count += (byActiveLocation.get(`${loc.name} - Slot ${i}`) || []).length;
        }
      }
      return count;
    },
    [byActiveLocation]
  );

  // Hide empty legacy H2S / AMS 3P hardware cards if still present in an older Firestore locations collection,
  // while keeping any legacy unit visible if spools are still assigned to it so nothing is ever hidden.
  const hardwareUnits = React.useMemo(
    () =>
      locations.filter(
        (l) =>
          l.category === 'hardware' &&
          (!isLegacyH2SHardwareName(l.name) || countSpoolsForLocationConfig(l) > 0)
      ),
    [locations, countSpoolsForLocationConfig]
  );

  const shelfLocations = React.useMemo(
    () => locations.filter((l) => l.category === 'shelf'),
    [locations]
  );

  const h3cToolSlots = React.useMemo(() => {
    return P3C_TOOL_IDS.map((toolId) => {
      const assignedId = p3cSlotMap.slots[toolId];
      const spool = assignedId ? activeSpoolById.get(assignedId) ?? null : null;
      return {
        toolId,
        slotName: getToolLocationForP3CTool(toolId),
        shortLabel: `${toolId} · ${getToolLocationForP3CTool(toolId)}`,
        nozzle: p3cSlotMap.nozzles[toolId] || '0.4mm Hardened',
        isDryingBay: toolId === 'T6' || toolId === 'T8',
        spool,
      };
    });
  }, [p3cSlotMap, activeSpoolById]);

  const h3cLoadedSpools = React.useMemo(
    () => h3cToolSlots.map((t) => t.spool).filter((s): s is SpoolRecord => s !== null),
    [h3cToolSlots]
  );
  const h3cTotalGrams = React.useMemo(
    () => h3cLoadedSpools.reduce((sum, s) => sum + s.remainingWeightG, 0),
    [h3cLoadedSpools]
  );

  // Build set of all known location names (and slots) to detect any unconfigured CSV locations
  const configuredLocationNames = React.useMemo(() => {
    const set = new Set<string>(['Finished', 'AMS 3H', 'AMS 3P']);
    locations.forEach((l) => {
      set.add(l.name);
      if (l.category === 'hardware' && l.slotCount > 1) {
        for (let i = 1; i <= l.slotCount; i++) {
          set.add(`${l.name} - Slot ${i}`);
        }
      }
    });
    for (let i = 1; i <= 9; i++) {
      set.add(`Tool ${i}`);
      set.add(`T${i}`);
      set.add(`AMS 3H - Slot ${i}`);
      set.add(`AMS 3P - Slot ${i}`);
    }
    return set;
  }, [locations]);

  const unconfiguredLocations = React.useMemo(() => {
    return Array.from(byActiveLocation.entries()).filter(
      ([loc]) => !configuredLocationNames.has(loc) && !isAms3PLocation(loc)
    );
  }, [byActiveLocation, configuredLocationNames]);

  const totalHardwareSlots = React.useMemo(
    () => P3C_TOOL_IDS.length + hardwareUnits.reduce((sum, u) => sum + Math.max(1, u.slotCount), 0),
    [hardwareUnits]
  );

  const handleFormSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);

    const trimmedName = locName.trim();
    if (!trimmedName) {
      setFormError('Please enter a location name.');
      return;
    }
    if (trimmedName.toLowerCase() === 'finished') {
      setFormError('"Finished" is a reserved archive section.');
      return;
    }

    const duplicate = locations.find(
      (l) =>
        l.name.toLowerCase() === trimmedName.toLowerCase() &&
        (modalMode === 'add' || l.id !== targetLocation?.id)
    );
    if (duplicate) {
      setFormError(`A location named "${trimmedName}" already exists.`);
      return;
    }

    const parsedSlots = locCategory === 'hardware' ? Math.max(1, Math.min(16, Number(locSlotCount) || 1)) : 1;
    const defaultSub =
      locCategory === 'hardware'
        ? `${parsedSlots}-Slot Filament Unit`
        : 'Printer room storage location';

    setSubmitting(true);
    try {
      if (modalMode === 'add') {
        await onAddLocation({
          name: trimmedName,
          category: locCategory,
          slotCount: parsedSlots,
          subtitle: locSubtitle.trim() || defaultSub,
        });
      } else if (modalMode === 'amend' && targetLocation) {
        await onAmendLocation(targetLocation, {
          name: trimmedName,
          category: locCategory,
          slotCount: parsedSlots,
          subtitle: locSubtitle.trim() || defaultSub,
        });
      }
      closeModal();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Failed to save location.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="space-y-8">
      {/* Header with Add Location action */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-4 border-b border-slate-200">
        <div>
          <h1 className="text-2xl font-bold text-slate-900 tracking-tight">
            Printer Room Locations: H3C Tools (T1–T9), Driers, Shelves &amp; Finished Archive
          </h1>
          <p className="text-sm text-slate-600 mt-1">
            Manage your Bambu Labs H3C &amp; AMS 3H tool bays, dehydrators, and storage shelves — swap spools, add new units, or clear finished rolls.
          </p>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={openAddModal}
            className="px-3.5 py-2 text-xs font-semibold text-white bg-slate-900 hover:bg-slate-800 rounded-lg flex items-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap shrink-0"
          >
            <Plus className="w-4 h-4" />
            <span>Add Location</span>
          </button>
        </div>
      </div>

      {/* Section 1: Active Multi-Slot Hardware (Bambu Labs H3C & AMS 3H T1–T9, SUNLU S4 Drier, etc.) */}
      <section aria-label="Active Printer Feeders and Driers" className="space-y-4">
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <h2 className="text-base font-bold text-slate-900 flex items-center gap-2">
            <Cpu className="w-4 h-4 text-slate-700" />
            <span>
              Active Feeder &amp; Drier Units (H3C Tools T1–T9
              {hardwareUnits.length > 0 ? ` · ${hardwareUnits.map((u) => u.name).join(' · ')}` : ''})
            </span>
          </h2>
          <span className="text-xs text-slate-500 font-mono">{totalHardwareSlots} dedicated hardware slots</span>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          {/* Dedicated Bambu Labs H3C & AMS 3H (9 Tools: T1–T9) Card */}
          <div className="lg:col-span-2 bg-white border border-slate-200 rounded-xl p-5 flex flex-col justify-between">
            <div>
              <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-2 pb-3 border-b border-slate-100">
                <div className="flex items-center gap-2">
                  <Cpu className="w-4 h-4 text-slate-800 shrink-0" />
                  <div>
                    <div className="flex items-center gap-2 flex-wrap">
                      <h3 className="text-base font-bold text-slate-900">
                        Bambu Labs H3C &amp; AMS 3H (Tools T1–T9)
                      </h3>
                      {p3cSlotMap.unitStatus === 'Drying' && (
                        <span className="px-2 py-0.5 text-[11px] font-semibold bg-amber-100 text-amber-800 border border-amber-300 rounded flex items-center gap-1">
                          <Flame className="w-3 h-3" />
                          <span>Drying Active (T6 &amp; T8)</span>
                        </span>
                      )}
                    </div>
                    <p className="text-xs text-slate-500">
                      9-Tool Multi-Head Feeder synced directly with the H3C active tool bar (T6 &amp; T8 integrated drying bays)
                    </p>
                  </div>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <span className="text-xs font-mono text-slate-600 tabular-nums">
                    {h3cLoadedSpools.length} / 9 loaded <span aria-hidden="true">·</span>{' '}
                    {(h3cTotalGrams / 1000).toFixed(2)} kg
                  </span>
                </div>
              </div>

              <div className="mt-4 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
                {h3cToolSlots.map(({ toolId, slotName, shortLabel, nozzle, isDryingBay, spool: primarySpool }) => {
                  const isActivelyDrying = isDryingBay && p3cSlotMap.unitStatus === 'Drying';
                  return (
                    <div
                      key={toolId}
                      className={`p-3 rounded-lg border transition-colors ${
                        isActivelyDrying
                          ? 'bg-amber-50/60 border-amber-300'
                          : primarySpool
                          ? 'bg-slate-50/70 border-slate-200'
                          : 'bg-slate-50/30 border-dashed border-slate-200'
                      }`}
                    >
                      <div className="flex items-center justify-between text-[11px] font-mono text-slate-500 mb-1.5 gap-2">
                        <div className="flex items-center gap-1.5 min-w-0">
                          <span className="font-bold text-slate-800">{shortLabel}</span>
                          {isActivelyDrying && (
                            <span
                              title="AMS 3H Drying active on this bay"
                              className="inline-flex items-center gap-0.5 px-1.5 py-0.5 text-[10px] font-semibold bg-amber-100 text-amber-800 border border-amber-300 rounded"
                            >
                              <Flame className="w-2.5 h-2.5" />
                              <span>Dry</span>
                            </span>
                          )}
                        </div>
                        <span className="text-[10px] text-slate-500 flex items-center gap-1 shrink-0">
                          <Wrench className="w-2.5 h-2.5" />
                          <span>{nozzle}</span>
                        </span>
                      </div>

                      {primarySpool ? (
                        <div className="space-y-1.5">
                          <div className="flex items-center gap-2">
                            <span
                              className="w-4 h-4 rounded-full border border-slate-300 shrink-0 shadow-2xs"
                              style={{ backgroundColor: primarySpool.colorHex }}
                            />
                            <div className="min-w-0 flex-1">
                              <div className="text-xs font-bold text-slate-900 truncate">
                                #{primarySpool.spoolCode} · {primarySpool.material} — {primarySpool.colorName}
                              </div>
                              <div className="text-[11px] text-slate-500 truncate">
                                {primarySpool.brand}
                              </div>
                            </div>
                          </div>
                          <div className="flex items-center justify-between pt-1.5 border-t border-slate-200/70 text-xs gap-2">
                            <span className="font-mono font-semibold text-slate-900 tabular-nums">
                              {primarySpool.remainingWeightG}g left
                            </span>
                            <div className="flex items-center gap-2">
                              {onSwapOrUnloadHardwareSlot && (
                                <button
                                  type="button"
                                  onClick={() =>
                                    openHardwareSlotManager({
                                      unitName: 'H3C & AMS 3H',
                                      slotName,
                                      shortLabel: `H3C · ${shortLabel}`,
                                      p3cToolId: toolId,
                                      currentSpool: primarySpool,
                                    })
                                  }
                                  aria-label={`Swap or unload spool #${primarySpool.spoolCode} in H3C ${shortLabel}`}
                                  className="px-2 py-0.5 text-[11px] font-semibold text-slate-800 bg-white hover:bg-slate-100 border border-slate-300 rounded flex items-center gap-1 cursor-pointer"
                                >
                                  <ArrowLeftRight className="w-3 h-3" />
                                  <span>Swap / Unload</span>
                                </button>
                              )}
                              <button
                                type="button"
                                onClick={() => onEditSpool(primarySpool)}
                                className="text-[11px] text-slate-600 hover:text-slate-900 underline cursor-pointer"
                              >
                                Edit
                              </button>
                              <button
                                type="button"
                                onClick={() => onSelectLocationFilter(primarySpool.location)}
                                className="text-[11px] text-slate-500 hover:text-slate-900 underline cursor-pointer"
                              >
                                Filter
                              </button>
                            </div>
                          </div>
                        </div>
                      ) : (
                        <div className="py-2 flex items-center justify-between gap-2">
                          <span className="text-xs text-slate-400">Empty Tool</span>
                          <div className="flex items-center gap-1.5">
                            {onSwapOrUnloadHardwareSlot ? (
                              <button
                                type="button"
                                onClick={() =>
                                  openHardwareSlotManager({
                                    unitName: 'H3C & AMS 3H',
                                    slotName,
                                    shortLabel: `H3C · ${shortLabel}`,
                                    p3cToolId: toolId,
                                    currentSpool: null,
                                  })
                                }
                                className="px-2 py-1 text-[11px] font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-100 rounded flex items-center gap-1 cursor-pointer"
                              >
                                <Plus className="w-3 h-3" />
                                <span>Load Spool</span>
                              </button>
                            ) : (
                              <button
                                type="button"
                                onClick={() => onOpenAddForLocation(slotName)}
                                className="px-2 py-1 text-[11px] font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-100 rounded flex items-center gap-1 cursor-pointer"
                              >
                                <Plus className="w-3 h-3" />
                                <span>Load Spool</span>
                              </button>
                            )}
                          </div>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          </div>

          {/* Dehydrators, Staging & Custom Multi-Slot Hardware Units */}
          {hardwareUnits.map((unit) => {
            const isLegacyUnit = isLegacyH2SHardwareName(unit.name);
            const slotNames =
              unit.slotCount <= 1
                ? [unit.name]
                : Array.from({ length: unit.slotCount }, (_, i) => `${unit.name} - Slot ${i + 1}`);

            const generalUnitSpools = unit.slotCount > 1 ? byActiveLocation.get(unit.name) || [] : [];
            const generalQueue = [...generalUnitSpools];

            const resolvedSlots = slotNames.map((slotName, idx) => {
              const explicitSlotSpools = byActiveLocation.get(slotName) || [];
              if (explicitSlotSpools.length > 0) {
                return {
                  slotName,
                  shortLabel: `Slot ${idx + 1}`,
                  spools: explicitSlotSpools,
                };
              }
              const fallbackSpool = generalQueue.shift();
              return {
                slotName,
                shortLabel: `Slot ${idx + 1}`,
                spools: fallbackSpool ? [fallbackSpool] : [],
              };
            });

            const allUnitSpools = [
              ...slotNames.flatMap((s) => byActiveLocation.get(s) || []),
              ...generalUnitSpools,
            ];

            const unitGrams = allUnitSpools.reduce((sum, s) => sum + s.remainingWeightG, 0);
            const isDrier = /drier|dryer|sunlu/i.test(unit.name);

            return (
              <div
                key={unit.id}
                className="bg-white border border-slate-200 rounded-xl p-5 flex flex-col justify-between"
              >
                <div>
                  <div className="flex items-start justify-between gap-2 pb-3 border-b border-slate-100">
                    <div className="flex items-center gap-2">
                      {isDrier ? (
                        <Flame className="w-4 h-4 text-amber-600 shrink-0" />
                      ) : (
                        <Cpu className="w-4 h-4 text-slate-700 shrink-0" />
                      )}
                      <div>
                        <div className="flex items-center gap-2 flex-wrap">
                          <h3 className="text-base font-bold text-slate-900">{unit.name}</h3>
                          {isLegacyUnit && (
                            <span className="px-1.5 py-0.5 text-[10px] font-semibold bg-amber-50 text-amber-800 border border-amber-200 rounded">
                              Legacy Unit
                            </span>
                          )}
                        </div>
                        <p className="text-xs text-slate-500">{unit.subtitle}</p>
                      </div>
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      <span className="text-xs font-mono text-slate-600 tabular-nums">
                        {allUnitSpools.length} / {unit.slotCount} loaded <span aria-hidden="true">·</span>{' '}
                        {(unitGrams / 1000).toFixed(2)} kg
                      </span>
                      <button
                        type="button"
                        onClick={() => openAmendModal(unit)}
                        aria-label={`Amend location ${unit.name}`}
                        title={`Amend ${unit.name}`}
                        className="px-2 py-1 text-[11px] font-medium text-slate-600 hover:text-slate-900 bg-slate-50 hover:bg-slate-100 border border-slate-200 rounded flex items-center gap-1 cursor-pointer"
                      >
                        <Edit3 className="w-3 h-3" />
                        <span>Amend</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => onRequestDeleteLocation(unit)}
                        aria-label={`Remove location ${unit.name}`}
                        title={
                          allUnitSpools.length === 0
                            ? `Remove location ${unit.name} (confirmation required)`
                            : `Remove location ${unit.name} and relocate ${allUnitSpools.length} spool(s) (confirmation required)`
                        }
                        className="px-2 py-1 text-[11px] font-medium text-slate-600 hover:text-red-600 bg-slate-50 hover:bg-red-50 border border-slate-200 hover:border-red-200 rounded flex items-center gap-1 cursor-pointer transition-colors"
                      >
                        <Trash2 className="w-3 h-3" />
                        <span>Remove</span>
                      </button>
                    </div>
                  </div>

                  <div
                    className={`mt-4 grid gap-3 ${
                      resolvedSlots.length === 1 ? 'grid-cols-1' : 'grid-cols-1 sm:grid-cols-2'
                    }`}
                  >
                    {resolvedSlots.map(({ slotName, shortLabel, spools: slotSpools }) => {
                      const primarySpool = slotSpools[0];

                      return (
                        <div
                          key={`${unit.id}-${shortLabel}`}
                          className={`p-3 rounded-lg border transition-colors ${
                            primarySpool
                              ? 'bg-slate-50/70 border-slate-200'
                              : 'bg-slate-50/30 border-dashed border-slate-200'
                          }`}
                        >
                          <div className="flex items-center justify-between text-[11px] font-mono text-slate-500 mb-1.5">
                            <span className="font-semibold text-slate-700">{shortLabel}</span>
                            {primarySpool ? (
                              <button
                                type="button"
                                onClick={() => onEditSpool(primarySpool)}
                                className="text-slate-600 hover:text-slate-900 underline cursor-pointer"
                              >
                                #{primarySpool.spoolCode}
                              </button>
                            ) : (
                              <span>Empty Slot</span>
                            )}
                          </div>

                          {primarySpool ? (
                            <div className="space-y-1.5">
                              <div className="flex items-center gap-2">
                                <span
                                  className="w-4 h-4 rounded-full border border-slate-300 shrink-0 shadow-2xs"
                                  style={{ backgroundColor: primarySpool.colorHex }}
                                />
                                <div className="min-w-0 flex-1">
                                  <div className="text-xs font-bold text-slate-900 truncate">
                                    {primarySpool.material} — {primarySpool.colorName}
                                  </div>
                                  <div className="text-[11px] text-slate-500 truncate">
                                    {primarySpool.brand}
                                  </div>
                                </div>
                              </div>
                              <div className="flex items-center justify-between pt-1.5 border-t border-slate-200/70 text-xs gap-2">
                                <span className="font-mono font-semibold text-slate-900 tabular-nums">
                                  {primarySpool.remainingWeightG}g left
                                </span>
                                <div className="flex items-center gap-2">
                                  {onSwapOrUnloadHardwareSlot && (
                                    <button
                                      type="button"
                                      onClick={() =>
                                        openHardwareSlotManager({
                                          unitName: unit.name,
                                          slotName,
                                          shortLabel: `${unit.name} · ${shortLabel}`,
                                          p3cToolId: null,
                                          currentSpool: primarySpool,
                                        })
                                      }
                                      aria-label={`Swap or unload spool #${primarySpool.spoolCode} in ${unit.name} ${shortLabel}`}
                                      className="px-2 py-0.5 text-[11px] font-semibold text-slate-800 bg-white hover:bg-slate-100 border border-slate-300 rounded flex items-center gap-1 cursor-pointer"
                                    >
                                      <ArrowLeftRight className="w-3 h-3" />
                                      <span>Swap / Unload</span>
                                    </button>
                                  )}
                                  <button
                                    type="button"
                                    onClick={() => onEditSpool(primarySpool)}
                                    className="text-[11px] text-slate-600 hover:text-slate-900 underline cursor-pointer"
                                  >
                                    Edit
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => onSelectLocationFilter(primarySpool.location)}
                                    className="text-[11px] text-slate-500 hover:text-slate-900 underline cursor-pointer"
                                  >
                                    Filter
                                  </button>
                                </div>
                              </div>
                            </div>
                          ) : (
                            <div className="py-2 flex items-center justify-between gap-2">
                              <span className="text-xs text-slate-400">No spool loaded</span>
                              <div className="flex items-center gap-1.5">
                                {onSwapOrUnloadHardwareSlot ? (
                                  <button
                                    type="button"
                                    onClick={() =>
                                      openHardwareSlotManager({
                                        unitName: unit.name,
                                        slotName,
                                        shortLabel: `${unit.name} · ${shortLabel}`,
                                        p3cToolId: null,
                                        currentSpool: null,
                                      })
                                    }
                                    className="px-2 py-1 text-[11px] font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-100 rounded flex items-center gap-1 cursor-pointer"
                                  >
                                    <Plus className="w-3 h-3" />
                                    <span>Load Spool</span>
                                  </button>
                                ) : (
                                  <button
                                    type="button"
                                    onClick={() => onOpenAddForLocation(slotName)}
                                    className="px-2 py-1 text-[11px] font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-100 rounded flex items-center gap-1 cursor-pointer"
                                  >
                                    <Plus className="w-3 h-3" />
                                    <span>Load Spool</span>
                                  </button>
                                )}
                              </div>
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      </section>

      {/* Section 2: Room Storage Locations (Printer Shelf, Long Shelf, Dresser, Floor, + Custom Shelves) */}
      <section aria-label="Room Storage Shelves and Bulk Locations" className="space-y-4">
        <div className="flex items-center justify-between">
          <h2 className="text-base font-bold text-slate-900 flex items-center gap-2">
            <Box className="w-4 h-4 text-slate-700" />
            <span>Printer Room Storage ({shelfLocations.map((s) => s.name).join(' · ')})</span>
          </h2>
          <button
            type="button"
            onClick={openAddModal}
            className="text-xs font-medium text-slate-600 hover:text-slate-900 underline cursor-pointer"
          >
            + Add shelf or storage area
          </button>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
          {shelfLocations.map((locInfo) => {
            const locSpools = byActiveLocation.get(locInfo.name) || [];
            const totalGrams = locSpools.reduce((acc, s) => acc + s.remainingWeightG, 0);

            return (
              <div
                key={locInfo.id}
                className="bg-white border border-slate-200 rounded-xl p-5 flex flex-col justify-between"
              >
                <div>
                  <div className="flex items-start justify-between gap-2 pb-3 border-b border-slate-100">
                    <div className="flex items-center gap-2">
                      <MapPin className="w-4 h-4 text-slate-700 shrink-0" />
                      <div>
                        <h3 className="text-base font-bold text-slate-900">{locInfo.name}</h3>
                        <p className="text-xs text-slate-500">{locInfo.subtitle}</p>
                      </div>
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      <span className="text-xs text-slate-600 font-mono tabular-nums">
                        {locSpools.length} {locSpools.length === 1 ? 'roll' : 'rolls'} <span aria-hidden="true">·</span>{' '}
                        {(totalGrams / 1000).toFixed(2)} kg
                      </span>
                      <button
                        type="button"
                        onClick={() => openAmendModal(locInfo)}
                        aria-label={`Amend location ${locInfo.name}`}
                        title={`Amend ${locInfo.name}`}
                        className="px-2 py-1 text-[11px] font-medium text-slate-600 hover:text-slate-900 bg-slate-50 hover:bg-slate-100 border border-slate-200 rounded flex items-center gap-1 cursor-pointer"
                      >
                        <Edit3 className="w-3 h-3" />
                        <span>Amend</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => onRequestDeleteLocation(locInfo)}
                        aria-label={`Remove location ${locInfo.name}`}
                        title={
                          locSpools.length === 0
                            ? `Remove location ${locInfo.name} (confirmation required)`
                            : `Remove location ${locInfo.name} and relocate ${locSpools.length} spool(s) (confirmation required)`
                        }
                        className="px-2 py-1 text-[11px] font-medium text-slate-600 hover:text-red-600 bg-slate-50 hover:bg-red-50 border border-slate-200 hover:border-red-200 rounded flex items-center gap-1 cursor-pointer transition-colors"
                      >
                        <Trash2 className="w-3 h-3" />
                        <span>Remove</span>
                      </button>
                    </div>
                  </div>

                  {locSpools.length === 0 ? (
                    <div className="py-6 text-center text-xs text-slate-400">
                      No active spools currently assigned to {locInfo.name}.
                    </div>
                  ) : (
                    <div className="mt-3 divide-y divide-slate-100 max-h-72 overflow-y-auto pr-1">
                      {locSpools.map((s) => {
                        const status = getStockStatus(s.remainingWeightG, s.initialWeightG, s.location, s.status);
                        return (
                          <div
                            key={s.id}
                            className="py-2 flex items-center justify-between gap-3 text-xs hover:bg-slate-50 px-1.5 rounded transition-colors"
                          >
                            <div className="flex items-center gap-2.5 min-w-0">
                              <span
                                className="w-3.5 h-3.5 rounded-full border border-slate-300 shrink-0"
                                style={{ backgroundColor: s.colorHex }}
                              />
                              <span className="font-mono font-semibold text-slate-800 shrink-0">#{s.spoolCode}</span>
                              <span className="font-semibold text-slate-900 shrink-0">{s.material}</span>
                              <span className="text-slate-600 truncate">{s.colorName}</span>
                            </div>
                            <div className="flex items-center gap-3 shrink-0">
                              <span
                                className={`font-mono font-semibold tabular-nums ${
                                  status === 'critical' || status === 'empty'
                                    ? 'text-red-600'
                                    : status === 'low'
                                    ? 'text-amber-700'
                                    : 'text-slate-900'
                                }`}
                              >
                                {s.remainingWeightG}g
                              </span>
                              <button
                                type="button"
                                onClick={() => onEditSpool(s)}
                                className="text-slate-500 hover:text-slate-900 underline cursor-pointer"
                              >
                                Edit
                              </button>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>

                <div className="mt-4 pt-3 border-t border-slate-100 flex items-center justify-between">
                  <button
                    type="button"
                    onClick={() => onSelectLocationFilter(locInfo.name)}
                    className="text-xs font-medium text-slate-600 hover:text-slate-900 underline cursor-pointer"
                  >
                    Filter catalog by {locInfo.name}
                  </button>
                  <button
                    type="button"
                    onClick={() => onOpenAddForLocation(locInfo.name)}
                    className="px-2.5 py-1 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded flex items-center gap-1 cursor-pointer whitespace-nowrap shrink-0"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>Add Roll Here</span>
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      </section>

      {/* Section 3: "Finished" Archive (Fully Used Spools Archived for Reference, with Delete Option) */}
      <section aria-label="Finished Archive Spools" className="bg-white border border-slate-200 rounded-xl p-6 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-3 border-b border-slate-100">
          <div className="flex items-center gap-2.5">
            <Archive className="w-5 h-5 text-slate-700 shrink-0" />
            <div>
              <h2 className="text-base font-bold text-slate-900">
                Finished Rolls (Status 2 · Archived Empty Spools)
              </h2>
              <p className="text-xs text-slate-500">
                Fully used rolls (0g / Status 2) retained for reorder reference — edit or permanently delete any finished roll below ({finishedSpools.length} finished)
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => onSelectLocationFilter('Finished')}
              className="text-xs font-medium text-slate-600 hover:text-slate-900 underline cursor-pointer"
            >
              View in Inventory Table
            </button>
            <button
              type="button"
              onClick={() => onOpenAddForLocation('Finished')}
              className="px-3 py-1.5 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-lg flex items-center gap-1 cursor-pointer whitespace-nowrap shrink-0"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>Archive Finished Spool</span>
            </button>
          </div>
        </div>

        {finishedSpools.length === 0 ? (
          <div className="py-6 text-center text-xs text-slate-500">
            No spools are currently marked as <strong>Finished</strong> (Status 2 / 0g).
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
            {finishedSpools.map((s) => (
              <div
                key={s.id}
                className="p-3 rounded-lg border border-slate-200 bg-slate-50/70 flex items-center justify-between gap-3 text-xs"
              >
                <div className="flex items-center gap-2.5 min-w-0">
                  <span
                    className="w-4 h-4 rounded-full border border-slate-300 shrink-0"
                    style={{ backgroundColor: s.colorHex }}
                  />
                  <div className="min-w-0">
                    <div className="font-semibold text-slate-900 truncate">
                      #{s.spoolCode} · {s.brand} {s.material}
                    </div>
                    <div className="text-slate-600 truncate">
                      {s.colorName} {s.notes ? `— ${s.notes}` : ''}
                    </div>
                  </div>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={() => onEditSpool(s)}
                    className="text-slate-600 hover:text-slate-900 underline cursor-pointer"
                  >
                    Edit
                  </button>
                  <button
                    type="button"
                    onClick={() => onDeleteSpool(s)}
                    aria-label={`Delete finished spool ${s.spoolCode}`}
                    className="px-2 py-1 text-[11px] font-medium text-red-700 bg-red-50 hover:bg-red-100 border border-red-200 rounded flex items-center gap-1 transition-colors cursor-pointer"
                    title={`Delete finished spool #${s.spoolCode}`}
                  >
                    <Trash2 className="w-3 h-3" />
                    <span>Delete</span>
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* Any Additional Unconfigured Locations from CSV */}
      {unconfiguredLocations.length > 0 && (
        <section aria-label="Additional Custom Locations" className="space-y-4">
          <h2 className="text-base font-bold text-slate-900">Additional Imported Locations</h2>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
            {unconfiguredLocations.map(([location, locSpools]) => {
              const tempLocConfig: StorageLocationConfig = {
                id: `imported-${location}`,
                name: location,
                category: 'shelf',
                slotCount: 1,
                subtitle: 'Imported from CSV catalog',
              };
              return (
                <div key={location} className="bg-white border border-slate-200 rounded-xl p-5 space-y-3">
                  <div className="flex items-center justify-between pb-2 border-b border-slate-100">
                    <div>
                      <h3 className="text-sm font-bold text-slate-900">{location}</h3>
                      <p className="text-xs text-slate-500">Imported from CSV ({locSpools.length} active rolls)</p>
                    </div>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => openAmendModal(tempLocConfig)}
                        className="px-2 py-1 text-[11px] font-medium text-slate-600 hover:text-slate-900 bg-slate-50 hover:bg-slate-100 border border-slate-200 rounded flex items-center gap-1 cursor-pointer"
                      >
                        <Edit3 className="w-3 h-3" />
                        <span>Amend</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => onRequestDeleteLocation(tempLocConfig)}
                        aria-label={`Remove imported location ${location}`}
                        className="p-1 text-slate-400 hover:text-red-600 hover:bg-red-50 rounded cursor-pointer"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        </section>
      )}

      {/* Modal for Add / Amend / Delete Location */}
      {modalMode && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="location-modal-title"
        >
          <div className="bg-white border border-slate-200 rounded-xl max-w-md w-full p-6 shadow-xl">
            <div className="flex items-center justify-between pb-3 border-b border-slate-200">
              <h2 id="location-modal-title" className="text-base font-bold text-slate-900">
                {modalMode === 'add'
                  ? 'Add Printer Room Location'
                  : `Amend Location: ${targetLocation?.name}`}
              </h2>
              <button
                type="button"
                onClick={closeModal}
                aria-label="Close location modal"
                className="p-1 text-slate-400 hover:text-slate-700 rounded cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleFormSubmit} className="mt-4 space-y-4">
              {formError && (
                <div className="p-3 text-xs font-medium text-red-700 bg-red-50 border border-red-200 rounded-lg">
                  {formError}
                </div>
              )}

              <>
                  <div>
                    <label htmlFor="loc-name-input" className="block text-xs font-semibold text-slate-700 mb-1">
                      Location Name
                    </label>
                    <input
                      id="loc-name-input"
                      type="text"
                      required
                      maxLength={80}
                      value={locName}
                      onChange={(e) => setLocName(e.target.value)}
                      placeholder="e.g. Drybox #2, Sunlu S4 #2, Closet Shelf"
                      className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-slate-900"
                    />
                    {modalMode === 'amend' && targetLocation && locName.trim() !== targetLocation.name && (
                      <p className="text-[11px] text-slate-500 mt-1">
                        All spools currently in <strong>{targetLocation.name}</strong> will automatically be updated to{' '}
                        <strong>{locName.trim()}</strong>.
                      </p>
                    )}
                  </div>

                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <label htmlFor="loc-category-select" className="block text-xs font-semibold text-slate-700 mb-1">
                        Location Type
                      </label>
                      <select
                        id="loc-category-select"
                        value={locCategory}
                        onChange={(e) => setLocCategory(e.target.value as 'hardware' | 'shelf')}
                        className="w-full px-3 py-2 text-xs font-semibold border border-slate-300 rounded-lg bg-white"
                      >
                        <option value="shelf">Room Storage / Shelf</option>
                        <option value="hardware">Feeder / Drier Unit (Slots)</option>
                      </select>
                    </div>

                    {locCategory === 'hardware' && (
                      <div>
                        <label htmlFor="loc-slots-input" className="block text-xs font-semibold text-slate-700 mb-1">
                          Number of Slots
                        </label>
                        <input
                          id="loc-slots-input"
                          type="number"
                          min={1}
                          max={16}
                          value={locSlotCount}
                          onChange={(e) => setLocSlotCount(e.target.value)}
                          className="w-full px-3 py-2 text-sm font-mono border border-slate-300 rounded-lg"
                        />
                      </div>
                    )}
                  </div>

                  <div>
                    <label htmlFor="loc-subtitle-input" className="block text-xs font-semibold text-slate-700 mb-1">
                      Description / Subtitle
                    </label>
                    <input
                      id="loc-subtitle-input"
                      type="text"
                      maxLength={140}
                      value={locSubtitle}
                      onChange={(e) => setLocSubtitle(e.target.value)}
                      placeholder="e.g. Top rack above workbench"
                      className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                    />
                  </div>
                </>

              <div className="flex items-center justify-end gap-2 pt-3 border-t border-slate-200">
                <button
                  type="button"
                  onClick={closeModal}
                  className="px-4 py-2 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-lg cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={submitting}
                  className="px-4 py-2 text-xs font-semibold text-white bg-slate-900 hover:bg-slate-800 rounded-lg cursor-pointer"
                >
                  {submitting
                    ? 'Saving...'
                    : modalMode === 'add'
                    ? 'Add Location'
                    : 'Save Changes'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Modal for Swapping / Unloading / Loading a Hardware Slot (H3C Tools T1–T9, SUNLU S4 Drier, etc.) */}
      {activeHardwareSlotModal && onSwapOrUnloadHardwareSlot && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4"
          role="dialog"
          aria-modal="true"
          aria-label={`Manage hardware slot ${activeHardwareSlotModal.shortLabel}`}
        >
          <div className="bg-white border border-slate-200 rounded-xl max-w-md w-full p-5 shadow-xl space-y-4">
            <div className="flex items-center justify-between pb-2.5 border-b border-slate-100">
              <div>
                <h2 className="text-sm font-bold text-slate-900">
                  Manage Slot: <span className="font-mono">{activeHardwareSlotModal.shortLabel}</span>
                </h2>
                <p className="text-xs text-slate-500 mt-0.5">
                  {activeHardwareSlotModal.currentSpool
                    ? `Loaded: #${activeHardwareSlotModal.currentSpool.spoolCode} · ${activeHardwareSlotModal.currentSpool.brand} ${activeHardwareSlotModal.currentSpool.material} (${activeHardwareSlotModal.currentSpool.colorName})`
                    : `${activeHardwareSlotModal.shortLabel} is currently empty`}
                </p>
              </div>
              <button
                type="button"
                onClick={closeHardwareSlotManager}
                aria-label="Close slot manager"
                className="p-1 text-slate-400 hover:text-slate-700 rounded cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {slotModalError && (
              <div className="p-2.5 text-xs font-medium text-red-700 bg-red-50 border border-red-200 rounded-lg">
                {slotModalError}
              </div>
            )}

            {activeHardwareSlotModal.p3cToolId === 'T8' &&
              (p3cSlotMap.nozzles.T8 || '0.4mm (2.85mm)') === '0.4mm (2.85mm)' && (
                <div className="px-3 py-2 text-[11px] font-medium text-amber-900 bg-amber-50 border border-amber-200 rounded-lg">
                  T8 has the <strong>0.4mm (2.85mm)</strong> nozzle installed — only 2.85mm Bambu TPU 75A spools can be loaded here.
                </div>
              )}

            {activeHardwareSlotModal.currentSpool && (
              <div className="bg-slate-50 border border-slate-200 rounded-lg p-3 space-y-3">
                <div className="text-xs font-bold text-slate-800 flex items-center justify-between">
                  <span>
                    Unload Spool #{activeHardwareSlotModal.currentSpool.spoolCode}
                  </span>
                  <span className="font-mono font-normal text-slate-500">
                    Current: {activeHardwareSlotModal.currentSpool.remainingWeightG}g
                  </span>
                </div>

                <div className="grid grid-cols-12 gap-2.5">
                  <div className="col-span-7">
                    <label
                      htmlFor="hardware-slot-unload-loc"
                      className="block text-[11px] font-semibold text-slate-600 mb-1"
                    >
                      New Storage Location
                    </label>
                    <select
                      id="hardware-slot-unload-loc"
                      aria-label={`New storage location for unloaded spool #${activeHardwareSlotModal.currentSpool.spoolCode}`}
                      value={slotUnloadLocation}
                      onChange={(e) => {
                        const nextLoc = e.target.value;
                        setSlotUnloadLocation(nextLoc);
                        if (nextLoc.trim().toLowerCase() === 'finished') {
                          setSlotUnloadWeightG('0');
                        }
                      }}
                      className="w-full px-2.5 py-1.5 text-xs bg-white border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-slate-900"
                    >
                      {unloadDestinationOptions
                        .filter((loc) => loc !== activeHardwareSlotModal.slotName)
                        .map((loc) => (
                          <option key={loc} value={loc}>
                            {loc}
                          </option>
                        ))}
                    </select>
                  </div>

                  <div className="col-span-5">
                    <label
                      htmlFor="hardware-slot-unload-weight"
                      className="block text-[11px] font-semibold text-slate-600 mb-1"
                    >
                      Remaining (g)
                    </label>
                    <input
                      id="hardware-slot-unload-weight"
                      type="number"
                      min={0}
                      max={10000}
                      aria-label={`Remaining weight in grams for unloaded spool #${activeHardwareSlotModal.currentSpool.spoolCode}`}
                      value={slotUnloadWeightG}
                      onChange={(e) => {
                        const val = e.target.value;
                        setSlotUnloadWeightG(val);
                        if (val.trim() === '0') {
                          setSlotUnloadLocation('Finished');
                        }
                      }}
                      className="w-full px-2.5 py-1.5 text-xs font-mono bg-white border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-slate-900"
                    />
                  </div>
                </div>

                {slotSelectedSwapSpoolId && activeSpoolById.get(slotSelectedSwapSpoolId) && (
                  <div className="px-2.5 py-1.5 rounded bg-emerald-50 border border-emerald-200 flex items-center justify-between gap-2 text-xs text-emerald-950">
                    <div className="flex items-center gap-1.5 min-w-0">
                      <span
                        className="w-3.5 h-3.5 rounded-full border border-emerald-400 shrink-0"
                        style={{
                          backgroundColor: activeSpoolById.get(slotSelectedSwapSpoolId)!.colorHex,
                        }}
                      />
                      <span className="truncate font-medium">
                        Swapping in:{' '}
                        <strong>#{activeSpoolById.get(slotSelectedSwapSpoolId)!.spoolCode}</strong> ·{' '}
                        {activeSpoolById.get(slotSelectedSwapSpoolId)!.material} (
                        {activeSpoolById.get(slotSelectedSwapSpoolId)!.colorName})
                      </span>
                    </div>
                    <button
                      type="button"
                      onClick={() => setSlotSelectedSwapSpoolId(null)}
                      className="text-[11px] font-semibold text-emerald-800 hover:text-emerald-950 underline shrink-0 cursor-pointer"
                    >
                      Clear
                    </button>
                  </div>
                )}

                <div className="flex items-center gap-2 pt-0.5">
                  <button
                    type="button"
                    onClick={async () => {
                      const currentSpool = activeHardwareSlotModal.currentSpool;
                      if (!currentSpool) return;
                      setSlotModalError(null);
                      const parsedWeight = Number(slotUnloadWeightG);
                      const validWeight = Number.isFinite(parsedWeight)
                        ? Math.max(0, Math.min(10000, Math.round(parsedWeight)))
                        : currentSpool.remainingWeightG;
                      try {
                        await onSwapOrUnloadHardwareSlot({
                          p3cToolId: activeHardwareSlotModal.p3cToolId,
                          slotTargetLocation: activeHardwareSlotModal.slotName,
                          slotLabel: activeHardwareSlotModal.shortLabel,
                          outgoingSpool: currentSpool,
                          newLocation: slotUnloadLocation,
                          newRemainingWeightG: validWeight,
                          replacementSpoolId: slotSelectedSwapSpoolId,
                        });
                        closeHardwareSlotManager();
                      } catch (err) {
                        setSlotModalError(
                          err instanceof Error ? err.message : 'Unable to update hardware slot.'
                        );
                      }
                    }}
                    className="flex-1 px-3 py-2 text-xs font-semibold text-white bg-slate-900 hover:bg-slate-800 rounded-md flex items-center justify-center gap-1.5 transition-colors cursor-pointer"
                  >
                    <PackageCheck className="w-3.5 h-3.5 shrink-0" />
                    <span>
                      {slotSelectedSwapSpoolId
                        ? 'Swap & Update Spool'
                        : activeHardwareSlotModal.p3cToolId
                        ? 'Unload & Leave Tool Empty'
                        : 'Unload & Leave Slot Empty'}
                    </span>
                  </button>
                </div>
              </div>
            )}

            <div className="space-y-2">
              <div className="flex items-center justify-between text-xs font-semibold text-slate-700">
                <span>
                  {activeHardwareSlotModal.currentSpool
                    ? 'Or swap with another active spool:'
                    : 'Select an active spool to load into this slot:'}
                </span>
                {!activeHardwareSlotModal.currentSpool && (
                  <button
                    type="button"
                    onClick={() => {
                      const targetSlotName = activeHardwareSlotModal.slotName;
                      closeHardwareSlotManager();
                      onOpenAddForLocation(targetSlotName);
                    }}
                    className="text-[11px] font-medium text-slate-600 hover:text-slate-900 underline cursor-pointer"
                  >
                    + New Roll Here
                  </button>
                )}
              </div>

              <div className="relative">
                <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="search"
                  aria-label="Search active spools for hardware slot"
                  value={slotPickerSearch}
                  onChange={(e) => setSlotPickerSearch(e.target.value)}
                  placeholder="Filter by #, material, color, brand..."
                  className="w-full pl-8 pr-2.5 py-1.5 text-xs border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-slate-900"
                />
              </div>

              <div className="max-h-56 overflow-y-auto divide-y divide-slate-100 pr-0.5">
                {filteredHardwarePickerSpools.length === 0 ? (
                  <div className="py-4 text-center text-xs text-slate-400">
                    No matching active spools found.
                  </div>
                ) : (
                  filteredHardwarePickerSpools.map((candidate) => {
                    const isCurrentlyLoadedHere =
                      activeHardwareSlotModal.currentSpool?.id === candidate.id;
                    const isSelectedForSwap = slotSelectedSwapSpoolId === candidate.id;

                    return (
                      <button
                        key={candidate.id}
                        type="button"
                        onClick={async () => {
                          setSlotModalError(null);
                          if (activeHardwareSlotModal.currentSpool) {
                            if (isCurrentlyLoadedHere) {
                              setSlotSelectedSwapSpoolId(null);
                            } else {
                              setSlotSelectedSwapSpoolId((prev) =>
                                prev === candidate.id ? null : candidate.id
                              );
                            }
                          } else {
                            try {
                              await onSwapOrUnloadHardwareSlot({
                                p3cToolId: activeHardwareSlotModal.p3cToolId,
                                slotTargetLocation: activeHardwareSlotModal.slotName,
                                slotLabel: activeHardwareSlotModal.shortLabel,
                                outgoingSpool: null,
                                newLocation: 'Long Shelf',
                                newRemainingWeightG: 0,
                                replacementSpoolId: candidate.id,
                              });
                              closeHardwareSlotManager();
                            } catch (err) {
                              setSlotModalError(
                                err instanceof Error ? err.message : 'Unable to load spool into this slot.'
                              );
                            }
                          }
                        }}
                        className={`w-full py-2 px-2 text-left flex items-center justify-between gap-2 rounded-md transition-colors cursor-pointer ${
                          isSelectedForSwap
                            ? 'bg-emerald-900 text-white'
                            : isCurrentlyLoadedHere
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
                              <span className="font-mono">#{candidate.spoolCode}</span> ·{' '}
                              {candidate.brand} {candidate.material}
                            </div>
                            <div
                              className={`text-[11px] truncate ${
                                isSelectedForSwap || isCurrentlyLoadedHere
                                  ? 'text-slate-200'
                                  : 'text-slate-500'
                              }`}
                            >
                              {candidate.colorName} · Currently: {candidate.location}
                            </div>
                          </div>
                        </div>
                        <div className="text-right shrink-0">
                          <div
                            className={`text-xs font-mono font-semibold tabular-nums ${
                              isSelectedForSwap || isCurrentlyLoadedHere
                                ? 'text-white'
                                : 'text-slate-900'
                            }`}
                          >
                            {candidate.remainingWeightG}g
                          </div>
                          {isSelectedForSwap ? (
                            <div className="text-[10px] font-mono text-emerald-300">
                              Selected to Swap
                            </div>
                          ) : isCurrentlyLoadedHere ? (
                            <div className="text-[10px] font-mono text-emerald-300">Loaded</div>
                          ) : null}
                        </div>
                      </button>
                    );
                  })
                )}
              </div>

              {activeHardwareSlotModal.currentSpool && (
                <div className="pt-2.5 border-t border-slate-200 flex items-center justify-between gap-2">
                  <div className="text-[11px] text-slate-600 truncate">
                    {slotSelectedSwapSpoolId && activeSpoolById.get(slotSelectedSwapSpoolId) ? (
                      <>
                        Unload <strong>#{activeHardwareSlotModal.currentSpool.spoolCode}</strong> →{' '}
                        <strong>{slotUnloadLocation}</strong> ({slotUnloadWeightG || 0}g) &amp; load{' '}
                        <strong>#{activeSpoolById.get(slotSelectedSwapSpoolId)!.spoolCode}</strong>
                      </>
                    ) : (
                      <>
                        Unload <strong>#{activeHardwareSlotModal.currentSpool.spoolCode}</strong> →{' '}
                        <strong>{slotUnloadLocation}</strong> ({slotUnloadWeightG || 0}g)
                      </>
                    )}
                  </div>
                  <button
                    type="button"
                    onClick={async () => {
                      const currentSpool = activeHardwareSlotModal.currentSpool;
                      if (!currentSpool) return;
                      setSlotModalError(null);
                      const parsedWeight = Number(slotUnloadWeightG);
                      const validWeight = Number.isFinite(parsedWeight)
                        ? Math.max(0, Math.min(10000, Math.round(parsedWeight)))
                        : currentSpool.remainingWeightG;
                      try {
                        await onSwapOrUnloadHardwareSlot({
                          p3cToolId: activeHardwareSlotModal.p3cToolId,
                          slotTargetLocation: activeHardwareSlotModal.slotName,
                          slotLabel: activeHardwareSlotModal.shortLabel,
                          outgoingSpool: currentSpool,
                          newLocation: slotUnloadLocation,
                          newRemainingWeightG: validWeight,
                          replacementSpoolId: slotSelectedSwapSpoolId,
                        });
                        closeHardwareSlotManager();
                      } catch (err) {
                        setSlotModalError(
                          err instanceof Error ? err.message : 'Unable to update hardware slot.'
                        );
                      }
                    }}
                    className="px-3 py-1.5 text-xs font-semibold text-white bg-emerald-700 hover:bg-emerald-800 rounded-md flex items-center gap-1 shrink-0 cursor-pointer"
                  >
                    <PackageCheck className="w-3.5 h-3.5 shrink-0" />
                    <span>{slotSelectedSwapSpoolId ? 'Swap & Update' : 'Update & Unload'}</span>
                  </button>
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

