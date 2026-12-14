export interface SpoolRecord {
  id: string;
  userId: string;
  spoolCode: string;
  brand: string;
  material: string;
  colorName: string;
  colorHex: string;
  location: string;
  status: number;
  remainingWeightG: number;
  initialWeightG: number;
  emptySpoolWeightG: number;
  diameterMm: number;
  nozzleTempC: string;
  bedTempC: string;
  notes: string;
  lastModifiedByDevice: string;
  createdAt: string | Date | { seconds: number; nanoseconds: number };
  updatedAt: string | Date | { seconds: number; nanoseconds: number };
  lastDriedDate?: string | null;
  enteredDate?: string | null;
  finishedDate?: string | null;
}

export type SpoolInput = Omit<SpoolRecord, 'id' | 'userId' | 'createdAt' | 'updatedAt'>;

export type WorkstationProfile = 'Mac Mini M4 (Desktop)' | 'Windows Laptop (Printer Room)';

export type StockStatus = 'healthy' | 'low' | 'critical' | 'empty';

export interface StorageLocationConfig {
  id: string;
  userId?: string;
  name: string;
  category: 'hardware' | 'shelf';
  subtitle: string;
  slotCount: number;
  createdAt?: string;
  updatedAt?: string;
}

export interface MaterialStatItem {
  material: string;
  spoolCount: number;
  remainingGrams: number;
  initialGrams: number;
  averageRemainingGrams: number;
  percentageOfRolls: number;
}

export interface ColorStatItem {
  colorGroup: string;
  colorHex: string;
  spoolCount: number;
  remainingGrams: number;
  percentageOfRolls: number;
}

export type H2SSlotId = 'A1' | 'A2' | 'A3' | 'A4' | 'B1' | 'B2' | 'B3' | 'B4' | 'HT-1';

export type H2SUnitStatus = 'Ready' | 'Drying';

export interface H2SSlotMapState {
  slots: Record<H2SSlotId, string | null>;
  unitStatus: {
    unitA: H2SUnitStatus;
    unitB: H2SUnitStatus;
    unitHT: H2SUnitStatus;
  };
}

export type PrinterProfile = 'h2s' | 'h3c';

export type P3CToolId = 'T1' | 'T2' | 'T3' | 'T4' | 'T5' | 'T6' | 'T7' | 'T8' | 'T9';

export type P3CNozzleSize =
  | '0.4mm Hardened'
  | '0.2mm Hardened'
  | '0.6mm Hardened'
  | '0.8mm Hardened'
  | '0.4mm (2.85mm)';

export interface P3CSlotMapState {
  slots: Record<P3CToolId, string | null>;
  nozzles: Record<P3CToolId, P3CNozzleSize>;
  unitStatus: 'Ready' | 'Drying';
}

export interface InventoryMetrics {
  totalSpools: number;
  activeSpools: number;
  totalRemainingKg: number;
  totalCapacityKg: number;
  averageRemainingWeightG: number;
  lowStockCount: number;
  emptyCount: number;
  uniqueMaterials: number;
  uniqueLocations: number;
  materialBreakdown: MaterialStatItem[];
  colorBreakdown: ColorStatItem[];
  locationBreakdown: {
    location: string;
    spoolCount: number;
    remainingGrams: number;
  }[];
}

export type UsageScopeFilter = 'ALL' | 'ACTIVE' | 'FINISHED';

export interface UsageLogEntry {
  id: string;
  spoolId: string;
  spoolCode: string;
  brand: string;
  material: string;
  colorName: string;
  colorHex: string;
  gramsUsed: number;
  remainingAfterG: number;
  source: 'Quick Deduct' | 'Scale Tare' | 'Slot Unload' | 'Spool Edit';
  timestamp: string;
  device?: string;
}

export interface BrandUsageStatItem {
  brand: string;
  totalRolls: number;
  activeRolls: number;
  finishedRolls: number;
  consumedGrams: number;
  remainingGrams: number;
  initialGrams: number;
  consumptionRatePct: number;
}

export interface ColorUsageStatItem {
  colorKey: string;
  colorName: string;
  colorGroup: string;
  colorHex: string;
  materials: string[];
  totalRolls: number;
  activeRolls: number;
  finishedRolls: number;
  consumedGrams: number;
  remainingGrams: number;
}

export interface LowStockWatchItem {
  spool: SpoolRecord;
  status: 'low' | 'critical';
  backupCount: number;
  backupLocations: string[];
  totalBackupGrams: number;
}

