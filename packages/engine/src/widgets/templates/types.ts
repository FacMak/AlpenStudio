/** Intermediate widget shape produced by the template readers (from PoC 8), mapped to WidgetDefinition in import.ts. */
export interface TemplateWidget {
  schemaVersion: 1;
  id: string;
  name: string;
  type: 'speed_gauge' | 'digital' | 'altitude_graph' | 'minimap' | 'gforce' | 'heart_rate' | 'text' | 'image' | 'progress' | 'script';
  binding?: { stream: string; component?: number; unit?: string; smoothingS?: number; decimals?: number };
  props?: Record<string, unknown>;
  style?: { color?: string; accent?: string; background?: string; shadow?: number };
  layout: { anchor: 'center' | 'bottom-left' | string; x: number; y: number; size: number; clamp?: boolean; safeArea?: unknown };
}
