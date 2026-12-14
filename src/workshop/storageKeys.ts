import { LOCAL_RESTORE_KEYS } from '../utils/backupRestoreEngine';

// Ordinary writes and restore must always address the same six inventory keys.
export const {
  spools: LOCAL_STORAGE_KEY,
  locations: LOCATIONS_STORAGE_KEY,
  p3cSlotMap: P3C_SLOT_MAP_STORAGE_KEY,
  usageLog: USAGE_LOG_STORAGE_KEY,
  costConfig: COST_CONFIG_STORAGE_KEY,
  spoolCounter: SPOOL_COUNTER_STORAGE_KEY,
} = LOCAL_RESTORE_KEYS;
export const DEVICE_STORAGE_KEY = 'spoolvault_workstation_v1';