export interface UsageAnalyticsMetrics {
  totalSpoolsInScope: number;
  activeRollsInScope: number;
  finishedRollsInScope: number;
  totalConsumedGrams: number;
  totalConsumedKg: number;
  totalRemainingGrams: number;
  totalRemainingKg: number;
  overallConsumptionPct: number;
  mostUsedBrand: BrandUsageStatItem | null;
  mostUsedColor: ColorUsageStatItem | null;
  brandUsageBreakdown: BrandUsageStatItem[];
  colorShadeUsageBreakdown: ColorUsageStatItem[];
  colorFamilyUsageBreakdown: ColorUsageStatItem[];
  lowStockWatchList: LowStockWatchItem[];
  reorderNeededCount: number;
}

export interface CostConfigState {
  brandMaterialDefaults: Record<string, number>;
  spoolPriceOverrides: Record<string, number>;
}

export interface BrandMaterialCostRow {
  key: string;
  brand: string;
  material: string;
  defaultPriceGbp: number;
  builtInDefaultGbp: number;
  isModifiedDefault: boolean;
  totalRolls: number;
  activeRolls: number;
  finishedRolls: number;
  customOverrideRolls: number;
  costPerKgGbp: number;
  totalInitialValueGbp: number;
  totalCurrentValueGbp: number;
  totalConsumedValueGbp: number;
}

export interface SpoolValuationItem {
  spool: SpoolRecord;
  isActive: boolean;
  brandMaterialKey: string;
  defaultPriceGbp: number;
  effectivePriceGbp: number;
  hasCustomOverride: boolean;
  discountDeltaGbp: number;
  proportionRemaining: number;
  initialValueGbp: number;
  currentValueGbp: number;
  consumedValueGbp: number;
  costPerKgGbp: number;
  costPer100gGbp: number;
}

export interface LocationValuationItem {
  locationGroup: string;
  spoolCount: number;
  activeSpools: number;
  initialValueGbp: number;
  currentValueGbp: number;
  consumedValueGbp: number;
}

export interface CostAnalyticsMetrics {
  totalSpoolsInScope: number;
  activeRollsInScope: number;
  finishedRollsInScope: number;
  totalInitialSpendGbp: number;
  totalCurrentValueGbp: number;
  totalConsumedValueGbp: number;
  remainingValuePct: number;
  averageRollPriceGbp: number;
  averageCostPerKgGbp: number;
  averageCostPer100gGbp: number;
  customOverrideCount: number;
  totalDiscountSavingsGbp: number;
  brandMaterialTable: BrandMaterialCostRow[];
  spoolValuations: SpoolValuationItem[];
  locationValuations: LocationValuationItem[];
}

export interface SpoolCounterSettings {
  highestSpoolNumber: number;
  archiveSheetId: string;
  archiveSheetName: string;
  archiveSheetTab: string;
}

export interface SpoolLifespanItem {
  spoolId: string;
  spoolCode: string;
  brand: string;
  material: string;
  colorName: string;
  colorHex: string;
  enteredDate: string;
  finishedDate: string;
  daysLasted: number;
  consumedGrams: number;
  burnRateGPerDay: number;
  status: number;
  spool: SpoolRecord;
}

export interface MaterialLifespanStat {
  material: string;
  finishedRollsCount: number;
  totalDaysLasted: number;
  averageDaysLasted: number;
  totalConsumedGrams: number;
  burnRateGPerDay: number;
}

export interface ColorLifespanStat {
  colorKey: string;
  colorName: string;
  colorHex: string;
  colorGroup: string;
  finishedRollsCount: number;
  averageDaysLasted: number;
  burnRateGPerDay: number;
}

export interface LifespanAnalyticsMetrics {
  totalFinishedRolls: number;
  rollsWithLifespanData: number;
  averageDaysPerRoll: number;
  averageBurnRateGPerDay: number;
  fastestMaterial: MaterialLifespanStat | null;
  fastestColor: ColorLifespanStat | null;
  materialRankings: MaterialLifespanStat[];
  colorRankings: ColorLifespanStat[];
  completedRollsLedger: SpoolLifespanItem[];
}

export interface ReorderListItem {
  itemKey: string;
  brand: string;
  material: string;
  colorName: string;
  colorHex: string;
  urgency: 'out_of_stock' | 'low_stock';
  activeRollsCount: number;
  finishedRollsCount: number;
  lowestRemainingGrams: number;
  healthyBackupCount: number;
  matchingSpoolCodes: string[];
  triggerReason: string;
  defaultQuantity: number;
  unitPriceGbp: number;
  typicalDaysPerRoll?: number | null;
}

export interface ReorderListMetrics {
  totalItems: number;
  outOfStockCount: number;
  lowStockCount: number;
  totalEstimatedCostGbp: number;
  items: ReorderListItem[];
}

