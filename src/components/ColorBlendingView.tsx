import {validHex} from '../utils/swatch';
import {SwatchBook} from './SwatchBook';
import React, { useState, useMemo } from 'react';
import { SpoolRecord } from '../types';
import { findColorBlendRecipes } from '../utils/filamentLogic';
import { BAMBU_OFFICIAL_FILAMENT_COLORS } from '../utils/bambuCatalog';
import { Palette, Sparkles, CheckCircle2, Layers, ArrowRight, BookOpen } from 'lucide-react';

interface ColorBlendingViewProps {
  spools: SpoolRecord[];
  scope:string;
}

export const ColorBlendingView: React.FC<ColorBlendingViewProps> = ({ spools,scope }) => {
  const [targetHex, setTargetHex] = useState<string>('#00AE42'); // Bambu Green default
  const [customHexInput, setCustomHexInput] = useState<string>('#00AE42');
  const [catalogSearch, setCatalogSearch] = useState<string>('');
  const [selectedSeries, setSelectedSeries] = useState<string>('ALL');

  const activeSpools = useMemo(() => {
    return spools.filter((s) => s.remainingWeightG > 0 && s.status === 1 && validHex(s.colorHex));
  }, [spools]);

  const activeSpoolCount = activeSpools.length;

  const [grams,setGrams]=useState('100');
  const [stockOnly,setStockOnly]=useState(false);
  const mass=Number(grams);
  const validMass=Number.isFinite(mass)&&mass>=0.1&&mass<=30000&&Number.isInteger(mass*10);
  const exactInventoryMatch = useMemo(()=>activeSpools.filter(s=>s.colorHex.toUpperCase()===targetHex)
    .sort((a,b)=>b.remainingWeightG-a.remainingWeightG)[0],[activeSpools,targetHex]);
  const recipes = useMemo(() => validMass?findColorBlendRecipes(targetHex,spools,6,mass,stockOnly):[],
    [targetHex,spools,mass,stockOnly,validMass]);

  const filteredCatalogColors = useMemo(() => {
    const q = catalogSearch.trim().toLowerCase();
    return BAMBU_OFFICIAL_FILAMENT_COLORS.filter((c) => {
      const matchSeries = selectedSeries === 'ALL' || c.series === selectedSeries;
      const matchSearch = !q || c.name.toLowerCase().includes(q) || c.series.toLowerCase().includes(q) || c.hex.toLowerCase().includes(q);
      return matchSeries && matchSearch;
    });
  }, [catalogSearch, selectedSeries]);

  const handleApplyColor = (hex: string) => {
    const upper = hex.toUpperCase();
    setTargetHex(upper);
    setCustomHexInput(upper);
  };

  const handleCustomSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (/^#[0-9A-Fa-f]{6}$/.test(customHexInput.trim())) {
      setTargetHex(customHexInput.trim().toUpperCase());
    }
  };

  return (
    <div className="space-y-6 max-w-7xl mx-auto">
      {/* Header Banner */}
      <div className="bg-white border border-slate-200 rounded-2xl p-6 shadow-xs flex flex-col md:flex-row items-start md:items-center justify-between gap-4">
        <div className="flex items-center gap-3.5">
          <div className="w-12 h-12 rounded-xl bg-purple-100 text-purple-700 flex items-center justify-center shrink-0">
            <Palette className="w-6 h-6" />
          </div>
          <div>
            <div className="flex items-center gap-2">
              <h1 className="text-xl font-bold text-slate-900">
                Optical Colour Blending Calculator
              </h1>
              <span className="text-xs font-mono font-semibold text-purple-700 bg-purple-50 px-2 py-0.5 rounded border border-purple-200">
                Official Bambu Catalog Integration
              </span>
            </div>
            <p className="text-sm text-slate-500 mt-0.5">
              Choose a catalogue colour or enter a hex code to compare {activeSpoolCount} active rolls and plan a test print.
            </p>
          </div>
        </div>
      </div>

      {/* Main Grid: Target Selector & Recipes */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        {/* Left Column: Target Selector & Bambu Official Catalog */}
        <div className="space-y-6">
          {/* Current Target Card */}
          <div className="bg-white border border-slate-200 rounded-xl p-5 shadow-xs space-y-4">
            <h2 className="text-sm font-bold text-slate-900 flex items-center gap-2">
              <Sparkles className="w-4 h-4 text-purple-600" />
              <span>Target colour</span>
            </h2>

            <div className="flex items-center gap-4 p-4 bg-slate-50 border border-slate-200 rounded-xl">
              <div
                className="w-14 h-14 rounded-lg border-2 border-white shadow-md shrink-0"
                style={{ backgroundColor: targetHex }}
              />
              <div>
                <div className="text-xs font-mono text-slate-500 uppercase tracking-wide">Target Hex</div>
                <div className="text-lg font-mono font-bold text-slate-900">{targetHex}</div>
              </div>
            </div>

            <form onSubmit={handleCustomSubmit} className="space-y-3">
              <label className="block text-xs font-medium text-slate-700">
                Custom hex code or colour picker
              </label>
              <div className="flex items-center gap-2">
                <input
                  type="color"
                  value={targetHex}
                  onChange={(e) => {
                    setTargetHex(e.target.value.toUpperCase());
                    setCustomHexInput(e.target.value.toUpperCase());
                  }}
                  className="w-10 h-10 rounded border border-slate-300 cursor-pointer p-0.5 bg-white shrink-0"
                  aria-label="Color Picker"
                />
                <input
                  type="text"
                  value={customHexInput}
                  onChange={(e) => setCustomHexInput(e.target.value)}
                  placeholder="#00AE42" aria-label="Target hex code" required pattern="#[0-9a-fA-F]{6}"
                  className="flex-1 px-3 py-2 text-xs font-mono border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-purple-600 uppercase"
                />
                <button
                  type="submit"
                  className="px-4 py-2 text-xs font-semibold text-white bg-purple-700 hover:bg-purple-800 rounded-lg transition-colors cursor-pointer shrink-0"
                >
                  Set Target
                </button>
              </div>
            </form>

            <div className="pt-3 border-t border-slate-100 flex items-center justify-between">
              <div className="text-[11px] text-slate-500">
                Need a specific manufacturer's exact hex?
              </div>
              <a
                href="https://filamentcolors.xyz/library/"
                target="_blank"
                rel="noopener noreferrer"
                className="text-xs font-semibold text-purple-700 hover:text-purple-800 hover:underline flex items-center gap-1 shrink-0"
              >
                <span>FilamentColors.xyz</span>
                <span aria-hidden="true">↗</span>
              </a>
            </div>
          </div>

          {/* Official Bambu Catalog Picker */}
          <div className="bg-white border border-slate-200 rounded-xl p-5 shadow-xs space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-bold text-slate-900 flex items-center gap-2">
                <BookOpen className="w-4 h-4 text-purple-600" />
                <span>Bambu Official Color Catalog</span>
              </h2>
              <span className="text-[10px] font-mono text-slate-400">{filteredCatalogColors.length} colors</span>
            </div>

            <div className="space-y-2.5">
              <input
                type="text"
                value={catalogSearch}
                onChange={(e) => setCatalogSearch(e.target.value)}
                placeholder="Search Bambu colors (e.g. Green, Matte...)"
                className="w-full px-3 py-1.5 text-xs border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-purple-600"
              />

              <div className="flex flex-wrap gap-1 pt-1">
                {['ALL', 'PLA Basic', 'PLA Matte', 'PLA Silk', 'PLA Galaxy', 'PETG HF', 'ABS', 'ASA'].map((series) => (
                  <button
                    key={series}
                    type="button"
                    onClick={() => setSelectedSeries(series)}
                    className={`px-2 py-0.5 text-[10px] font-medium rounded transition-colors cursor-pointer ${
                      selectedSeries === series
                        ? 'bg-purple-700 text-white'
                        : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                    }`}
                  >
                    {series}
                  </button>
                ))}
              </div>
            </div>

            {/* Catalog Color Grid */}
            <div className="max-h-80 overflow-y-auto space-y-1 pr-1 custom-scrollbar">
              {filteredCatalogColors.map((color) => {
                const isSelected = targetHex === color.hex.toUpperCase();
                return (
                  <button
                    key={color.name + color.hex}
                    type="button"
                    onClick={() => handleApplyColor(color.hex)}
                    className={`w-full px-2.5 py-2 rounded-lg border text-left flex items-center justify-between gap-2 transition-all cursor-pointer ${
                      isSelected
                        ? 'bg-purple-50 border-purple-300 ring-1 ring-purple-300 shadow-xs'
                        : 'bg-white border-slate-200 hover:bg-slate-50'
                    }`}
                  >
                    <div className="flex items-center gap-2.5 min-w-0">
                      <span
                        className="w-5 h-5 rounded-full border border-slate-300 shrink-0 shadow-xs"
                        style={{ backgroundColor: color.hex }}
                      />
                      <div className="min-w-0">
                        <div className="text-xs font-medium text-slate-900 truncate">{color.name}</div>
                        <div className="text-[10px] text-slate-400 font-mono">{color.series}</div>
                      </div>
                    </div>
                    <span className="text-[10px] font-mono text-slate-500 shrink-0">{color.hex}</span>
                  </button>
                );
              })}
            </div>
          </div>
        </div>

        {/* Right Column: Exact Inventory Alert & Suggested Recipes */}
        <div className="lg:col-span-2 space-y-6">
          <section className="bg-white border border-slate-200 rounded-xl p-5 space-y-3">
            <div className="flex gap-4 flex-wrap items-center text-sm font-semibold">
              <label>Planned weight (g) <input type="number" min="0.1" max="30000" step="0.1" value={grams} onChange={e=>setGrams(e.target.value)} className="w-28 border border-slate-300 rounded-lg px-3 py-2"/></label>
              <label className="flex gap-2 items-center"><input type="checkbox" checked={stockOnly} onChange={e=>setStockOnly(e.target.checked)}/>Only show sufficient stock</label>
            </div>
            {!validMass&&<p role="alert">Enter 0.1 to 30,000 grams with up to one decimal place.</p>}
            <p className="text-xs text-slate-600">Screen estimates use weighted RGB. Lower scores are closer. Pairs share a material name and filament diameter. Percentages estimate weight shares. Check slicer totals including purge waste and print a swatch to judge colour.</p>
          </section>
          {exactInventoryMatch && (
            <div className="bg-emerald-50 border border-emerald-300 rounded-xl p-4 shadow-xs flex items-center gap-3 text-emerald-900">
              <div className="w-10 h-10 rounded-lg bg-emerald-100 text-emerald-700 flex items-center justify-center shrink-0">
                <CheckCircle2 className="w-5 h-5" />
              </div>
              <div className="flex-1">
                <div className="text-xs font-bold uppercase tracking-wider text-emerald-800 font-mono">Exact hex in inventory</div>
                <div className="text-sm font-medium mt-0.5">
                  The target code matches <strong>#{exactInventoryMatch.spoolCode}</strong> ({exactInventoryMatch.brand} {exactInventoryMatch.material} · {exactInventoryMatch.colorName}), in <strong>{exactInventoryMatch.location}</strong> ({exactInventoryMatch.remainingWeightG}g remaining).
                </div>
              </div>
            </div>
          )}

          <SwatchBook key={scope} scope={scope} spools={spools} target={targetHex} setTarget={handleApplyColor}/>
          {/* Recipes Card */}
          <div className="bg-white border border-slate-200 rounded-xl p-5 shadow-xs space-y-4">
            <div className="flex items-center justify-between pb-3 border-b border-slate-100">
              <h2 className="text-sm font-bold text-slate-900 flex items-center gap-2">
                <Layers className="w-4 h-4 text-purple-600" />
                <span>Screen estimates ({recipes.length})</span>
              </h2>
              <span className="text-xs text-slate-500 font-mono">Closest first</span>
            </div>

            {recipes.length === 0 ? (
              <div className="text-center py-12 text-slate-400 text-xs">
                {!validMass?'Check the planned weight.':activeSpoolCount&&stockOnly?'No suggested combination has enough filament.':'No usable active rolls found.'}
              </div>
            ) : (
              <div className="space-y-3">
                {recipes.map((recipe, idx) => {
                  const enough=recipe.components.every(c=>c.spool.remainingWeightG>=c.weightGrams);
                  const matchQuality=enough?'In stock':'Short of filament';
                  const qualityColor=enough?'text-emerald-800 bg-emerald-50 border-emerald-200':'text-amber-900 bg-amber-50 border-amber-200';
                  return (
                    <div
                      key={idx}
                      className="p-4 bg-slate-50/80 border border-slate-200 rounded-xl hover:bg-slate-50 transition-colors flex flex-col sm:flex-row sm:items-center justify-between gap-4"
                    >
                      <div className="flex items-center gap-3.5">
                        <div className="flex items-center gap-1.5 shrink-0">
                          {recipe.components.map((comp, cIdx) => (
                            <div key={cIdx} className="text-center">
                              <div
                                className="w-10 h-10 rounded-lg border border-slate-300 shadow-xs flex items-center justify-center text-[10px] font-mono font-bold text-white drop-shadow-xs"
                                style={{
                                  backgroundColor: comp.spool.colorHex,
                                  color: comp.spool.colorHex.toLowerCase() === '#f8fafc' || comp.spool.colorHex.toLowerCase() === '#ffffff' ? '#0f172a' : '#ffffff',
                                }}
                              >
                                {comp.percentage}%
                              </div>
                              <div className="text-[10px] font-mono text-slate-500 mt-0.5 truncate max-w-[48px]">
                                #{comp.spool.spoolCode}
                              </div>
                            </div>
                          ))}
                        </div>

                        <div className="flex items-center text-slate-400">
                          <ArrowRight className="w-4 h-4 shrink-0" />
                        </div>

                        <div>
                          <div className="flex items-center gap-2">
                            <span
                              className="w-4 h-4 rounded-full border border-slate-300 shrink-0"
                              style={{ backgroundColor: recipe.achievedHex }}
                            />
                            <span className="text-xs font-bold text-slate-900 font-mono">
                              {recipe.achievedHex}
                            </span>
                            <span className={`text-[10px] font-mono font-semibold px-2 py-0.5 rounded border ${qualityColor}`}>
                              {matchQuality}
                            </span>
                          </div>
                          <div className="text-xs text-slate-600 mt-1">
                            {recipe.components.length === 1 ? (
                              <span>
                                Single roll <strong>#{recipe.components[0].spool.spoolCode}</strong> ({recipe.components[0].spool.brand} {recipe.components[0].spool.material} · {recipe.components[0].spool.colorName}) located at <strong>{recipe.components[0].spool.location}</strong>.
                              </span>
                            ) : (
                              <span>
                                Trial mix of{' '}
                                {recipe.components.map((c, i) => (
                                  <strong key={i}>
                                    {c.percentage}% #{c.spool.spoolCode} ({c.spool.colorName}){i < recipe.components.length - 1 ? ' + ' : ''}
                                  </strong>
                                ))}.
                              </span>
                            )}
                          </div>
                          {recipe.components.map(({spool,weightGrams})=><div key={spool.id} className="text-xs font-mono text-slate-700">
                            {spool.spoolCode} · {weightGrams}g needed / {spool.remainingWeightG}g left
                            {weightGrams>spool.remainingWeightG&&<strong className="text-amber-800"> · {Number((weightGrams-spool.remainingWeightG).toFixed(3))}g short</strong>}
                          </div>)}
                        </div>
                      </div>

                      <div className="text-right shrink-0">
                        <div className="text-[10px] font-mono text-slate-400 uppercase tracking-wider">RGB score</div>
                        <div className="text-xs font-mono font-semibold text-slate-700">
                          {Math.round(recipe.rgbScore * 10) / 10}
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
