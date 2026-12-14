import { serverTimestamp } from 'firebase/firestore';
import { P3CSlotMapState } from '../types';

export function buildP3CSlotMapDoc(userId: string, map: P3CSlotMapState) {
  return {
    userId,
    slotT1: map.slots.T1 ?? '',
    slotT2: map.slots.T2 ?? '',
    slotT3: map.slots.T3 ?? '',
    slotT4: map.slots.T4 ?? '',
    slotT5: map.slots.T5 ?? '',
    slotT6: map.slots.T6 ?? '',
    slotT7: map.slots.T7 ?? '',
    slotT8: map.slots.T8 ?? '',
    slotT9: map.slots.T9 ?? '',
    nozzleT1: map.nozzles.T1 ?? '0.4mm Hardened',
    nozzleT2: map.nozzles.T2 ?? '0.4mm Hardened',
    nozzleT3: map.nozzles.T3 ?? '0.4mm Hardened',
    nozzleT4: map.nozzles.T4 ?? '0.4mm Hardened',
    nozzleT5: map.nozzles.T5 ?? '0.4mm Hardened',
    nozzleT6: map.nozzles.T6 ?? '0.4mm Hardened',
    nozzleT7: map.nozzles.T7 ?? '0.4mm Hardened',
    nozzleT8: map.nozzles.T8 ?? '0.4mm (2.85mm)',
    nozzleT9: map.nozzles.T9 ?? '0.4mm Hardened',
    unitStatus: map.unitStatus ?? 'Ready',
    updatedAt: serverTimestamp(),
  };
}
