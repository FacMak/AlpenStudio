# Telemyra PoC 5 – drives the AE autotest against a bridge on :47831 (real app or engine_stub with TELEMYRA_PORT=47831).
param([int]$TimeoutS = 300, [string]$Bridge = 'http://127.0.0.1:47831', [string]$Token = '')
$out = 'F:\Telemyra\poc\sample_data\05_host_plugins\ae'
New-Item -ItemType Directory -Force $out | Out-Null
Remove-Item "$out\ae_report.json" -ErrorAction SilentlyContinue
$Hdr = @{ 'x-telemyra-token' = $Token }
function Api($m, $p, $b) { Invoke-RestMethod -Method $m "$Bridge$p" -Headers $Hdr -ContentType application/json -Body ($b | ConvertTo-Json -Depth 5 -Compress) }
$proj = (Api GET '/api/projects')[0].id
$job = Api POST '/api/render' @{ projectId = $proj; kind = 'widget-alpha'; widgetIds = @('w-speed'); startUtcMs = 0; endUtcMs = 3000; width = 1280; height = 720; fpsNum = 30; fpsDen = 1; format = 'prores4444' }
do { Start-Sleep -Milliseconds 300; $j = Api GET "/api/render-jobs/$($job.id)" } until ($j.status -in 'done', 'failed')
$h = Api POST '/api/handoff' @{ host = 'aftereffects'; projectId = $proj; widgetIds = @('w-speed'); context = @{ layerName = 'x'; width = 1280; height = 720; fpsNum = 30; fpsDen = 1; durationMs = 3000 } }
$h2 = Api POST "/api/handoff/$($h.token)/_complete" @{}   # stub-only simulation of the user's edit
$js = { param($s) ($s -replace '\\', '/') }
@"
({ jobId: '$($job.id)', r1: '$(& $js $j.outputPath)', r2: '$(& $js $h2.outputPath)',
   tag1: 'project=$proj;widgets=w-speed;start=0;end=3000;job=$($job.id);rev=0',
   tag2: 'project=$proj;widgets=w-speed;start=0;end=3000;job=$($job.id);rev=1;handoff=$($h.token)',
   hostJsx: 'F:/Telemyra/poc/05_host_plugins/ae_cep/com.telemyra.poc/host/telemyra.jsx' })
"@ | Set-Content "$out\ae_autotest_config.js" -Encoding ascii
$ae = 'D:\Creative\Adobe\Adobe programme\Adobe After Effects 2026\Support Files\AfterFX.exe'
$sw = [Diagnostics.Stopwatch]::StartNew()
$p = Start-Process $ae -ArgumentList '-r', 'F:\Telemyra\poc\05_host_plugins\ae_cep\test\ae_autotest.jsx' -PassThru
while ($sw.Elapsed.TotalSeconds -lt $TimeoutS) {
  Start-Sleep 2
  if (-not (Get-Process AfterFX -ErrorAction SilentlyContinue) -and $sw.Elapsed.TotalSeconds -gt 5) { break }
}
"elapsed {0:n0}s" -f $sw.Elapsed.TotalSeconds
if (Get-Process AfterFX -ErrorAction SilentlyContinue) { Get-Process AfterFX | Stop-Process -Force; 'AE force-closed (timeout)' }
Get-Content "$out\ae_report.json" -ErrorAction SilentlyContinue
