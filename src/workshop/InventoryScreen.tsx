import { SpoolArchive } from '../components/SpoolArchive';
import { getLoadedP3CToolForSpool } from '../utils/filamentLogic';
import { SpoolTableRow } from '../components/SpoolTableRow';
import { Search, ArrowUpDown, FileSpreadsheet } from 'lucide-react';
import type { WorkspaceModel } from './useWorkspace';
import type { SpoolActionsModel } from './useSpoolActions';
import type { ArchiveActionsModel } from './useArchiveActions';
import type { CatalogueModel } from './useCatalogue';

interface Props {
  workspace: WorkspaceModel;
  spools: SpoolActionsModel;
  history: ArchiveActionsModel;
  catalogue: CatalogueModel;
}

export function InventoryScreen({ workspace, spools, history, catalogue }: Props) {
  const {
    activeTab, setActiveTab, currentUser, activeCloudSessionId, cloudLoading, setEditingSpool,
    setArchiveModalSpools, activeSpools, activeP3CMap, finishedSpools, nextAvailableSpoolNumber,
    dynamicLocationPresets, openSpoolForm, openScale
  } = workspace;
  const {
    handleQuickAdjustWeight, handleQuickChangeLocation, handleArchiveFinished
  } = spools;
  const {
    requestDeleteSpool, archiveScope, archive, shelves, commitArchiveAction
  } = history;
  const {
    openInventory, searchQuery, setSearchQuery, selectedMaterial, setSelectedMaterial, selectedLocation,
    setSelectedLocation, stockFilter, setStockFilter, sortField, sortAsc, metrics,
    materialOptions, locationOptions, estimate, setEstimate, reserve, setReserve, requiredGrams,
    clearPrintFilter, filteredSpools, toggleSort
  } = catalogue;

  return (
    <>
      {activeTab === 'catalog' && (
        <div className="space-y-6">
          {/* 5-Column KPI Strip */}
          <section
            aria-label="Inventory Summary Metrics"
            className="grid grid-cols-2 lg:grid-cols-5 bg-white border border-slate-200 rounded-xl divide-y lg:divide-y-0 lg:divide-x divide-slate-200"
          >
            <div className="p-4 sm:p-5">
              <div className="text-xs font-medium text-slate-500">Active Filament Rolls</div>
              <div className="mt-1 flex items-baseline justify-between gap-2">
                <span className="text-2xl font-bold font-mono tabular-nums text-slate-900">
                  {metrics.activeSpools}
                </span>
                <button
                  type="button"
                  onClick={() => {clearPrintFilter();setStockFilter(stockFilter === 'FINISHED' ? 'ALL' : 'FINISHED');}}
                  className="text-xs text-slate-600 hover:text-slate-900 underline font-mono tabular-nums cursor-pointer"
                >
                  +{metrics.emptyCount} finished ({metrics.totalSpools} total)
                </button>
              </div>
            </div>

            <div className="p-4 sm:p-5">
              <div className="text-xs font-medium text-slate-500">Average Remaining Weight</div>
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
              <div className="text-xs font-medium text-slate-500">Remaining Net Weight</div>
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
              <div className="text-xs font-medium text-slate-500">Printer Room Locations</div>
              <div className="mt-1 flex items-baseline justify-between">
                <span className="text-2xl font-bold font-mono tabular-nums text-slate-900">
                  {metrics.uniqueLocations}
                </span>
                <button
                  type="button"
                  onClick={() => setActiveTab('locations')}
                  className="text-xs text-slate-600 hover:text-slate-900 underline cursor-pointer"
                >
                  Manage locations
                </button>
              </div>
            </div>

            <div className="p-4 sm:p-5 col-span-2 lg:col-span-1">
              <div className="text-xs font-medium text-slate-500">Low Stock (&le;250g)</div>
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
                  onClick={() => setStockFilter(stockFilter === 'LOW' ? 'ALL' : 'LOW')}
                  className="text-xs text-slate-600 hover:text-slate-900 underline cursor-pointer"
                >
                  {stockFilter === 'LOW' ? 'Show all rolls' : 'Filter low rolls'}
                </button>
              </div>
            </div>
          </section>

          {/* Filter & Search Bar */}
          <section
            id="inventory-filters" aria-label="Filter and Search Filament Rolls"
            className="bg-white border border-slate-200 rounded-xl p-4 space-y-3"
          >
            <div className="flex flex-col xl:flex-row xl:items-center justify-between gap-3">
              {/* Search Input */}
              <div className="relative flex-1 max-w-md">
                <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  id="inventory-search" type="search" aria-describedby="search-hint"
                  aria-label="Search spools by material, color, brand, code, or shelf location"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder={`Search ${activeSpools.length} rolls by color, material, brand, shelf, or code...`}
                  className="w-full pl-9 pr-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-slate-900"
                />
              </div>

              {/* Location & Stock Selectors */}
              <div className="flex flex-wrap items-center gap-2.5">
                <select
                  aria-label="Filter by storage location"
                  value={selectedLocation}
                  onChange={(e) => setSelectedLocation(e.target.value)}
                  className="px-3 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-slate-900"
                >
                  <option value="ALL">All Locations ({locationOptions.length})</option>
                  {locationOptions.map((loc) => (
                    <option key={loc} value={loc}>
                      {loc}
                    </option>
                  ))}
                </select>

                <div className="flex flex-wrap items-center gap-1 p-1 bg-slate-100 rounded-lg">
                  <button
                    type="button"
                    aria-pressed={stockFilter==='ALL'} onClick={() => setStockFilter('ALL')}
                    className={`px-2.5 py-1 text-xs font-medium rounded-md transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                      stockFilter === 'ALL'
                        ? 'bg-white text-slate-900 shadow-xs'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    All Rolls ({metrics.totalSpools})
                  </button>
                  <button
                    type="button"
                    aria-pressed={stockFilter==='LOW'} onClick={() => setStockFilter('LOW')}
                    className={`px-2.5 py-1 text-xs font-medium rounded-md transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                      stockFilter === 'LOW'
                        ? 'bg-white text-amber-800 shadow-xs font-semibold'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    Low (&le;250g)
                  </button>
                  <button
                    type="button"
                    aria-pressed={stockFilter==='HEALTHY'} onClick={() => setStockFilter('HEALTHY')}
                    className={`px-2.5 py-1 text-xs font-medium rounded-md transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                      stockFilter === 'HEALTHY'
                        ? 'bg-white text-emerald-800 shadow-xs font-semibold'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    Nominal (&gt;250g)
                  </button>
                  <button
                    type="button"
                    aria-pressed={stockFilter==='FINISHED'} onClick={() => {clearPrintFilter();setStockFilter('FINISHED');}}
                    className={`px-2.5 py-1 text-xs font-medium rounded-md transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                      stockFilter === 'FINISHED'
                        ? 'bg-white text-slate-900 shadow-xs font-semibold'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    Finished ({metrics.emptyCount})
                  </button>
                </div>
              </div>
            </div>

            <p id="search-hint" className="text-sm text-slate-600">Combine words such as blue PLA, a shelf name, a spool code or a loaded tool (T1–T9).</p>
            <fieldset className="rounded-lg border border-slate-200 p-3 text-sm">
              <legend className="px-1 font-semibold">Which spool can finish this print?</legend>
              <div className="flex flex-wrap items-center gap-3">
                <label>Print (g) <input type="text" inputMode="decimal" className="border border-slate-300 p-2 rounded w-24" placeholder="e.g. 180" value={estimate} aria-invalid={requiredGrams===null} onChange={e=>{setEstimate(e.target.value);if(stockFilter==='FINISHED')setStockFilter('ALL');}}/></label>
                <label>Reserve (g) <input type="text" inputMode="decimal" className="border border-slate-300 p-2 rounded w-24" placeholder="0" value={reserve} onChange={e=>setReserve(e.target.value)}/></label>
                <span role="status">{requiredGrams===null?'Enter a positive print weight and optional non-negative reserve, up to 10,000g combined.':requiredGrams>0?'Active rolls with at least '+requiredGrams+'g · no deduction':'Optional · use your slicer estimate including waste.'}</span>
                {(estimate||reserve)&&<button type="button" className="underline text-blue-800" onClick={clearPrintFilter}>Clear weight</button>}
              </div>
            </fieldset>
            {/* Interactive Material Filter Bar */}
            <div className="flex flex-wrap items-center gap-1.5 pt-1">
              <button
                type="button"
                aria-pressed={selectedMaterial==='ALL'} onClick={() => setSelectedMaterial('ALL')}
                className={`px-3 py-1 text-xs font-medium rounded-md transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                  selectedMaterial === 'ALL'
                    ? 'bg-slate-900 text-white'
                    : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
                }`}
              >
                All Materials ({activeSpools.length})
              </button>
              {materialOptions.map((mat) => {
                const count = activeSpools.filter((s) => s.material === mat).length;
                return (
                  <button
                    key={mat}
                    type="button"
                    aria-pressed={selectedMaterial===mat} onClick={() => setSelectedMaterial(mat)}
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
          </section>

          <SpoolArchive key={JSON.stringify([archiveScope,activeCloudSessionId])} archive={archive}
            session={activeCloudSessionId??''} shelves={shelves} cloud={!!currentUser} commit={commitArchiveAction}/>
          {/* High-Density Filament Catalog Table */}
          <section
            aria-label="Filament Spool Catalog Table"
            className="bg-white border border-slate-200 rounded-xl overflow-hidden"
          >
            <div className="px-4 py-3 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2 bg-slate-50/60">
              <div className="text-xs text-slate-600 flex flex-wrap items-center gap-x-2 gap-y-1">
                <span role="status" aria-atomic="true">
                  Showing <strong className="font-mono text-slate-900">{filteredSpools.length}</strong> of{' '}
                  <strong className="font-mono text-slate-900">{activeSpools.length}</strong> filament spools
                </span>
                <span aria-hidden="true" className="text-slate-300">|</span>
                <span
                  className="font-mono text-[11px] text-slate-600"
                  title="Monotonic spool counter — archived and deleted spool numbers are never reused"
                >
                  Next #: <strong className="text-slate-900">SPL-{String(nextAvailableSpoolNumber).padStart(4, '0')}</strong>
                </span>
                {(selectedMaterial !== 'ALL' || selectedLocation !== 'ALL' || stockFilter !== 'ALL' || searchQuery || estimate || reserve) && (
                  <>
                    <span aria-hidden="true"> · </span>
                    <button
                      type="button"
                      onClick={() => openInventory()}
                      className="text-slate-900 font-semibold underline cursor-pointer"
                    >
                      Reset filters
                    </button>
                  </>
                )}
              </div>
              <div className="flex flex-wrap items-center gap-3">
                {finishedSpools.length > 0 && (
                  <button
                    type="button"
                    onClick={() => setArchiveModalSpools(finishedSpools)}
                    className="px-3 py-1.5 text-xs font-semibold text-white bg-emerald-700 hover:bg-emerald-800 rounded-lg inline-flex items-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap shadow-2xs"
                    title="Export all currently Finished spools to Google Sheets or CSV and move them to the recoverable archive"
                  >
                    <FileSpreadsheet className="w-3.5 h-3.5" />
                    <span>Move Finished to Archive ({finishedSpools.length})</span>
                  </button>
                )}
                <div className="text-xs text-slate-500 hidden lg:block">
                  Click <strong>-25g</strong> / <strong>-100g</strong> after prints or <strong>Weigh</strong> for scale tare subtraction
                </div>
              </div>
            </div>

            {cloudLoading ? (
              <div className="p-8 space-y-3" aria-busy="true">
                {[1, 2, 3, 4, 5].map((n) => (
                  <div key={n} className="h-10 bg-slate-100 rounded animate-pulse" />
                ))}
              </div>
            ) : filteredSpools.length === 0 ? (
              <div className="p-12 text-center space-y-3">
                <p className="text-sm font-semibold text-slate-900">
                  {requiredGrams===null?'Check the print weight and reserve.':requiredGrams>0?'No active roll meets this weight and the selected filters.':'No filament rolls match your active filter criteria.'}
                </p>
                <p className="text-xs text-slate-500 max-w-md mx-auto">
                  Clear your search filters, add a new spool, or import your spreadsheet CSV file.
                </p>
                <div className="flex items-center justify-center gap-3 pt-2">
                  <button
                    type="button"
                    onClick={() => openInventory()}
                    className="px-4 py-2 text-xs font-semibold text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-lg cursor-pointer"
                  >
                    Reset Filters
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setEditingSpool(null);
                      openSpoolForm();
                    }}
                    className="px-4 py-2 text-xs font-semibold text-white bg-slate-900 hover:bg-slate-800 rounded-lg cursor-pointer"
                  >
                    {activeSpools.length?'Add another spool':'Log First Entry'}
                  </button>
                </div>
              </div>
            ) : (
              <div className="overflow-x-auto" tabIndex={0} role="region" aria-label="Inventory table, scroll horizontally for actions">
                <table id="inventory-table" className="w-full text-left border-collapse">
                  <caption className="sr-only">Filtered filament spools. Select a column heading to change the sort order.</caption>
                  <thead>
                    <tr className="border-b border-slate-200 bg-slate-50 text-[11px] font-semibold text-slate-600 select-none">
                      <th scope="col" aria-sort={sortField==='spoolCode'?(sortAsc?'ascending':'descending'):undefined} className="py-2.5 px-3 whitespace-nowrap">
                        <button
                          type="button"
                          onClick={() => toggleSort('spoolCode')}
                          className="inline-flex items-center gap-1 hover:text-slate-900 cursor-pointer"
                        >
                          <span>Code</span>
                          <ArrowUpDown className="w-3 h-3" />
                        </button>
                      </th>
                      <th scope="col" aria-sort={sortField==='colorName'?(sortAsc?'ascending':'descending'):undefined} className="py-2.5 px-3 whitespace-nowrap">
                        <button
                          type="button"
                          onClick={() => toggleSort('colorName')}
                          className="inline-flex items-center gap-1 hover:text-slate-900 cursor-pointer"
                        >
                          <span>Color & Brand</span>
                          <ArrowUpDown className="w-3 h-3" />
                        </button>
                      </th>
                      <th scope="col" aria-sort={sortField==='material'?(sortAsc?'ascending':'descending'):undefined} className="py-2.5 px-3 whitespace-nowrap">
                        <button
                          type="button"
                          onClick={() => toggleSort('material')}
                          className="inline-flex items-center gap-1 hover:text-slate-900 cursor-pointer"
                        >
                          <span>Material</span>
                          <ArrowUpDown className="w-3 h-3" />
                        </button>
                      </th>
                      <th scope="col" aria-sort={sortField==='location'?(sortAsc?'ascending':'descending'):undefined} className="py-2.5 px-3 whitespace-nowrap">
                        <button
                          type="button"
                          onClick={() => toggleSort('location')}
                          className="inline-flex items-center gap-1 hover:text-slate-900 cursor-pointer"
                        >
                          <span>Storage Location</span>
                          <ArrowUpDown className="w-3 h-3" />
                        </button>
                      </th>
                      <th scope="col" aria-sort={sortField==='remainingWeightG'?(sortAsc?'ascending':'descending'):undefined} className="py-2.5 px-3 text-right whitespace-nowrap">
                        <button
                          type="button"
                          onClick={() => toggleSort('remainingWeightG')}
                          className="inline-flex items-center justify-end gap-1 hover:text-slate-900 cursor-pointer ml-auto"
                        >
                          <span>Remaining Weight</span>
                          <ArrowUpDown className="w-3 h-3" />
                        </button>
                      </th>
                      <th className="py-2.5 px-3 text-right whitespace-nowrap">
                        Quick Deduct / Scale Tare
                      </th>
                      <th className="py-2.5 px-3 whitespace-nowrap hidden xl:table-cell">
                        Last Synced From
                      </th>
                      <th className="py-2.5 px-3 text-right whitespace-nowrap">Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {filteredSpools.map((spool) => (
                      <SpoolTableRow
                        key={spool.id}
                        spool={spool} requiredGrams={requiredGrams??0}
                        loadedSlotId={getLoadedP3CToolForSpool(activeP3CMap.slots, spool.id)}
                        locationPresets={dynamicLocationPresets}
                        onQuickAdjustWeight={handleQuickAdjustWeight}
                        onQuickChangeLocation={handleQuickChangeLocation}
                        onArchiveFinished={handleArchiveFinished}
                        onMoveToArchive={(s) => setArchiveModalSpools([s])}
                        onOpenScaleModal={openScale}
                        onEditSpool={(s) => {
                          setEditingSpool(s);
                          openSpoolForm();
                        }}
                        onDeleteSpool={requestDeleteSpool}
                      />
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </div>
      )}
    </>
  );
}
