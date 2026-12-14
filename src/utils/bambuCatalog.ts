export interface BambuCatalogColor {
  name: string;
  hex: string;
  series: 
    | 'PLA Basic' 
    | 'PLA Matte' 
    | 'PLA Silk' 
    | 'PLA Galaxy' 
    | 'PLA Sparkle' 
    | 'PLA Metal' 
    | 'PLA Gradient' 
    | 'PLA Aero' 
    | 'PETG Basic' 
    | 'PETG HF' 
    | 'PETG Translucent' 
    | 'ABS' 
    | 'ASA' 
    | 'PC' 
    | 'PA-CF' 
    | 'PVA' 
    | 'TPU';
}

export const BAMBU_OFFICIAL_FILAMENT_COLORS: BambuCatalogColor[] = [
  // --- PLA Palette CMYKW & Primaries ---
  { name: 'PLA Palette Cyan (CMYK)', hex: '#00A3E0', series: 'PLA Basic' },
  { name: 'PLA Palette Magenta (CMYK)', hex: '#E6007E', series: 'PLA Basic' },
  { name: 'PLA Palette Yellow (CMYK)', hex: '#FFF200', series: 'PLA Basic' },
  { name: 'PLA Palette Key/Black (CMYK)', hex: '#18181B', series: 'PLA Basic' },
  { name: 'PLA Palette White (CMYK)', hex: '#F8FAFC', series: 'PLA Basic' },
  { name: 'Bambu Green', hex: '#00AE42', series: 'PLA Basic' },
  { name: 'Bambu Yellow', hex: '#FFD100', series: 'PLA Basic' },
  { name: 'Bambu Orange', hex: '#FF6A00', series: 'PLA Basic' },
  { name: 'Bambu Red', hex: '#E60012', series: 'PLA Basic' },
  { name: 'Bambu Blue', hex: '#0055A5', series: 'PLA Basic' },
  { name: 'Bambu Cyan', hex: '#00A3E0', series: 'PLA Basic' },
  { name: 'Bambu Purple', hex: '#7B2CBF', series: 'PLA Basic' },
  { name: 'Bambu Pink', hex: '#FF69B4', series: 'PLA Basic' },
  { name: 'Bambu Brown', hex: '#8B4513', series: 'PLA Basic' },
  { name: 'Bambu Black', hex: '#18181B', series: 'PLA Basic' },
  { name: 'Bambu White', hex: '#F8FAFC', series: 'PLA Basic' },
  { name: 'Bambu Gray', hex: '#71717A', series: 'PLA Basic' },
  { name: 'Bambu Light Gray', hex: '#D4D4D8', series: 'PLA Basic' },
  { name: 'Bambu Dark Gray', hex: '#3F3F46', series: 'PLA Basic' },
  { name: 'Bambu Army Green', hex: '#4B5320', series: 'PLA Basic' },
  { name: 'Bambu Lime Green', hex: '#32CD32', series: 'PLA Basic' },
  { name: 'Bambu Mint Green', hex: '#98FF98', series: 'PLA Basic' },
  { name: 'Bambu Teal', hex: '#008080', series: 'PLA Basic' },
  { name: 'Bambu Sky Blue', hex: '#87CEEB', series: 'PLA Basic' },
  { name: 'Bambu Cobalt Blue', hex: '#0047AB', series: 'PLA Basic' },
  { name: 'Bambu Navy Blue', hex: '#000080', series: 'PLA Basic' },
  { name: 'Bambu Lavender', hex: '#E6E6FA', series: 'PLA Basic' },
  { name: 'Bambu Magenta', hex: '#FF00FF', series: 'PLA Basic' },
  { name: 'Bambu Peach', hex: '#FFDAB9', series: 'PLA Basic' },
  { name: 'Bambu Beige', hex: '#F5F5DC', series: 'PLA Basic' },
  { name: 'Bambu Tan', hex: '#D2B48C', series: 'PLA Basic' },
  { name: 'Bambu Gold', hex: '#FFD700', series: 'PLA Basic' },
  { name: 'Bambu Bronze', hex: '#CD7F32', series: 'PLA Basic' },

  // --- PLA Matte ---
  { name: 'Matte Ivory White', hex: '#FDFBF7', series: 'PLA Matte' },
  { name: 'Matte Charcoal', hex: '#27272A', series: 'PLA Matte' },
  { name: 'Matte Dark Gray', hex: '#3F3F46', series: 'PLA Matte' },
  { name: 'Matte Desert Yellow', hex: '#E5C158', series: 'PLA Matte' },
  { name: 'Matte Mandarin Orange', hex: '#FF7F50', series: 'PLA Matte' },
  { name: 'Matte Scarlet Red', hex: '#D32F2F', series: 'PLA Matte' },
  { name: 'Matte Sakura Pink', hex: '#FFB7C5', series: 'PLA Matte' },
  { name: 'Matte Lilac Purple', hex: '#B19CD9', series: 'PLA Matte' },
  { name: 'Matte Ice Blue', hex: '#A4D3EE', series: 'PLA Matte' },
  { name: 'Matte Dark Green', hex: '#1E4D2B', series: 'PLA Matte' },
  { name: 'Matte Grass Green', hex: '#4CAF50', series: 'PLA Matte' },
  { name: 'Matte Lemon Yellow', hex: '#FFF44F', series: 'PLA Matte' },
  { name: 'Matte Latte Brown', hex: '#C4A482', series: 'PLA Matte' },
  { name: 'Matte Terracotta', hex: '#E2725B', series: 'PLA Matte' },
  { name: 'Matte Ash Grey', hex: '#B0BEC5', series: 'PLA Matte' },
  { name: 'Matte Marine Blue', hex: '#1976D2', series: 'PLA Matte' },
  { name: 'Matte Moss Green', hex: '#8A9A86', series: 'PLA Matte' },

  // --- PLA Silk ---
  { name: 'Silk Gold', hex: '#FFD700', series: 'PLA Silk' },
  { name: 'Silk Silver', hex: '#C0C0C0', series: 'PLA Silk' },
  { name: 'Silk Copper', hex: '#B87333', series: 'PLA Silk' },
  { name: 'Silk Bronze', hex: '#CD7F32', series: 'PLA Silk' },
  { name: 'Silk Emerald Green', hex: '#2E8B57', series: 'PLA Silk' },
  { name: 'Silk Ruby Red', hex: '#9B111E', series: 'PLA Silk' },
  { name: 'Silk Magic Purple', hex: '#660066', series: 'PLA Silk' },
  { name: 'Silk Sky Blue', hex: '#87CEEB', series: 'PLA Silk' },
  { name: 'Silk Dual Pink/Yellow', hex: '#FF69B4', series: 'PLA Silk' },
  { name: 'Silk Dual Red/Blue', hex: '#8B0000', series: 'PLA Silk' },
  { name: 'Silk Dual Green/Purple', hex: '#006400', series: 'PLA Silk' },
  { name: 'Silk Champagne', hex: '#F7E7CE', series: 'PLA Silk' },
  { name: 'Silk Lilac', hex: '#C8A2C8', series: 'PLA Silk' },
  { name: 'Silk Aqua Blue', hex: '#00FFFF', series: 'PLA Silk' },

  // --- PLA Galaxy & Sparkle ---
  { name: 'Galaxy Black (Starlight)', hex: '#121214', series: 'PLA Galaxy' },
  { name: 'Galaxy Purple', hex: '#3B1E54', series: 'PLA Galaxy' },
  { name: 'Galaxy Neon Green', hex: '#00FF66', series: 'PLA Galaxy' },
  { name: 'Galaxy Mercury', hex: '#888888', series: 'PLA Galaxy' },
  { name: 'Sparkle Anthracite Grey', hex: '#2C2C2C', series: 'PLA Sparkle' },
  { name: 'Sparkle Obsidian Black', hex: '#161616', series: 'PLA Sparkle' },

  // --- PLA Metal & Gradient ---
  { name: 'Metal Iron Gray', hex: '#484B4E', series: 'PLA Metal' },
  { name: 'Metal Nickel', hex: '#A3A9AF', series: 'PLA Metal' },
  { name: 'Metal Tungsten', hex: '#33383B', series: 'PLA Metal' },
  { name: 'Gradient Sunset (Orange to Pink)', hex: '#FF4500', series: 'PLA Gradient' },
  { name: 'Gradient Ocean (Blue to Cyan)', hex: '#0000CD', series: 'PLA Gradient' },
  { name: 'Gradient Spring (Green to Yellow)', hex: '#228B22', series: 'PLA Gradient' },

  // --- PETG Basic & HF ---
  { name: 'PETG HF Black', hex: '#1C1C1E', series: 'PETG HF' },
  { name: 'PETG HF White', hex: '#F5F5F7', series: 'PETG HF' },
  { name: 'PETG HF Transparent', hex: '#E2E8F0', series: 'PETG Translucent' },
  { name: 'PETG HF Red', hex: '#CC0000', series: 'PETG HF' },
  { name: 'PETG HF Blue', hex: '#0047AB', series: 'PETG HF' },
  { name: 'PETG HF Yellow', hex: '#FFCC00', series: 'PETG HF' },
  { name: 'PETG Translucent Green', hex: '#00FA9A', series: 'PETG Translucent' },
  { name: 'PETG Translucent Orange', hex: '#FFA500', series: 'PETG Translucent' },
  { name: 'PETG Translucent Purple', hex: '#9932CC', series: 'PETG Translucent' },
  { name: 'PETG Translucent Blue', hex: '#1E90FF', series: 'PETG Translucent' },

  // --- ABS & ASA ---
  { name: 'ABS Black (40101)', hex: '#111111', series: 'ABS' },
  { name: 'ABS White (40100)', hex: '#FFFFFF', series: 'ABS' },
  { name: 'ABS Red (40301)', hex: '#C62828', series: 'ABS' },
  { name: 'ABS Blue (40501)', hex: '#1565C0', series: 'ABS' },
  { name: 'ABS Gray (40102)', hex: '#616161', series: 'ABS' },
  { name: 'ABS Tangerine Yellow (40402)', hex: '#FFB300', series: 'ABS' },
  { name: 'ABS Orange (40401)', hex: '#FF5722', series: 'ABS' },
  { name: 'ABS Green (40601)', hex: '#2E7D32', series: 'ABS' },
  { name: 'ABS Yellow (40400)', hex: '#FFEB3B', series: 'ABS' },
  { name: 'ABS Purple (40701)', hex: '#7B1FA2', series: 'ABS' },
  { name: 'ABS Brown (40801)', hex: '#5D4037', series: 'ABS' },
  { name: 'ASA Orange', hex: '#FF5722', series: 'ASA' },
  { name: 'ASA Grey', hex: '#9E9E9E', series: 'ASA' },
  { name: 'ASA Black', hex: '#1A1A1A', series: 'ASA' },
  { name: 'ASA White', hex: '#FAFAFA', series: 'ASA' },

  // --- Engineering (PC, PA-CF, PVA, TPU) ---
  { name: 'PC Clear', hex: '#EAEAEA', series: 'PC' },
  { name: 'PA-CF Black', hex: '#1B1B1D', series: 'PA-CF' },
  { name: 'PVA Support Natural', hex: '#E8E8E8', series: 'PVA' },
  { name: 'TPU 95A Black', hex: '#222222', series: 'TPU' },
  { name: 'TPU 95A White', hex: '#F0F0F0', series: 'TPU' },
  { name: 'TPU 95A Transparent', hex: '#E0E0E0', series: 'TPU' },
  { name: 'TPU 75A Black', hex: '#1A1A1A', series: 'TPU' },
];
