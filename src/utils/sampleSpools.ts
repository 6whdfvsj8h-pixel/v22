import { SpoolInput } from '../types';
import { sanitizeSpoolInput } from './filamentLogic';

interface RawPreset {
  brand: string;
  material: string;
  colorName: string;
  colorHex: string;
  location: string;
  remainingWeightG: number;
  initialWeightG?: number;
  emptySpoolWeightG?: number;
  notes?: string;
}

const RAW_100_ROLLS: RawPreset[] = [
  // AMS1 (four slots)
  { brand: 'Bambu Labs', material: 'PLA', colorName: 'Jade White', colorHex: '#F8FAFC', location: 'AMS1 - Slot 1', remainingWeightG: 740, emptySpoolWeightG: 250, notes: 'Loaded in AMS1 Slot 1' },
  { brand: 'Bambu Labs', material: 'PLA Matte', colorName: 'Charcoal Black', colorHex: '#27272A', location: 'AMS1 - Slot 2', remainingWeightG: 415, emptySpoolWeightG: 250, notes: 'Primary prototyping matte' },
  { brand: 'Bambu Labs', material: 'PLA', colorName: 'Bambu Green', colorHex: '#16A34A', location: 'AMS1 - Slot 3', remainingWeightG: 890, emptySpoolWeightG: 250, notes: 'Calibrated K=0.020' },
  { brand: 'Bambu Labs', material: 'PETG', colorName: 'Translucent Clear', colorHex: '#CBD5E1', location: 'AMS1 - Slot 4', remainingWeightG: 620, emptySpoolWeightG: 250, notes: 'Support interface / functional' },

  // AMS2 (four slots)
  { brand: 'Prusament', material: 'PETG', colorName: 'Prusa Orange', colorHex: '#EA580C', location: 'AMS2 - Slot 1', remainingWeightG: 530, emptySpoolWeightG: 200, notes: 'Printer room replacement parts' },
  { brand: 'Prusament', material: 'PLA', colorName: 'Galaxy Black', colorHex: '#18181B', location: 'AMS2 - Slot 2', remainingWeightG: 185, emptySpoolWeightG: 200, notes: 'Low stock - reorder soon' },
  { brand: 'Bambu Labs', material: 'PLA Matte', colorName: 'Marine Blue', colorHex: '#2563EB', location: 'AMS2 - Slot 3', remainingWeightG: 660, emptySpoolWeightG: 250, notes: 'Shop organizers' },
  { brand: 'Bambu Labs', material: 'PLA Matte', colorName: 'Mandarin Orange', colorHex: '#EA580C', location: 'AMS2 - Slot 4', remainingWeightG: 920, emptySpoolWeightG: 250, notes: 'Tool holders' },

  // AMS HT (1 slot)
  { brand: 'Bambu Labs', material: 'PA-CF (Nylon)', colorName: 'Carbon Black', colorHex: '#1E293B', location: 'AMS HT', remainingWeightG: 310, emptySpoolWeightG: 250, notes: 'High-temp AMS HT slot, hardened 0.6mm nozzle' },

  // SUNLU S4 Drier (four slots)
  { brand: 'Polymaker', material: 'ASA', colorName: 'Polylite Jet Black', colorHex: '#18181B', location: 'SUNLU S4 Drier - Slot 1', remainingWeightG: 810, emptySpoolWeightG: 140, notes: 'Active drying at 65C' },
  { brand: 'Polymaker', material: 'ASA', colorName: 'Polylite Warm Red', colorHex: '#DC2626', location: 'SUNLU S4 Drier - Slot 2', remainingWeightG: 470, emptySpoolWeightG: 140, notes: 'Voron accent pieces' },
  { brand: 'Overture', material: 'TPU 95A', colorName: 'High Speed Black', colorHex: '#27272A', location: 'SUNLU S4 Drier - Slot 3', remainingWeightG: 685, emptySpoolWeightG: 155, notes: 'Direct feed from S4 drier' },
  { brand: 'Bambu Labs', material: 'PVA (Support)', colorName: 'Natural Soluble', colorHex: '#FEF9C3', location: 'SUNLU S4 Drier - Slot 4', remainingWeightG: 420, initialWeightG: 500, emptySpoolWeightG: 250, notes: 'Water soluble support - keep dry' },

  // Printer Shelf (18 rolls)
  { brand: 'Bambu Labs', material: 'PLA Matte', colorName: 'Ivory White', colorHex: '#FEFCE8', location: 'Printer Shelf', remainingWeightG: 1000, emptySpoolWeightG: 250, notes: 'Ready next to printer' },
  { brand: 'Bambu Labs', material: 'PLA Matte', colorName: 'Ivory White', colorHex: '#FEFCE8', location: 'Printer Shelf', remainingWeightG: 340, emptySpoolWeightG: 250, notes: 'Architectural models' },
  { brand: 'Bambu Labs', material: 'PLA Matte', colorName: 'Ash Gray', colorHex: '#71717A', location: 'Printer Shelf', remainingWeightG: 790, emptySpoolWeightG: 250, notes: 'Gridfinity bins batch' },
  { brand: 'Bambu Labs', material: 'PLA Matte', colorName: 'Scarlet Red', colorHex: '#EF4444', location: 'Printer Shelf', remainingWeightG: 140, emptySpoolWeightG: 250, notes: 'Running low' },
  { brand: 'Bambu Labs', material: 'PLA Matte', colorName: 'Grass Green', colorHex: '#16A34A', location: 'Printer Shelf', remainingWeightG: 840, emptySpoolWeightG: 250, notes: '' },
  { brand: 'Bambu Labs', material: 'PLA Matte', colorName: 'Lemon Yellow', colorHex: '#EAB308', location: 'Printer Shelf', remainingWeightG: 510, emptySpoolWeightG: 250, notes: 'Warning labels & clips' },
  { brand: 'Bambu Labs', material: 'PLA Matte', colorName: 'Sakura Pink', colorHex: '#F472B6', location: 'Printer Shelf', remainingWeightG: 735, emptySpoolWeightG: 250, notes: '' },
  { brand: 'Bambu Labs', material: 'PLA Matte', colorName: 'Lilac Purple', colorHex: '#A855F7', location: 'Printer Shelf', remainingWeightG: 890, emptySpoolWeightG: 250, notes: '' },
  { brand: 'Bambu Labs', material: 'PLA Matte', colorName: 'Latte Brown', colorHex: '#A16207', location: 'Printer Shelf', remainingWeightG: 445, emptySpoolWeightG: 250, notes: 'Terrain bases' },
  { brand: 'Bambu Labs', material: 'PLA Matte', colorName: 'Dark Chocolate', colorHex: '#78350F', location: 'Printer Shelf', remainingWeightG: 610, emptySpoolWeightG: 250, notes: '' },
  { brand: 'Bambu Labs', material: 'PLA-CF', colorName: 'Carbon Lava Gray', colorHex: '#334155', location: 'Printer Shelf', remainingWeightG: 760, emptySpoolWeightG: 250, notes: 'Stiff matte finish, 0.4mm hardened' },
  { brand: 'Bambu Labs', material: 'PLA-CF', colorName: 'Carbon Burgundy Red', colorHex: '#991B1B', location: 'Printer Shelf', remainingWeightG: 540, emptySpoolWeightG: 250, notes: 'Jigs and fixtures' },
  { brand: 'Bambu Labs', material: 'PLA-CF', colorName: 'Carbon Matcha Green', colorHex: '#15803D', location: 'Printer Shelf', remainingWeightG: 680, emptySpoolWeightG: 250, notes: '' },
  { brand: 'Bambu Labs', material: 'PETG-CF', colorName: 'Carbon Black', colorHex: '#1E293B', location: 'Printer Shelf', remainingWeightG: 880, emptySpoolWeightG: 250, notes: 'Structural brackets' },
  { brand: 'Bambu Labs', material: 'PETG-CF', colorName: 'Titan Gray', colorHex: '#475569', location: 'Printer Shelf', remainingWeightG: 530, emptySpoolWeightG: 250, notes: '' },
  { brand: 'Bambu Labs', material: 'PLA', colorName: 'Cyan Tough', colorHex: '#06B6D4', location: 'Printer Shelf', remainingWeightG: 460, emptySpoolWeightG: 250, notes: 'Quick swap roll' },
  { brand: 'Bambu Labs', material: 'PETG', colorName: 'Translucent Teal', colorHex: '#0D9488', location: 'Printer Shelf', remainingWeightG: 770, emptySpoolWeightG: 250, notes: 'Lamp shades' },
  { brand: 'Prusament', material: 'PLA', colorName: 'Jet Black', colorHex: '#18181B', location: 'Printer Shelf', remainingWeightG: 895, emptySpoolWeightG: 200, notes: 'Ready for next batch' },

  // Long Shelf (30 rolls)
  { brand: 'eSUN', material: 'PLA+', colorName: 'Fire Engine Red', colorHex: '#DC2626', location: 'Long Shelf', remainingWeightG: 775, emptySpoolWeightG: 165, notes: 'Cardboard spool with rim adapter' },
  { brand: 'eSUN', material: 'PLA+', colorName: 'Cold White', colorHex: '#F8FAFC', location: 'Long Shelf', remainingWeightG: 1000, emptySpoolWeightG: 165, notes: 'Unopened backup' },
  { brand: 'eSUN', material: 'PLA+', colorName: 'Cold White', colorHex: '#F8FAFC', location: 'Long Shelf', remainingWeightG: 220, emptySpoolWeightG: 165, notes: 'Lithophane grade' },
  { brand: 'eSUN', material: 'PLA+', colorName: 'Solid Black', colorHex: '#18181B', location: 'Long Shelf', remainingWeightG: 950, emptySpoolWeightG: 165, notes: 'Bulk draft filament' },
  { brand: 'eSUN', material: 'PLA+', colorName: 'Solid Black', colorHex: '#18181B', location: 'Long Shelf', remainingWeightG: 85, emptySpoolWeightG: 165, notes: 'Almost empty - small clips only' },
  { brand: 'eSUN', material: 'PLA+', colorName: 'Silver Grey', colorHex: '#94A3B8', location: 'Long Shelf', remainingWeightG: 640, emptySpoolWeightG: 165, notes: '' },
  { brand: 'eSUN', material: 'PLA+', colorName: 'Bone White', colorHex: '#F5F5DC', location: 'Long Shelf', remainingWeightG: 525, emptySpoolWeightG: 165, notes: 'Fossil & skull prints' },
  { brand: 'eSUN', material: 'PLA+', colorName: 'Olive Green', colorHex: '#4D7C0F', location: 'Long Shelf', remainingWeightG: 810, emptySpoolWeightG: 165, notes: 'Field cases' },
  { brand: 'Polymaker', material: 'PLA Silk', colorName: 'Dual Gold Silver', colorHex: '#CA8A04', location: 'Long Shelf', remainingWeightG: 690, emptySpoolWeightG: 140, notes: 'Slow outer wall 50mm/s' },
  { brand: 'Polymaker', material: 'PLA Silk', colorName: 'Silk Copper', colorHex: '#B45309', location: 'Long Shelf', remainingWeightG: 430, emptySpoolWeightG: 140, notes: 'Metallic trophies' },
  { brand: 'Polymaker', material: 'PLA Silk', colorName: 'Silk Bronze', colorHex: '#92400E', location: 'Long Shelf', remainingWeightG: 870, emptySpoolWeightG: 140, notes: '' },
  { brand: 'Bambu Labs', material: 'PLA Silk', colorName: 'Silk Royal Blue', colorHex: '#1D4ED8', location: 'Long Shelf', remainingWeightG: 560, emptySpoolWeightG: 250, notes: '' },
  { brand: 'Prusament', material: 'PLA', colorName: 'Prusa Galaxy Silver', colorHex: '#A1A1AA', location: 'Long Shelf', remainingWeightG: 715, emptySpoolWeightG: 200, notes: '+/- 0.02mm tolerance' },
  { brand: 'Prusament', material: 'PLA', colorName: 'Royal Blue', colorHex: '#1E40AF', location: 'Long Shelf', remainingWeightG: 830, emptySpoolWeightG: 200, notes: '' },
  { brand: 'Prusament', material: 'PLA', colorName: 'Pineapple Yellow', colorHex: '#FACC15', location: 'Long Shelf', remainingWeightG: 620, emptySpoolWeightG: 200, notes: '' },
  { brand: 'Prusament', material: 'PLA', colorName: 'Mystic Green', colorHex: '#14532D', location: 'Long Shelf', remainingWeightG: 390, emptySpoolWeightG: 200, notes: 'Color-shift chameleon finish' },
  { brand: 'Prusament', material: 'PLA', colorName: 'Mystic Brown', colorHex: '#78350F', location: 'Long Shelf', remainingWeightG: 480, emptySpoolWeightG: 200, notes: '' },
  { brand: 'Prusament', material: 'PLA', colorName: 'Lipstick Red', colorHex: '#DC2626', location: 'Long Shelf', remainingWeightG: 910, emptySpoolWeightG: 200, notes: '' },
  { brand: 'Prusament', material: 'PLA', colorName: 'Azure Blue', colorHex: '#0284C7', location: 'Long Shelf', remainingWeightG: 195, emptySpoolWeightG: 200, notes: 'Low stock alert' },
  { brand: 'Hatchbox', material: 'PLA', colorName: 'Timber Wood Fill', colorHex: '#A16207', location: 'Long Shelf', remainingWeightG: 410, emptySpoolWeightG: 220, notes: 'Use 0.6mm nozzle to prevent clogs' },
  { brand: 'Hatchbox', material: 'PLA', colorName: 'Cool Mint', colorHex: '#34D399', location: 'Long Shelf', remainingWeightG: 795, emptySpoolWeightG: 220, notes: '' },
  { brand: 'Bambu Labs', material: 'PETG', colorName: 'HF Black', colorHex: '#18181B', location: 'Long Shelf', remainingWeightG: 1000, emptySpoolWeightG: 250, notes: 'High flow PETG - sealed' },
  { brand: 'Bambu Labs', material: 'PETG', colorName: 'HF Black', colorHex: '#18181B', location: 'Long Shelf', remainingWeightG: 615, emptySpoolWeightG: 250, notes: 'Multiboard wall tiles' },
  { brand: 'Bambu Labs', material: 'PETG', colorName: 'HF White', colorHex: '#F8FAFC', location: 'Long Shelf', remainingWeightG: 840, emptySpoolWeightG: 250, notes: 'Multiboard pegs & hooks' },
  { brand: 'Bambu Labs', material: 'PETG', colorName: 'HF Gray', colorHex: '#64748B', location: 'Long Shelf', remainingWeightG: 490, emptySpoolWeightG: 250, notes: '' },
  { brand: 'Bambu Labs', material: 'PETG', colorName: 'HF Blue', colorHex: '#2563EB', location: 'Long Shelf', remainingWeightG: 720, emptySpoolWeightG: 250, notes: '' },
  { brand: 'Bambu Labs', material: 'PETG', colorName: 'HF Orange', colorHex: '#EA580C', location: 'Long Shelf', remainingWeightG: 160, emptySpoolWeightG: 250, notes: 'Shop clamps' },
  { brand: 'Prusament', material: 'PETG', colorName: 'Jet Black', colorHex: '#18181B', location: 'Long Shelf', remainingWeightG: 940, emptySpoolWeightG: 200, notes: '' },
  { brand: 'Prusament', material: 'PETG', colorName: 'Urban Grey', colorHex: '#71717A', location: 'Long Shelf', remainingWeightG: 675, emptySpoolWeightG: 200, notes: 'MK4S upgrades' },
  { brand: 'Prusament', material: 'PETG', colorName: 'Signal White', colorHex: '#F8FAFC', location: 'Long Shelf', remainingWeightG: 420, emptySpoolWeightG: 200, notes: '' },

  // Dresser (22 rolls)
  { brand: 'Prusament', material: 'PETG', colorName: 'Carmine Red', colorHex: '#991B1B', location: 'Dresser', remainingWeightG: 780, emptySpoolWeightG: 200, notes: '' },
  { brand: 'Overture', material: 'PETG', colorName: 'Space Gray', colorHex: '#64748B', location: 'Dresser', remainingWeightG: 890, emptySpoolWeightG: 155, notes: '' },
  { brand: 'Overture', material: 'PETG', colorName: 'Safety Yellow', colorHex: '#EAB308', location: 'Dresser', remainingWeightG: 610, emptySpoolWeightG: 155, notes: 'Power tool battery mounts' },
  { brand: 'Polymaker', material: 'ASA', colorName: 'Polylite White', colorHex: '#F8FAFC', location: 'Dresser', remainingWeightG: 920, emptySpoolWeightG: 140, notes: 'Outdoor weather station housing' },
  { brand: 'Polymaker', material: 'ASA', colorName: 'Polylite Dark Gray', colorHex: '#3F3F46', location: 'Dresser', remainingWeightG: 580, emptySpoolWeightG: 140, notes: 'UV resistant automotive trim' },
  { brand: 'Polymaker', material: 'ASA', colorName: 'Polylite Navy Blue', colorHex: '#1E3A8A', location: 'Dresser', remainingWeightG: 740, emptySpoolWeightG: 140, notes: '' },
  { brand: 'Polymaker', material: 'ASA', colorName: 'Polylite Olive Green', colorHex: '#4D7C0F', location: 'Dresser', remainingWeightG: 850, emptySpoolWeightG: 140, notes: 'Garden sensor enclosures' },
  { brand: 'Polymaker', material: 'ASA', colorName: 'Polylite Orange', colorHex: '#EA580C', location: 'Dresser', remainingWeightG: 210, emptySpoolWeightG: 140, notes: 'Low stock' },
  { brand: 'Bambu Labs', material: 'ASA', colorName: 'Aero Black', colorHex: '#18181B', location: 'Dresser', remainingWeightG: 690, emptySpoolWeightG: 250, notes: 'Pre-heat chamber to 45C' },
  { brand: 'Bambu Labs', material: 'ABS', colorName: 'Classic Black', colorHex: '#18181B', location: 'Dresser', remainingWeightG: 1000, emptySpoolWeightG: 250, notes: 'Sealed spool' },
  { brand: 'Bambu Labs', material: 'ABS', colorName: 'Silver', colorHex: '#94A3B8', location: 'Dresser', remainingWeightG: 540, emptySpoolWeightG: 250, notes: '' },
  { brand: 'Bambu Labs', material: 'ABS', colorName: 'Tangerine Yellow', colorHex: '#F59E0B', location: 'Dresser', remainingWeightG: 765, emptySpoolWeightG: 250, notes: '' },
  { brand: 'eSUN', material: 'ABS', colorName: 'ABS+ Black', colorHex: '#18181B', location: 'Dresser', remainingWeightG: 430, emptySpoolWeightG: 225, notes: 'Low warp formula' },
  { brand: 'eSUN', material: 'ABS', colorName: 'ABS+ Fire Red', colorHex: '#DC2626', location: 'Dresser', remainingWeightG: 315, emptySpoolWeightG: 225, notes: 'Stealthburner shroud spare' },
  { brand: 'Sunlu', material: 'ABS', colorName: 'Slate Grey', colorHex: '#64748B', location: 'Dresser', remainingWeightG: 890, emptySpoolWeightG: 195, notes: '' },
  { brand: 'Polymaker', material: 'PC (Polycarbonate)', colorName: 'PolyMax PC Clear', colorHex: '#E2E8F0', location: 'Dresser', remainingWeightG: 670, emptySpoolWeightG: 140, notes: 'High impact shields, dry at 75C' },
  { brand: 'Bambu Labs', material: 'PC (Polycarbonate)', colorName: 'Jet Black PC', colorHex: '#18181B', location: 'Dresser', remainingWeightG: 820, emptySpoolWeightG: 250, notes: 'Use engineering plate + glue' },
  { brand: 'Polymaker', material: 'PA-CF (Nylon)', colorName: 'Fiberon PA6-CF', colorHex: '#1E293B', location: 'Dresser', remainingWeightG: 460, emptySpoolWeightG: 140, notes: 'Anneal at 80C for 6h after print' },
  { brand: 'Polymaker', material: 'PA-CF (Nylon)', colorName: 'Fiberon PA12-CF', colorHex: '#334155', location: 'Dresser', remainingWeightG: 790, emptySpoolWeightG: 140, notes: 'Low moisture sensitivity nylon' },
  { brand: 'Bambu Labs', material: 'TPU 95A', colorName: 'HF Yellow', colorHex: '#EAB308', location: 'Dresser', remainingWeightG: 840, emptySpoolWeightG: 250, notes: 'Drone bumpers & feet' },
  { brand: 'Bambu Labs', material: 'TPU 95A', colorName: 'HF Red', colorHex: '#DC2626', location: 'Dresser', remainingWeightG: 590, emptySpoolWeightG: 250, notes: 'Gaskets and vibration dampers' },
  { brand: 'Overture', material: 'TPU 95A', colorName: 'Royal Blue', colorHex: '#2563EB', location: 'Dresser', remainingWeightG: 730, emptySpoolWeightG: 155, notes: '' },

  // Floor (12 rolls — Sealed bulk boxes & extra stock)
  { brand: 'Overture', material: 'TPU 95A', colorName: 'Transparent Clear', colorHex: '#CBD5E1', location: 'Floor', remainingWeightG: 910, emptySpoolWeightG: 155, notes: 'Stacked in dry bag' },
  { brand: 'Polymaker', material: 'PLA', colorName: 'PolySupport Natural', colorHex: '#E5E7EB', location: 'Floor', remainingWeightG: 380, initialWeightG: 500, emptySpoolWeightG: 140, notes: 'Breakaway support material' },
  { brand: 'Elegoo', material: 'PLA+', colorName: 'Rapid Black', colorHex: '#18181B', location: 'Floor', remainingWeightG: 1000, emptySpoolWeightG: 160, notes: 'High speed 300mm/s bulk box' },
  { brand: 'Elegoo', material: 'PLA+', colorName: 'Rapid Black', colorHex: '#18181B', location: 'Floor', remainingWeightG: 1000, emptySpoolWeightG: 160, notes: 'Unopened box' },
  { brand: 'Elegoo', material: 'PLA+', colorName: 'Rapid White', colorHex: '#F8FAFC', location: 'Floor', remainingWeightG: 1000, emptySpoolWeightG: 160, notes: 'Unopened box' },
  { brand: 'Elegoo', material: 'PLA+', colorName: 'Rapid Space Grey', colorHex: '#64748B', location: 'Floor', remainingWeightG: 950, emptySpoolWeightG: 160, notes: '' },
  { brand: 'Sunlu', material: 'PLA+', colorName: 'Pure Black', colorHex: '#18181B', location: 'Floor', remainingWeightG: 1000, emptySpoolWeightG: 195, notes: '' },
  { brand: 'Sunlu', material: 'PLA+', colorName: 'Pure White', colorHex: '#F8FAFC', location: 'Floor', remainingWeightG: 720, emptySpoolWeightG: 195, notes: '' },
  { brand: 'Sunlu', material: 'PETG', colorName: 'Cherry Red', colorHex: '#DC2626', location: 'Floor', remainingWeightG: 860, emptySpoolWeightG: 195, notes: '' },
  { brand: 'Sunlu', material: 'PETG', colorName: 'Cyan Blue', colorHex: '#06B6D4', location: 'Floor', remainingWeightG: 640, emptySpoolWeightG: 195, notes: '' },
  { brand: 'Overture', material: 'PLA', colorName: 'Matte Light Blue', colorHex: '#38BDF8', location: 'Floor', remainingWeightG: 550, emptySpoolWeightG: 155, notes: '' },
  { brand: 'Overture', material: 'PLA', colorName: 'Matte Army Green', colorHex: '#4D7C0F', location: 'Floor', remainingWeightG: 780, emptySpoolWeightG: 155, notes: '' },

  // Finished (5 rolls — Fully used spools archived for reference, Status = 2)
  { brand: 'Overture', material: 'PLA', colorName: 'Rock White Marble', colorHex: '#E2E8F0', location: 'Finished', remainingWeightG: 0, emptySpoolWeightG: 155, notes: 'Archived empty spool — reorder for statues' },
  { brand: 'Polymaker', material: 'PLA', colorName: 'PolyTerra Charcoal', colorHex: '#27272A', location: 'Finished', remainingWeightG: 0, emptySpoolWeightG: 140, notes: 'Finished 2026-10 — great matte finish' },
  { brand: 'Polymaker', material: 'PLA', colorName: 'PolyTerra Forest Green', colorHex: '#14532D', location: 'Finished', remainingWeightG: 0, emptySpoolWeightG: 140, notes: 'Finished — keep settings for next roll' },
  { brand: 'Polymaker', material: 'PLA', colorName: 'PolyTerra Terracotta', colorHex: '#C2410C', location: 'Finished', remainingWeightG: 0, emptySpoolWeightG: 140, notes: 'Finished — used on planter batch' },
  { brand: 'Polymaker', material: 'PLA', colorName: 'PolyTerra Arctic Teal', colorHex: '#0D9488', location: 'Finished', remainingWeightG: 0, emptySpoolWeightG: 140, notes: 'Finished — archived for color reference' },
];

export function generate100PrinterRoomSpools(deviceName: string = 'Mac Mini M4 (Desktop)'): SpoolInput[] {
  return RAW_100_ROLLS.map((preset, index) =>
    sanitizeSpoolInput(
      {
        spoolCode: String(index + 1),
        brand: preset.brand,
        material: preset.material,
        colorName: preset.colorName,
        colorHex: preset.colorHex,
        location: preset.location,
        status: preset.remainingWeightG <= 0 ? 2 : 1,
        remainingWeightG: preset.remainingWeightG,
        initialWeightG: preset.initialWeightG ?? 1000,
        emptySpoolWeightG: preset.emptySpoolWeightG ?? 200,
        diameterMm: 1.75,
        notes: preset.notes ?? '',
        lastModifiedByDevice: deviceName,
      },
      index + 1
    )
  );
}
