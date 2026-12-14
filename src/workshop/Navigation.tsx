import { Plus, Sparkles } from 'lucide-react';
import type { WorkspaceModel } from './useWorkspace';
import type { CatalogueModel } from './useCatalogue';

const sections = [
  ['dashboard', 'Dashboard'],
  ['catalog', 'Inventory'],
  ['usage', 'Usage'],
  ['costs', 'Costs'],
  ['locations', 'Locations'],
  ['blending', 'Color Blending'],
  ['sync', 'Sync Stations'],
] as const;

interface Props {
  workspace: WorkspaceModel;
  catalogue: CatalogueModel;
}

export function Navigation({ workspace, catalogue }: Props) {
  const { activeTab, setActiveTab, setEditingSpool, openSpoolForm } = workspace;
  const { findSpool } = catalogue;

  return (
    <>
      <a href="#main-content" className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-50 bg-white text-slate-900 focus:p-3">Skip to main content</a>
      <header className="sv-header flex flex-wrap items-center justify-between gap-2 px-4 py-2 bg-white border-b border-slate-200 lg:sticky top-0 z-30">
        <a
          href="#catalog"
          onClick={(e) => {
            e.preventDefault();
            setActiveTab('catalog');
          }}
          className="text-lg font-bold tracking-tight text-slate-900 whitespace-nowrap shrink-0 font-display"
        >
          SpoolVault
        </a>

        <nav aria-label="Main navigation" className="order-last w-full xl:w-auto xl:order-none flex flex-wrap items-center justify-center gap-x-4 text-sm font-medium text-slate-700">
          {sections.map(([tab, label]) => (
            <button
              key={tab}
              type="button"
              aria-current={activeTab === tab ? 'page' : undefined}
              onClick={() => setActiveTab(tab)}
              className={`hover:text-slate-900 transition-colors whitespace-nowrap shrink-0 cursor-pointer py-1 flex items-center gap-1 ${
                activeTab === tab ? 'text-slate-900 font-semibold underline underline-offset-8 decoration-2' : ''
              }`}
            >
              {tab === 'blending' && <Sparkles aria-hidden="true" className="w-3.5 h-3.5 text-purple-600" />}
              {label}
            </button>
          ))}
        </nav>

        <div className="flex items-center gap-2 shrink-0">
          <button type="button" onClick={findSpool} title="Clear filters and search all spools" className="rounded-lg border border-slate-300 bg-white px-3 text-sm font-semibold">Find spool</button>
          <button
            type="button"
            onClick={() => {
              setEditingSpool(null);
              openSpoolForm();
            }}
            className="px-4 py-2 text-xs font-semibold text-white bg-slate-900 rounded-lg hover:bg-slate-800 transition-colors whitespace-nowrap shrink-0 flex items-center gap-1.5 cursor-pointer"
          >
            <Plus className="w-4 h-4" />
            <span>Add Spool</span>
          </button>
        </div>
      </header>
    </>
  );
}
