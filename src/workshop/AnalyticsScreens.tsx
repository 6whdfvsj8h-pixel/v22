import { AnalyticsDashboardView } from '../components/AnalyticsDashboardView';
import { UsageAnalyticsView } from '../components/UsageAnalyticsView';
import { CostsAnalyticsView } from '../components/CostsAnalyticsView';
import type { WorkspaceModel } from './useWorkspace';
import type { PersistenceModel } from './usePersistence';
import type { ConfirmationReviewModel } from './useConfirmationReview';
import type { SpoolActionsModel } from './useSpoolActions';
import type { CatalogueModel } from './useCatalogue';

interface Props {
  workspace: WorkspaceModel;
  persistence: PersistenceModel;
  review: ConfirmationReviewModel;
  spools: SpoolActionsModel;
  catalogue: CatalogueModel;
}

export function AnalyticsScreens({ workspace, persistence, review, spools, catalogue }: Props) {
  const {
    activeTab, usageLog, setEditingSpool, activeSpools, activeP3CMap,
    activeCostConfig, openSpoolForm, openScale
  } = workspace;
  const { handleUpdateBrandMaterialDefault, handleUpdateSpoolPriceOverride } = persistence;
  const {
    requestClearUsageLog, requestResetAllCostOverrides, requestBulkUpdateBrandMaterialDefaults
  } = review;
  const { handleQuickAdjustWeight } = spools;
  const { openInventory, metrics } = catalogue;

  return (
    <>
      {/* Tab Views */}
      {activeTab === 'dashboard' && (
        <AnalyticsDashboardView
          metrics={metrics}
          spools={activeSpools}
          onFilterByMaterial={(material) => openInventory({ material })}
          onFilterByColorSearch={(search) => openInventory({ search })}
          onFilterLowStock={() => openInventory({ stock: 'LOW' })}
          onFilterFinished={() => openInventory({ stock: 'FINISHED' })}
        />
      )}

      {activeTab === 'usage' && (
        <UsageAnalyticsView
          spools={activeSpools}
          slotMapSlots={activeP3CMap.slots}
          usageLog={usageLog}
          costConfig={activeCostConfig}
          onClearUsageLog={requestClearUsageLog}
          onQuickAdjustWeight={handleQuickAdjustWeight}
          onOpenScaleModal={openScale}
          onJumpToCatalogSearch={(search, stock) => openInventory({ search, stock })}
          onJumpToCatalogMaterial={(material) => openInventory({ material })}
          onEditSpool={(spool) => {
            setEditingSpool(spool);
            openSpoolForm();
          }}
        />
      )}

      {activeTab === 'costs' && (
        <CostsAnalyticsView
          spools={activeSpools}
          costConfig={activeCostConfig}
          onUpdateBrandMaterialDefault={handleUpdateBrandMaterialDefault}
          onBulkUpdateBrandMaterialDefaults={requestBulkUpdateBrandMaterialDefaults}
          onUpdateSpoolPriceOverride={handleUpdateSpoolPriceOverride}
          onResetAllCostOverrides={requestResetAllCostOverrides}
          onEditSpool={(spool) => {
            setEditingSpool(spool);
            openSpoolForm();
          }}
        />
      )}
    </>
  );
}