// ---------------------------------------------------------------------------
// Priority 1: Complete Backup & Restoration System Types
// ---------------------------------------------------------------------------

export const SPOOLVAULT_BACKUP_FORMAT_V1 = 'spoolvault_backup_v1';
export const SPOOLVAULT_APP_VERSION = '1.5.0';

export interface BackupSharedScope {
  description: string;
  recordCounts: {
    spools: number;
    locations: number;
    hasSlotMap: boolean;
    hasCounter: boolean;
  };
  data: {
    spools: SpoolRecord[];
    locations: StorageLocationConfig[];
    p3cSlotMap: P3CSlotMapState;
    spoolCounter: SpoolCounterSettings;
  };
}

export interface BackupWorkstationScope {
  description: string;
  workstation: WorkstationProfile;
  recordCounts: {
    usageLogEntries: number;
    brandMaterialPricingRules: number;
    spoolOverridesCount: number;
  };
  data: {
    usageLog: UsageLogEntry[];
    costConfig: CostConfigState;
  };
}

export interface SpoolVaultBackupV1 {
  backupFormat: typeof SPOOLVAULT_BACKUP_FORMAT_V1;
  appVersion: string;
  timestamp: string;
  sourceWorkstation: WorkstationProfile;
  summary: {
    totalSpools: number;
    activeSpools: number;
    finishedSpools: number;
    totalLocations: number;
    totalUsageLogEntries: number;
    highestSpoolNumber: number;
  };
  sharedScope: BackupSharedScope;
  workstationScope: BackupWorkstationScope;
}

export type CorrectionType =
  | 'duplicate_code'
  | 'duplicate_id'
  | 'missing_location'
  | 'conflicting_slot'
  | 'orphaned_slot_ref'
  | 'negative_weight'
  | 'invalid_color_hex';

export interface ProposedCorrection {
  id: string;
  type: CorrectionType;
  title: string;
  description: string;
  affectedRecord: string;
  proposedAction: string;
  approved: boolean;
  resolutionData?: {
    spoolId?: string;
    spoolCode?: string;
    newCode?: string;
    locationName?: string;
    toolId?: P3CToolId;
  };
}

export interface BackupValidationResult {
  isValid: boolean;
  fatalErrors: string[];
  warnings: string[];
  proposedCorrections: ProposedCorrection[];
  parsedBackup: SpoolVaultBackupV1 | null;
}

export interface RestoreDiffSummary {
  existingSpoolCount: number;
  incomingSpoolCount: number;
  activeIncomingCount: number;
  finishedIncomingCount: number;
  existingLocationCount: number;
  incomingLocationCount: number;
  existingUsageLogCount: number;
  incomingUsageLogCount: number;
  spoolsToAdd: number;
  spoolsToUpdate: number;
  spoolsToDelete: number;
  locationsToAdd: number;
  locationsToUpdate: number;
  locationsToDelete: number;
  projectedHighestSpoolNumber: number;
  hasPricingChanges: boolean;
  hasSlotMapChanges: boolean;
  concurrentConflicts: Array<{
    spoolCode: string;
    spoolId: string;
    liveUpdatedAt: string;
    backupUpdatedAt: string;
  }>;
}

export type RestoreExecutionStatus =
  | 'idle'
  | 'securing_safety_backup'
  | 'safety_verified'
  | 'staging_records'
  | 'verifying_staged'
  | 'atomic_activating'
  | 'verifying_activation'
  | 'activation_status_unknown'
  | 'finalizing_cleanup'
  | 'completed'
  | 'completed_cleanup_pending'
  | 'aborted_concurrent_edit'
  | 'aborted_journal_persistence_failed'
  | 'blocked_cloud_safety_lock'
  | 'failed_rolled_back'
  | 'failed_rollback_incomplete';

export interface RestoreJournal {
  sessionId: string;
  target: 'local' | 'cloud';
  userId?: string;
  mode: 'replace' | 'merge';
  timestamp: string;
  status: RestoreExecutionStatus;
  activeSessionId: string;
  previousSessionId: string;
  stagedDocIds: string[];
  stagedLocationIds?: string[];
  preExistingDocIds: string[];
  preExistingLocationIds?: string[];
  preRestoreCounter: number;
  safetyCheckpointId: string;
  safetyBackupHash: string;
  expectedDatasetRevision?: number;
  expectedDatasetFingerprint?: string;
  preRestoreKeyChecksums?: Record<string, string | null>;
  targetKeyChecksums?: Record<string, string | null>;
  rollbackVerified?: boolean;
  unrestoredKeys?: string[];
  errorMessage?: string;
}
