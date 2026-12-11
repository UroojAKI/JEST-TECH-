<#
  Live check of the AI Calls API on a running CRM API (read-only: changes no data).

  Usage (from apps/api, with the API running):
    powershell -ExecutionPolicy Bypass -File scripts\check-ai-calls-api.ps1 -Email admin@jest.com -Password <password>

  Checks: login, list, filters, stats, one call's details, review rules
  (rejected requests only), and that nothing works without logging in.
#>
param(
  [Parameter(Mandatory = $true)][string]$Email,
  [Parameter(Mandatory = $true)][string]$Password,
  [string]$BaseUrl = 'http://localhost:4000/api/v1'
)

$ErrorActionPreference = 'Stop'
$script:passed = 0
$script:failed = 0

function Check([string]$name, [bool]$ok, [string]$detail = '') {
  if ($ok) { $script:passed++; Write-Host "PASS  $name" -ForegroundColor Green }
  else { $script:failed++; Write-Host "FAIL  $name  $detail" -ForegroundColor Red }
}

# Calls the API; returns @{ Status = <code>; Body = <parsed JSON or $null> } and never throws on 4xx/5xx.
function Call([string]$method, [string]$path, $body = $null, $session = $null, [switch]$NoCsrf) {
  $params = @{ Uri = "$BaseUrl$path"; Method = $method; UseBasicParsing = $true; TimeoutSec = 30 }
  if ($session) {
    $params.WebSession = $session
    # Changes need the CSRF token: the csrf_token cookie, sent back in a header (as the website does).
    $csrf = $session.Cookies.GetCookies($BaseUrl) | Where-Object Name -eq 'csrf_token' | Select-Object -First 1
    if ($method -ne 'GET' -and $csrf -and -not $NoCsrf) { $params.Headers = @{ 'x-csrf-token' = $csrf.Value } }
  }
  if ($null -ne $body) { $params.Body = ($body | ConvertTo-Json -Depth 5); $params.ContentType = 'application/json' }
  try {
    $r = Invoke-WebRequest @params
    return @{ Status = [int]$r.StatusCode; Body = ($r.Content | ConvertFrom-Json) }
  } catch {
    $resp = $_.Exception.Response
    if (-not $resp) { throw }
    return @{ Status = [int]$resp.StatusCode; Body = $null }
  }
}

Write-Host "AI Calls API check against $BaseUrl`n"

# 1. Without logging in, everything is refused.
Check 'list without login is refused (401)' ((Call GET '/voice/calls').Status -eq 401)
Check 'stats without login is refused (401)' ((Call GET '/voice/calls/stats').Status -eq 401)

# 2. Log in (the token comes back as a cookie, kept in the session).
$session = New-Object Microsoft.PowerShell.Commands.WebRequestSession
$login = Call POST '/auth/login' @{ email = $Email; password = $Password } $session
Check 'login works' ($login.Status -in 200, 201) "status $($login.Status)"
if ($login.Status -notin 200, 201) { Write-Host "`nCannot continue without logging in."; exit 1 }

# 3. List.
$list = Call GET '/voice/calls?limit=5' $null $session
$page = $list.Body.data
Check 'list returns calls' ($list.Status -eq 200 -and $null -ne $page.data) "status $($list.Status)"
Check 'list has paging info' ($page.page -eq 1 -and $page.limit -eq 5 -and $page.total -ge 0)
if ($page.data.Count -gt 1) {
  $dates = $page.data | ForEach-Object { [datetime]$_.createdAt }
  Check 'list is newest first' ($dates[0] -ge $dates[1])
}

# 4. Filters.
$inbound = Call GET '/voice/calls?direction=INBOUND&limit=20' $null $session
Check 'direction filter' ($inbound.Status -eq 200 -and -not ($inbound.Body.data.data | Where-Object { $_.direction -ne 'INBOUND' }))
$pending = Call GET '/voice/calls?review=PENDING&limit=20' $null $session
Check 'review=PENDING shows only unreviewed calls' ($pending.Status -eq 200 -and -not ($pending.Body.data.data | Where-Object { $_.reviewResult }))
$wrong = Call GET '/voice/calls?review=INCORRECT&limit=20' $null $session
Check 'review=INCORRECT shows only calls marked wrong' ($wrong.Status -eq 200 -and -not ($wrong.Body.data.data | Where-Object { $_.reviewResult -ne 'INCORRECT' }))
$silly = Call GET '/voice/calls?direction=SIDEWAYS' $null $session
Check 'unknown filter value is ignored, not an error' ($silly.Status -eq 200)

# 5. Stats.
$stats = Call GET '/voice/calls/stats' $null $session
$s = $stats.Body.data
Check 'stats returns figures' ($stats.Status -eq 200 -and $null -ne $s.totalCalls)
Check 'stats: reviewed = correct + wrong' ($s.reviewedCalls -eq ($s.correctCalls + $s.incorrectCalls))
if ($s.reviewedCalls -gt 0) {
  $expected = [math]::Round($s.correctCalls / $s.reviewedCalls * 100, 1)
  Check 'stats: accuracy % adds up' ([math]::Abs($s.accuracyPercent - $expected) -lt 0.11) "got $($s.accuracyPercent), expected $expected"
}
Write-Host ("      calls {0}, reviewed {1}, accuracy {2}%, waiting {3}, avg reply {4}s" -f `
  $s.totalCalls, $s.reviewedCalls, $s.accuracyPercent, $s.pendingReview, $s.avgReplySeconds)

# 6. One call's details.
if ($page.data.Count -gt 0) {
  $id = $page.data[0].id
  $one = Call GET "/voice/calls/$id" $null $session
  Check 'call details open' ($one.Status -eq 200 -and $one.Body.data.id -eq $id)
  Check 'call details include the conversation and tasks' ($null -ne $one.Body.data.turns -and $null -ne $one.Body.data.tasks)

  # 7. Review rules (each request is refused, so nothing is saved).
  Check 'review without the CSRF token is refused (403)' ((Call PATCH "/voice/calls/$id/review" @{ result = 'CORRECT' } $session -NoCsrf).Status -eq 403)
  Check 'review "wrong" without a note is refused (400)' ((Call PATCH "/voice/calls/$id/review" @{ result = 'INCORRECT' } $session).Status -eq 400)
  Check 'review with a made-up result is refused (400)' ((Call PATCH "/voice/calls/$id/review" @{ result = 'MAYBE' } $session).Status -eq 400)
  Check 'review with an extra field is refused (400)' ((Call PATCH "/voice/calls/$id/review" @{ result = 'CORRECT'; hacked = 1 } $session).Status -eq 400)
}
Check 'unknown call id is "not found" (404)' ((Call GET '/voice/calls/00000000-0000-4000-8000-000000000000' $null $session).Status -eq 404)
Check 'bad call id is refused (400)' ((Call GET '/voice/calls/not-an-id' $null $session).Status -eq 400)
Check 'reviewing an unknown call is "not found" (404)' ((Call PATCH '/voice/calls/00000000-0000-4000-8000-000000000000/review' @{ result = 'CORRECT' } $session).Status -eq 404)

Write-Host "`n$($script:passed) passed, $($script:failed) failed"
if ($script:failed) { exit 1 }
