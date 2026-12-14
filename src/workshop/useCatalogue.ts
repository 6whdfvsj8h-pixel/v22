import { matchesInventory, printRequirement } from '../utils/inventorySearch';
import { useLayoutEffect, useState, useMemo } from 'react';
import { computeInventoryMetrics, getStockStatus, getLoadedP3CToolForSpool } from '../utils/filamentLogic';
import type { WorkspaceModel } from './useWorkspace';

type SortField = 'spoolCode' | 'material' | 'colorName' | 'location' | 'remainingWeightG';

export function useCatalogue(workspace: WorkspaceModel) {
  const { setActiveTab, activeSpools, activeP3CMap } = workspace;
  // Filters & Sorting
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [selectedMaterial, setSelectedMaterial] = useState<string>('ALL');
  const [selectedLocation, setSelectedLocation] = useState<string>('ALL');
  const [stockFilter, setStockFilter] = useState<'ALL' | 'LOW' | 'HEALTHY' | 'FINISHED'>('ALL');
  const [sortField, setSortField] = useState<SortField>('spoolCode');
  const [sortAsc, setSortAsc] = useState<boolean>(true);

  // Metrics & Filtering
  const metrics = useMemo(() => computeInventoryMetrics(activeSpools), [activeSpools]);

  const materialOptions = useMemo(() => {
    const set = new Set<string>();
    activeSpools.forEach((s) => set.add(s.material));
    return Array.from(set).sort();
  }, [activeSpools]);

  const locationOptions = useMemo(() => {
    const set = new Set<string>();
    activeSpools.forEach((s) => set.add(s.location));
    return Array.from(set).sort();
  }, [activeSpools]);

  const [estimate,setEstimate]=useState('');
  const [reserve,setReserve]=useState('');
  const requiredGrams=printRequirement(estimate,reserve);
  const clearPrintFilter=()=>{setEstimate('');setReserve('');};
  const [findRequest,requestFind]=useState(0);
  useLayoutEffect(()=>{
    if(!findRequest)return;
    const input=document.getElementById('inventory-search');
    input?.focus();
    input?.scrollIntoView?.({block:'center'});
  },[findRequest]);
  // Opening a filtered catalogue replaces the previous search, including print limits.
  // Ordinary tab changes leave the current filters intact.
  function openInventory(filters: {
    material?: string;
    location?: string;
    stock?: typeof stockFilter;
    search?: string;
  } = {}) {
    setSelectedMaterial(filters.material ?? 'ALL');
    setSelectedLocation(filters.location ?? 'ALL');
    setStockFilter(filters.stock ?? 'ALL');
    setSearchQuery(filters.search ?? '');
    clearPrintFilter();
    setActiveTab('catalog');
  }

  function findSpool() {
    openInventory();
    requestFind(n => n + 1);
  }

  const filteredSpools = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return activeSpools
      .filter((s) => {
        if (selectedMaterial !== 'ALL' && s.material !== selectedMaterial) return false;
        if (selectedLocation !== 'ALL' && s.location !== selectedLocation) {
          return false;
        }
        if (stockFilter !== 'ALL') {
          const isFinished = s.status === 2 || s.location.trim().toLowerCase() === 'finished' || s.remainingWeightG <= 0;
          const status = getStockStatus(s.remainingWeightG, s.initialWeightG, s.location, s.status);
          if (stockFilter === 'FINISHED' && !isFinished) return false;
          if (stockFilter === 'LOW' && (status === 'healthy' || isFinished)) return false;
          if (stockFilter === 'HEALTHY' && status !== 'healthy') return false;
        }
        return matchesInventory(s,q,requiredGrams,getLoadedP3CToolForSpool(activeP3CMap.slots,s.id));
      })
      .sort((a, b) => {
        let cmp = 0;
        if (sortField === 'remainingWeightG') {
          cmp = a.remainingWeightG - b.remainingWeightG;
        } else {
          cmp = String(a[sortField]).localeCompare(String(b[sortField]), undefined, { numeric: true });
        }
        return sortAsc ? cmp : -cmp;
      });
  }, [activeSpools, searchQuery, selectedMaterial, selectedLocation, stockFilter, sortField, sortAsc,requiredGrams,activeP3CMap]);

  const toggleSort = (field: SortField) => {
    if (sortField === field) {
      setSortAsc(!sortAsc);
    } else {
      setSortField(field);
      setSortAsc(true);
    }
  };

  return {
    searchQuery, setSearchQuery, selectedMaterial, setSelectedMaterial, selectedLocation,
    setSelectedLocation, stockFilter, setStockFilter, sortField, sortAsc, metrics, materialOptions,
    locationOptions, estimate, setEstimate, reserve, setReserve, requiredGrams, clearPrintFilter,
    openInventory, findSpool, filteredSpools, toggleSort
  };
}

export type CatalogueModel = ReturnType<typeof useCatalogue>;
