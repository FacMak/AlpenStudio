/**
 * DaVinci Resolve Fusion title ("AlpenStudio Speed") generated from project telemetry.
 * A Fusion macro (.setting) placed in …\Fusion\Templates\Edit\Titles\AlpenStudio\ appears in Resolve's
 * Effects → Titles and can be inserted by script (Timeline.InsertFusionTitleIntoTimeline).
 * The value is driven by a Lua expression over an embedded 10 Hz series (no file/network access at
 * render time); font, size, colour and position stay editable in the Resolve inspector.
 * Missing samples are rendered as "--" (rule 9: never invent values).
 */
import type { TelemetryDataProvider } from '../widgets/data.ts';
import { convertUnit } from '../widgets/model.ts';

export interface FusionTitleOptions {
  name: string;
  label?: string;
  unit?: 'km/h' | 'mph' | 'm/s';
  startUtcMs: number;
  endUtcMs: number;
  /** samples per second embedded in the title */
  rateHz?: number;
  color?: [number, number, number];
}

const esc = (s: string) => s.replace(/\\/g, '\\\\').replace(/"/g, '\\"');

/** speed series in the target unit, -1 = no data */
export function speedSeries(prov: TelemetryDataProvider, o: FusionTitleOptions): number[] {
  const hz = o.rateHz ?? 10;
  const n = Math.max(1, Math.ceil(((o.endUtcMs - o.startUtcMs) / 1000) * hz));
  const out: number[] = [];
  for (let i = 0; i < n; i++) {
    const s = prov.value('speed', o.startUtcMs + (i * 1000) / hz, 0.5);
    out.push(s ? Math.round(convertUnit(s.v, o.unit ?? 'km/h') * 10) / 10 : -1);
  }
  return out;
}

export function makeFusionSpeedTitle(series: number[], o: FusionTitleOptions): string {
  const hz = o.rateHz ?? 10;
  const label = o.label ?? 'SPEED';
  const unit = o.unit ?? 'km/h';
  const [r, g, b] = o.color ?? [1, 1, 1];
  // Fusion expression: ':'-prefixed Lua; `time` = frame within the title, frame rate from comp prefs.
  const lua = `:local s={${series.join(',')}}; local r=comp:GetPrefs("Comp.FrameFormat.Rate") or 30; `
    + `local i=math.floor(time/r*${hz})+1; if i<1 then i=1 end; if i>#s then i=#s end; local v=s[i]; `
    + `if v<0 then return Text("${esc(label)} -- ${esc(unit)}") end; return Text(string.format("${esc(label)} %d ${esc(unit)}", math.floor(v+0.5)))`;
  // Same structure as Resolve's built-in titles: a single Text+ tool named "Template"
  // (opaque-background issues with a MacroOperator wrapper; full Text+ inspector stays editable).
  return `-- AlpenStudio speed title: ${esc(o.name)} · ${o.startUtcMs}–${o.endUtcMs} UTC ms · ${hz} Hz · ${series.length} samples
{
	Tools = ordered() {
		Template = TextPlus {
			CtrlWZoom = false,
			NameSet = true,
			Inputs = {
				GlobalOut = Input { Value = ${Math.max(1, Math.round((series.length / hz) * 30) - 1)}, },
				Width = Input { Value = 1920, },
				Height = Input { Value = 1080, },
				UseFrameFormatSettings = Input { Value = 1, },
				Center = Input { Value = { 0.24, 0.1 }, },
				LayoutRotation = Input { Value = 1, },
				TransformRotation = Input { Value = 1, },
				Font = Input { Value = "Arial", },
				Style = Input { Value = "Bold", },
				Size = Input { Value = 0.06, },
				Red1 = Input { Value = ${r}, },
				Green1 = Input { Value = ${g}, },
				Blue1 = Input { Value = ${b}, },
				Name2 = Input { Value = "Outline", },
				Enabled2 = Input { Value = 1, },
				Thickness2 = Input { Value = 0.03, },
				Red2 = Input { Value = 0, },
				Green2 = Input { Value = 0, },
				Blue2 = Input { Value = 0, },
				Softness2 = Input { Value = 1, },
				StyledText = Input { Expression = "${esc(lua)}", },
			},
			ViewInfo = OperatorInfo { Pos = { 0, 0 } },
		}
	}
}
`;
}
