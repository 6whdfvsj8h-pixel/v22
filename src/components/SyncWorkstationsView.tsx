import React from 'react';
import { WorkstationProfile, SpoolRecord } from '../types';
import { Monitor, Laptop, Cloud, RefreshCw, LogIn, LogOut, CheckCircle2 } from 'lucide-react';

interface SyncWorkstationsViewProps {
  currentDevice: WorkstationProfile;
  onChangeDevice: (device: WorkstationProfile) => void;
  isCloudSynced: boolean;
  userEmail: string | null;
  lastSyncTimestamp: string;
  spools: SpoolRecord[];
  onSignInGoogle: () => Promise<void>;
  onSignOut: () => Promise<void>;
}

export const SyncWorkstationsView: React.FC<SyncWorkstationsViewProps> = ({
  currentDevice,
  onChangeDevice,
  isCloudSynced,
  userEmail,
  lastSyncTimestamp,
  spools,
  onSignInGoogle,
  onSignOut,
}) => {
  const recentUpdates = React.useMemo(() => {
    const getTime = (ts: SpoolRecord['updatedAt'], fallback: SpoolRecord['createdAt']): number => {
      const val = ts || fallback;
      if (!val) return 0;
      if (typeof val === 'object' && val !== null) {
        if ('seconds' in val && typeof (val as { seconds: number }).seconds === 'number') {
          return (val as { seconds: number }).seconds * 1000;
        }
        return 0;
      }
      const d = new Date(val as string | Date | number);
      const t = d.getTime();
      return isNaN(t) ? 0 : t;
    };

    return [...spools]
      .sort((a, b) => {
        const timeA = getTime(a.updatedAt, a.createdAt);
        const timeB = getTime(b.updatedAt, b.createdAt);
        return timeB - timeA;
      })
      .slice(0, 25);
  }, [spools]);

  const formatTimestamp = (ts: SpoolRecord['updatedAt']): string => {
    if (!ts) return '—';
    try {
      let dateObj: Date;
      if (typeof ts === 'object' && ts !== null && 'seconds' in ts) {
        dateObj = new Date((ts as { seconds: number }).seconds * 1000);
      } else {
        dateObj = new Date(ts as string | Date);
      }
      if (isNaN(dateObj.getTime())) return String(ts);
      return dateObj.toLocaleString([], {
        month: 'short',
        day: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
      });
    } catch {
      return String(ts);
    }
  };

  return (
    <div className="space-y-8">
      <div className="pb-4 border-b border-slate-200">
        <h1 className="text-2xl font-bold text-slate-900 tracking-tight">
          Mac Mini M4 & Windows Printer Room Laptop Sync
        </h1>
        <p className="text-sm text-slate-600 mt-1">
          Configure which workstation you are currently operating and manage real-time cloud synchronization between machines.
        </p>
      </div>

      {/* Workstation Selector Cards */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
        <div
          className={`p-6 rounded-xl border transition-all ${
            currentDevice === 'Mac Mini M4 (Desktop)'
              ? 'bg-white border-slate-900 shadow-sm'
              : 'bg-white border-slate-200'
          }`}
        >
          <div className="flex items-start justify-between gap-4">
            <div className="flex items-center gap-3">
              <div className="p-2.5 rounded-lg bg-slate-100 text-slate-900">
                <Monitor className="w-6 h-6" />
              </div>
              <div>
                <h2 className="text-base font-bold text-slate-900">Mac Mini M4 (Desktop)</h2>
                <p className="text-xs text-slate-500">Office / Slicing & CAD Workstation</p>
              </div>
            </div>
            {currentDevice === 'Mac Mini M4 (Desktop)' ? (
              <span className="text-xs font-semibold text-emerald-700 flex items-center gap-1">
                <CheckCircle2 className="w-4 h-4" />
                <span>Active Station</span>
              </span>
            ) : (
              <button
                type="button"
                onClick={() => onChangeDevice('Mac Mini M4 (Desktop)')}
                className="px-3 py-1.5 text-xs font-semibold text-slate-900 bg-slate-100 hover:bg-slate-200 rounded-lg cursor-pointer whitespace-nowrap shrink-0"
              >
                Switch to Mac Mini M4
              </button>
            )}
          </div>
          <p className="mt-4 text-xs text-slate-600 leading-relaxed">
            Ideal for checking available filament colors and remaining gram weights while slicing models in Bambu Studio, PrusaSlicer, or OrcaSlicer, or importing spreadsheet CSV updates.
          </p>
        </div>

        <div
          className={`p-6 rounded-xl border transition-all ${
            currentDevice === 'Windows Laptop (Printer Room)'
              ? 'bg-white border-slate-900 shadow-sm'
              : 'bg-white border-slate-200'
          }`}
        >
          <div className="flex items-start justify-between gap-4">
            <div className="flex items-center gap-3">
              <div className="p-2.5 rounded-lg bg-slate-100 text-slate-900">
                <Laptop className="w-6 h-6" />
              </div>
              <div>
                <h2 className="text-base font-bold text-slate-900">Windows Laptop (Printer Room)</h2>
                <p className="text-xs text-slate-500">Shop Floor / Scale & Rack Station</p>
              </div>
            </div>
            {currentDevice === 'Windows Laptop (Printer Room)' ? (
              <span className="text-xs font-semibold text-emerald-700 flex items-center gap-1">
                <CheckCircle2 className="w-4 h-4" />
                <span>Active Station</span>
              </span>
            ) : (
              <button
                type="button"
                onClick={() => onChangeDevice('Windows Laptop (Printer Room)')}
                className="px-3 py-1.5 text-xs font-semibold text-slate-900 bg-slate-100 hover:bg-slate-200 rounded-lg cursor-pointer whitespace-nowrap shrink-0"
              >
                Switch to Windows Laptop
              </button>
            )}
          </div>
          <p className="mt-4 text-xs text-slate-600 leading-relaxed">
            Keep open next to your digital scale and filament racks in the printer room. Weighing a spool or moving a roll to an AMS slot immediately pushes the update to your Mac Mini M4.
          </p>
        </div>
      </div>

      {/* Recent Workstation Activity Log (Sorted by updatedAt descending) */}
      <div className="bg-white border border-slate-200 rounded-xl p-6">
        <div className="flex items-center justify-between mb-4">
          <h2 className="text-base font-bold text-slate-900 flex items-center gap-2">
            <RefreshCw className="w-4 h-4 text-slate-600" />
            <span>Recent Spool Modifications Across Stations</span>
          </h2>
          <span className="text-xs text-slate-500 font-mono">Showing latest {recentUpdates.length} records</span>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="border-b border-slate-200 text-slate-500">
                <th className="py-2 px-3">Code</th>
                <th className="py-2 px-3">Spool</th>
                <th className="py-2 px-3">Location</th>
                <th className="py-2 px-3 text-right">Remaining</th>
                <th className="py-2 px-3">Modified By Station</th>
                <th className="py-2 px-3">Modified Time</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {recentUpdates.map((s) => (
                <tr key={s.id}>
                  <td className="py-2 px-3 font-mono font-semibold text-slate-900">{s.spoolCode}</td>
                  <td className="py-2 px-3 text-slate-800">
                    {s.brand} {s.material} — {s.colorName}
                  </td>
                  <td className="py-2 px-3 text-slate-600">{s.location}</td>
                  <td className="py-2 px-3 text-right font-mono font-semibold text-slate-900 tabular-nums">
                    {s.remainingWeightG}g
                  </td>
                  <td className="py-2 px-3 text-slate-600 font-medium">{s.lastModifiedByDevice}</td>
                  <td className="py-2 px-3 font-mono text-slate-500 text-[11px]">{formatTimestamp(s.updatedAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      {/* Real-Time Cloud Sync Engine Panel */}
      <div className="bg-white border border-slate-200 rounded-xl p-6 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-4 border-b border-slate-100">
          <div className="flex items-center gap-3">
            <Cloud className="w-5 h-5 text-slate-800" />
            <div>
              <h2 className="text-base font-bold text-slate-900">
                Real-Time Cloud Firestore Synchronization
              </h2>
              <p className="text-xs text-slate-500">
                {isCloudSynced
                  ? `Signed in as ${userEmail} · Sub-second live WebSocket listener active`
                  : 'Sign in with the same Google account on both your Mac Mini M4 and Windows Laptop for live cross-machine sync'}
              </p>
            </div>
          </div>

          <div>
            {isCloudSynced ? (
              <button
                type="button"
                onClick={onSignOut}
                className="px-4 py-2 text-xs font-semibold text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-lg flex items-center gap-2 cursor-pointer whitespace-nowrap shrink-0"
              >
                <LogOut className="w-4 h-4" />
                <span>Sign Out ({userEmail})</span>
              </button>
            ) : (
              <button
                type="button"
                onClick={onSignInGoogle}
                className="px-4 py-2 text-xs font-semibold text-white bg-slate-900 hover:bg-slate-800 rounded-lg flex items-center gap-2 cursor-pointer whitespace-nowrap shrink-0"
              >
                <LogIn className="w-4 h-4" />
                <span>Sign In with Google to Sync Machines</span>
              </button>
            )}
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-4 text-xs text-slate-600">
          <div className="p-3.5 bg-slate-50 rounded-lg border border-slate-200/80">
            <div className="font-semibold text-slate-900 mb-1">1. Open on Both Computers</div>
            <p>
              Bookmark this application URL in Safari/Chrome on your <strong>Mac Mini M4</strong> and Edge/Chrome on your{' '}
              <strong>Windows Printer Room Laptop</strong>.
            </p>
          </div>
          <div className="p-3.5 bg-slate-50 rounded-lg border border-slate-200/80">
            <div className="font-semibold text-slate-900 mb-1">2. Instant Push Updates</div>
            <p>
              Every weight change, location transfer, or CSV import uses Firestore <code className="font-mono">onSnapshot</code> listeners so the other machine updates without refreshing.
            </p>
          </div>
          <div className="p-3.5 bg-slate-50 rounded-lg border border-slate-200/80">
            <div className="font-semibold text-slate-900 mb-1">3. Audit Trail by Machine</div>
            <p>
              Each spool records which station (<strong className="text-slate-800">{currentDevice}</strong>) performed the last weight or location edit. Last activity: <span className="font-mono">{lastSyncTimestamp}</span>.
            </p>
          </div>
        </div>
      </div>
    </div>
  );
};
