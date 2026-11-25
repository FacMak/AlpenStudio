/** Minimal FIT profile subset (Garmin FIT SDK profile semantics). Unknown messages/fields are kept raw. */

export const FIT_EPOCH_MS = 631065600000; // 1989-12-31T00:00:00Z

export const BASE = {
  enum: 0x00, sint8: 0x01, uint8: 0x02, sint16: 0x83, uint16: 0x84, sint32: 0x85, uint32: 0x86,
  string: 0x07, float32: 0x88, float64: 0x89, uint8z: 0x0a, uint16z: 0x8b, uint32z: 0x8c, byte: 0x0d,
  sint64: 0x8e, uint64: 0x8f, uint64z: 0x90,
} as const;

export interface BaseTypeInfo { size: number; invalid: number | bigint; name: string }
export const BASE_INFO: Record<number, BaseTypeInfo> = {
  0x00: { size: 1, invalid: 0xff, name: 'enum' },
  0x01: { size: 1, invalid: 0x7f, name: 'sint8' },
  0x02: { size: 1, invalid: 0xff, name: 'uint8' },
  0x83: { size: 2, invalid: 0x7fff, name: 'sint16' },
  0x84: { size: 2, invalid: 0xffff, name: 'uint16' },
  0x85: { size: 4, invalid: 0x7fffffff, name: 'sint32' },
  0x86: { size: 4, invalid: 0xffffffff, name: 'uint32' },
  0x07: { size: 1, invalid: 0, name: 'string' },
  0x88: { size: 4, invalid: NaN, name: 'float32' },
  0x89: { size: 8, invalid: NaN, name: 'float64' },
  0x0a: { size: 1, invalid: 0, name: 'uint8z' },
  0x8b: { size: 2, invalid: 0, name: 'uint16z' },
  0x8c: { size: 4, invalid: 0, name: 'uint32z' },
  0x0d: { size: 1, invalid: 0xff, name: 'byte' },
  0x8e: { size: 8, invalid: 0x7fffffffffffffffn, name: 'sint64' },
  0x8f: { size: 8, invalid: 0xffffffffffffffffn, name: 'uint64' },
  0x90: { size: 8, invalid: 0n, name: 'uint64z' },
};

export interface FieldDef { name: string; scale?: number; offset?: number; units?: string; dateTime?: boolean }
export interface MesgDef { name: string; fields: Record<number, FieldDef> }

const ts: FieldDef = { name: 'timestamp', dateTime: true, units: 's' };
export const PROFILE: Record<number, MesgDef> = {
  0: { name: 'file_id', fields: { 0: { name: 'type' }, 1: { name: 'manufacturer' }, 2: { name: 'product' }, 3: { name: 'serial_number' }, 4: { name: 'time_created', dateTime: true }, 5: { name: 'number' }, 8: { name: 'product_name' } } },
  49: { name: 'file_creator', fields: { 0: { name: 'software_version' }, 1: { name: 'hardware_version' } } },
  23: { name: 'device_info', fields: { 253: ts, 0: { name: 'device_index' }, 2: { name: 'manufacturer' }, 3: { name: 'serial_number' }, 4: { name: 'product' }, 5: { name: 'software_version', scale: 100 }, 27: { name: 'product_name' } } },
  20: {
    name: 'record',
    fields: {
      253: ts,
      0: { name: 'position_lat', units: 'semicircles' },
      1: { name: 'position_long', units: 'semicircles' },
      2: { name: 'altitude', scale: 5, offset: 500, units: 'm' },
      3: { name: 'heart_rate', units: 'bpm' },
      4: { name: 'cadence', units: 'rpm' },
      5: { name: 'distance', scale: 100, units: 'm' },
      6: { name: 'speed', scale: 1000, units: 'm/s' },
      13: { name: 'temperature', units: 'C' },
      73: { name: 'enhanced_speed', scale: 1000, units: 'm/s' },
      78: { name: 'enhanced_altitude', scale: 5, offset: 500, units: 'm' },
    },
  },
  19: {
    name: 'lap',
    fields: {
      253: ts, 254: { name: 'message_index' }, 0: { name: 'event' }, 1: { name: 'event_type' }, 2: { name: 'start_time', dateTime: true },
      3: { name: 'start_position_lat' }, 4: { name: 'start_position_long' }, 5: { name: 'end_position_lat' }, 6: { name: 'end_position_long' },
      7: { name: 'total_elapsed_time', scale: 1000, units: 's' }, 8: { name: 'total_timer_time', scale: 1000, units: 's' },
      9: { name: 'total_distance', scale: 100, units: 'm' }, 13: { name: 'avg_speed', scale: 1000, units: 'm/s' }, 14: { name: 'max_speed', scale: 1000, units: 'm/s' },
      15: { name: 'avg_heart_rate' }, 16: { name: 'max_heart_rate' }, 21: { name: 'total_ascent', units: 'm' }, 22: { name: 'total_descent', units: 'm' },
      24: { name: 'lap_trigger' }, 25: { name: 'sport' }, 39: { name: 'sub_sport' },
    },
  },
  18: {
    name: 'session',
    fields: {
      253: ts, 254: { name: 'message_index' }, 0: { name: 'event' }, 1: { name: 'event_type' }, 2: { name: 'start_time', dateTime: true },
      5: { name: 'sport' }, 6: { name: 'sub_sport' }, 7: { name: 'total_elapsed_time', scale: 1000, units: 's' }, 8: { name: 'total_timer_time', scale: 1000, units: 's' },
      9: { name: 'total_distance', scale: 100, units: 'm' }, 16: { name: 'avg_heart_rate' }, 17: { name: 'max_heart_rate' }, 26: { name: 'num_laps' },
    },
  },
  34: { name: 'activity', fields: { 253: ts, 0: { name: 'total_timer_time', scale: 1000, units: 's' }, 1: { name: 'num_sessions' }, 2: { name: 'type' }, 3: { name: 'event' }, 4: { name: 'event_type' }, 5: { name: 'local_timestamp' } } },
  21: { name: 'event', fields: { 253: ts, 0: { name: 'event' }, 1: { name: 'event_type' }, 3: { name: 'data' }, 4: { name: 'event_group' } } },
  206: {
    name: 'field_description',
    fields: {
      0: { name: 'developer_data_index' }, 1: { name: 'field_definition_number' }, 2: { name: 'fit_base_type_id' }, 3: { name: 'field_name' },
      6: { name: 'scale' }, 7: { name: 'offset' }, 8: { name: 'units' }, 14: { name: 'native_mesg_num' }, 15: { name: 'native_field_num' },
    },
  },
  207: { name: 'developer_data_id', fields: { 0: { name: 'developer_id' }, 1: { name: 'application_id' }, 2: { name: 'manufacturer_id' }, 3: { name: 'developer_data_index' }, 4: { name: 'application_version' } } },
};

export const MANUFACTURER: Record<number, string> = { 1: 'garmin', 255: 'development' };
export const SPORT: Record<number, string> = { 0: 'generic', 13: 'alpine_skiing', 12: 'cross_country_skiing', 14: 'snowboarding' };
/** Garmin product ids – Fenix 8 id is an ASSUMPTION for synthetic files (verify with a real file). */
export const GARMIN_PRODUCT: Record<number, string> = { 4536: 'fenix8 (assumed id)' };

export function semicirclesToDeg(v: number): number {
  return v * (180 / 2 ** 31);
}
export function degToSemicircles(v: number): number {
  return Math.round(v * (2 ** 31 / 180));
}
