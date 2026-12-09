<#
.SYNOPSIS
    台股 ETF 持股透視 — Windows 免安裝環境本機更新腳本 (PowerShell 5.1+)
    與 scripts/update_data.py 產生完全相同格式的 data/snapshot.json。
#>

[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$OutputEncoding = [System.Text.Encoding]::UTF8

$RootDir = Split-Path -Parent $PSScriptRoot
$SnapshotPath = Join-Path $RootDir "data\snapshot.json"
$TopN = 30
$UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36"

$OverseasRegex = '國外|海外|跨國|美國|日本|中國|香港|越南|歐洲|印度|全球|韓國|英國|澳洲|東南亞|債券|公債|公司債|美債|金融債|電信債|科技債|投等債|非投等|高收益|期貨|黃金|原油|白銀|黃豆|銅|比特幣|虛擬|不動產|REIT|NASDAQ|S&P|費城|道瓊|日經|恆生|滬深|MSCI世界|標普|那斯達克|富時|羅素|航運期|正2|反1'
$DomesticNameRegex = '台灣|臺灣|台股|台50|台ESG|高股息|高息|科技優息|半導體|公司治理'

function Get-Utf8String([string]$url, [string]$referer = "") {
    $wc = New-Object System.Net.WebClient
    $wc.Encoding = [System.Text.Encoding]::UTF8
    $wc.Headers.Add("User-Agent", $UA)
    if ($referer) { $wc.Headers.Add("Referer", $referer) }
    return $wc.DownloadString($url)
}

function Parse-DoubleOrNull($val) {
    if ($null -eq $val) { return $null }
    $s = ("$val").Trim() -replace ',', '' -replace '%', ''
    if (-not $s -or $s -in @('-', '--', '---', 'N/A', 'NaN') -or $s -match '^[Xx]') { return $null }
    $out = 0.0
    if ([double]::TryParse($s, [System.Globalization.NumberStyles]::Float, [System.Globalization.CultureInfo]::InvariantCulture, [ref]$out)) {
        return $out
    }
    return $null
}

function Convert-RocToIso([string]$raw) {
    $d = "$raw" -replace '\D', ''
    if ($d.Length -eq 7) {
        $y = [int]$d.Substring(0, 3) + 1911
        return "{0:D4}-{1}-{2}" -f $y, $d.Substring(3, 2), $d.Substring(5, 2)
    }
    if ($d.Length -eq 8) {
        return "{0}-{1}-{2}" -f $d.Substring(0, 4), $d.Substring(4, 2), $d.Substring(6, 2)
    }
    return ""
}

function Clean-EtfName([string]$name) {
    $s = ("$name") -replace '\(.*$', '' -replace '（.*$', ''
    return $s.Trim()
}

# Load previous snapshot for safe fallback
$prevFunds = @{}
$prevQuotes = $null
if (Test-Path $SnapshotPath) {
    try {
        $prevObj = Get-Content -Path $SnapshotPath -Raw -Encoding UTF8 | ConvertFrom-Json
        if ($prevObj.funds) {
            foreach ($p in $prevObj.funds.PSObject.Properties) { $prevFunds[$p.Name] = $p.Value }
        }
        $prevQuotes = $prevObj.quotes
    } catch {}
}

Write-Host "[1/4] Fetching live ETF AUM from TWSE all_etf.txt ..."
$allEtf = (Get-Utf8String "https://mis.twse.com.tw/stock/data/all_etf.txt" "https://mis.twse.com.tw/stock/etf_nav.jsp?ex=tse") | ConvertFrom-Json
$aumMap = @{}
foreach ($grp in $allEtf.a1) {
    $refUrl = "$($grp.refURL)".Trim()
    foreach ($m in $grp.msgArray) {
        $code = "$($m.a)".Trim()
        if (-not $code) { continue }
        $units = Parse-DoubleOrNull $m.c
        $nav = Parse-DoubleOrNull $m.h
        if ($null -eq $nav) { $nav = Parse-DoubleOrNull $m.f }
        $price = Parse-DoubleOrNull $m.e
        $aumYi = if ($units -gt 0 -and $nav -gt 0) { [math]::Round(($units * $nav) / 1e8, 2) } else { 0.0 }
        $aumMap[$code] = [ordered]@{
            code      = $code
            name      = Clean-EtfName $m.b
            aumYi     = $aumYi
            nav       = if ($null -ne $nav) { [math]::Round($nav, 4) } else { $null }
            price     = if ($null -ne $price) { [math]::Round($price, 2) } else { $null }
            date      = Convert-RocToIso $m.i
            issuerUrl = $refUrl
        }
    }
}
Write-Host "      Loaded $($aumMap.Count) ETFs from all_etf.txt"

Write-Host "[2/4] Fetching listed ETF catalog from TWSE t187ap47_L ..."
$t187 = (Get-Utf8String "https://openapi.twse.com.tw/v1/opendata/t187ap47_L") | ConvertFrom-Json
$twseCodes = @{}
$candidates = @()

foreach ($item in $t187) {
    $code = "$($item.'基金代號')".Trim()
    if (-not $code) { continue }
    $twseCodes[$code] = $true
    $fundType = "$($item.'基金類型')".Trim()
    $hasForeign = "$($item.'是否包含國外成分股')".Trim()
    $shortName = Clean-EtfName $item.'基金簡稱'
    $fullName = "$($item.'基金中文名稱')".Trim()
    $indexName = "$($item.'標的指數/追蹤指數名稱')".Trim()
    if ($indexName -in @('不適用', 'NA', '-')) { $indexName = "" }

    $isDomesticType = ($fundType -match '國內') -and ($fundType -notmatch '國外')
    $isEquity = (($fundType -match '股票') -or ($fundType -match '指數股票型')) -and ($fundType -notmatch '債券|槓桿|反向|期貨')
    $isForeignFlag = ($hasForeign -eq '是')
    $isLevOrBond = ($code -match '[BLRUK]$')

    if (-not ($isDomesticType -and $isEquity -and (-not $isForeignFlag) -and (-not $isLevOrBond))) {
        continue
    }
    if (-not $aumMap.ContainsKey($code) -or $aumMap[$code].aumYi -le 0) { continue }
    $ai = $aumMap[$code]
    $strategy = if (($fundType -match '主動') -or ($code -match 'A$')) { "主動式" } else { "被動式" }
    $candidates += [PSCustomObject]@{
        code        = $code
        name        = if ($shortName) { $shortName } else { $ai.name }
        fullName    = if ($fullName) { $fullName } else { $shortName }
        indexName   = $indexName
        strategy    = $strategy
        market      = "上市"
        aumYi       = $ai.aumYi
        nav         = $ai.nav
        rankingDate = $ai.date
        issuerUrl   = $ai.issuerUrl
    }
}

# Include OTC domestic equity ETFs (e.g., 00888)
foreach ($code in $aumMap.Keys) {
    if ($twseCodes.ContainsKey($code)) { continue }
    if ($code -match '[BLRUK]$') { continue }
    $ai = $aumMap[$code]
    if ($ai.aumYi -le 0) { continue }
    if (($ai.name -replace '中國信託', '') -match $OverseasRegex) { continue }
    if ($ai.name -notmatch $DomesticNameRegex) { continue }
    $candidates += [PSCustomObject]@{
        code        = $code
        name        = $ai.name
        fullName    = $ai.name
        indexName   = ""
        strategy    = if ($code -match 'A$') { "主動式" } else { "被動式" }
        market      = "上櫃"
        aumYi       = $ai.aumYi
        nav         = $ai.nav
        rankingDate = $ai.date
        issuerUrl   = $ai.issuerUrl
    }
}

$topEtfs = $candidates | Sort-Object aumYi -Descending | Select-Object -First $TopN
Write-Host "      Selected Top $($topEtfs.Count) domestic Taiwan equity ETFs by AUM"

Write-Host "[3/4] Fetching complete daily holdings for Top $TopN ETFs ..."
$fundsOut = [ordered]@{}
$updatedCount = 0
$fallbackFunds = @()
$heldTickers = @{}
$rank = 0

foreach ($item in $topEtfs) {
    $rank++
    $code = $item.code
    $parsed = $null

    foreach ($suffix in @("TW", "TWO")) {
        $url = "https://www.moneydj.com/ETF/X/Basic/Basic0007B.xdjhtm?etfid=$code.$suffix"
        try {
            $html = Get-Utf8String $url
        } catch {
            continue
        }
        $asOf = ""
        if ($html -match '資料日期[：:]\s*(\d{4})/(\d{2})/(\d{2})') {
            $asOf = "$($matches[1])-$($matches[2])-$($matches[3])"
        }
        # Locate the main holdings table containing 個股名稱 and 投資比例
        $tableMatches = [regex]::Matches($html, '<table[^>]*>.*?</table>', [System.Text.RegularExpressions.RegexOptions]::Singleline)
        $targetHtml = ""
        foreach ($tm in $tableMatches) {
            if ($tm.Value -match '個股名稱' -and $tm.Value -match '投資比例') {
                $targetHtml = $tm.Value
                break
            }
        }
        if (-not $targetHtml) { continue }

        $stocks = New-Object System.Collections.ArrayList
        $derivatives = New-Object System.Collections.ArrayList
        $seenTicker = @{}

        $trMatches = [regex]::Matches($targetHtml, '<tr[^>]*>(.*?)</tr>', [System.Text.RegularExpressions.RegexOptions]::Singleline)
        foreach ($tr in $trMatches) {
            $tdMatches = [regex]::Matches($tr.Groups[1].Value, '<td[^>]*>(.*?)</td>', [System.Text.RegularExpressions.RegexOptions]::Singleline)
            if ($tdMatches.Count -lt 2) { continue }
            $nameCell = ($tdMatches[0].Groups[1].Value -replace '<[^>]+>', '' -replace '&nbsp;', ' ' -replace '\s+', ' ').Trim()
            $wtText = ($tdMatches[1].Groups[1].Value -replace '<[^>]+>', '' -replace '&nbsp;', ' ').Trim()
            $wt = Parse-DoubleOrNull $wtText
            if ($null -eq $wt -or $wt -lt 0) { continue }

            if ($nameCell -match '^(.+?)\(([A-Z0-9]+)\.(TW|TWO|TF)\)$') {
                $secName = $matches[1].Trim()
                $ticker = $matches[2].Trim()
                $mkt = $matches[3].Trim()
                if ($mkt -eq 'TF') {
                    [void]$derivatives.Add([PSCustomObject]@{ t = $ticker; n = $secName; w = [math]::Round($wt, 4) })
                } else {
                    if ($seenTicker.ContainsKey($ticker)) { continue }
                    $seenTicker[$ticker] = $true
                    if ($wt -gt 0) {
                        [void]$stocks.Add([PSCustomObject]@{ t = $ticker; n = $secName; w = [math]::Round($wt, 4) })
                    }
                }
            }
        }

        if ($stocks.Count -gt 0) {
            $sortedStockObjs = @($stocks | Sort-Object w -Descending)
            $cleanStocks = New-Object System.Collections.ArrayList
            $stockSumRaw = 0.0
            foreach ($so in $sortedStockObjs) {
                $stockSumRaw += $so.w
                [void]$cleanStocks.Add([object[]]@([string]$so.t, [string]$so.n, [double]$so.w))
            }
            $cleanDerivs = New-Object System.Collections.ArrayList
            $derivSumRaw = 0.0
            foreach ($do in $derivatives) {
                $derivSumRaw += $do.w
                [void]$cleanDerivs.Add([object[]]@([string]$do.t, [string]$do.n, [double]$do.w))
            }
            $stockSum = [math]::Round($stockSumRaw, 2)
            $derivSum = [math]::Round($derivSumRaw, 2)
            $cashOther = [math]::Round([math]::Max(0.0, 100.0 - $stockSum - $derivSum), 2)

            $parsed = [ordered]@{
                code           = [string]$code
                name           = [string]$item.name
                fullName       = [string]$item.fullName
                indexName      = [string]$item.indexName
                strategy       = [string]$item.strategy
                market         = [string]$item.market
                aumYi          = [double]$item.aumYi
                aumRank        = [int]$rank
                nav            = $item.nav
                rankingDate    = [string]$item.rankingDate
                issuerUrl      = [string]$item.issuerUrl
                date           = [string]$asOf
                complete       = [bool]($stockSum -ge 65.0 -and $cleanStocks.Count -ge 15)
                stocks         = $cleanStocks
                stockWeightSum = [double]$stockSum
                derivatives    = $cleanDerivs
                derivativesSum = [double]$derivSum
                cashOrOther    = [double]$cashOther
                source         = "MoneyDJ 全部持股 / 投信每日申報"
                url            = [string]$url
            }
            break
        }
    }

    if ($null -ne $parsed) {
        $fundsOut[$code] = $parsed
        $updatedCount++
        foreach ($s in $parsed.stocks) { $heldTickers[$s[0]] = $true }
        Write-Host ("      [OK] #{0:D2} {1,-6} {2,-12} AUM={3,8:F2}億 | {4,3}檔 ({5,5:F2}%) | {6}" -f $rank, $code, $item.name, $item.aumYi, $parsed.stocks.Count, $parsed.stockWeightSum, $parsed.date)
    } elseif ($prevFunds.ContainsKey($code)) {
        $fundsOut[$code] = $prevFunds[$code]
        foreach ($s in $prevFunds[$code].stocks) { $heldTickers[$s[0]] = $true }
        $fallbackFunds += $code
        Write-Host "      [FALLBACK] $code kept previous snapshot"
    } else {
        $fallbackFunds += $code
        Write-Host "      [MISS] $code no holdings found"
    }
    Start-Sleep -Milliseconds 180
}

Write-Host "[4/4] Fetching daily closing quotes (TWSE + TPEx) ..."
$returns = [ordered]@{}
$prices = [ordered]@{}
$twseDate = ""
$tpexDate = ""

try {
    $twseRows = (Get-Utf8String "https://openapi.twse.com.tw/v1/exchangeReport/STOCK_DAY_ALL") | ConvertFrom-Json
    foreach ($row in $twseRows) {
        $c = "$($row.Code)".Trim()
        if (-not $twseDate -and $row.Date) { $twseDate = Convert-RocToIso $row.Date }
        if (-not $heldTickers.ContainsKey($c)) { continue }
        $close = Parse-DoubleOrNull $row.ClosingPrice
        $chg = Parse-DoubleOrNull $row.Change
        if ($null -ne $close -and $close -gt 0) {
            $prices[$c] = [math]::Round($close, 2)
            if ($null -ne $chg) {
                $prevP = $close - $chg
                if ($prevP -gt 0) { $returns[$c] = [math]::Round(($chg / $prevP) * 100.0, 4) }
            }
        }
    }
} catch {
    Write-Warning "TWSE quote fetch failed: $($_.Exception.Message)"
}

try {
    $tpexRows = (Get-Utf8String "https://www.tpex.org.tw/openapi/v1/tpex_mainboard_daily_close_quotes") | ConvertFrom-Json
    foreach ($row in $tpexRows) {
        $c = "$($row.SecuritiesCompanyCode)".Trim()
        if (-not $tpexDate -and $row.Date) { $tpexDate = Convert-RocToIso $row.Date }
        if (-not $heldTickers.ContainsKey($c) -or $returns.Contains($c)) { continue }
        $close = Parse-DoubleOrNull $row.Close
        $chg = Parse-DoubleOrNull $row.Change
        if ($null -ne $close -and $close -gt 0) {
            $prices[$c] = [math]::Round($close, 2)
            if ($null -ne $chg) {
                $prevP = $close - $chg
                if ($prevP -gt 0) { $returns[$c] = [math]::Round(($chg / $prevP) * 100.0, 4) }
            }
        }
    }
} catch {
    Write-Warning "TPEx quote fetch failed: $($_.Exception.Message)"
}

$quoteDates = @($twseDate, $tpexDate) | Where-Object { $_ } | Sort-Object -Descending
$quotesOut = if ($returns.Count -gt 0) {
    [ordered]@{
        date     = if ($quoteDates.Count -gt 0) { $quoteDates[0] } else { "" }
        twseDate = $twseDate
        tpexDate = $tpexDate
        returns  = $returns
        prices   = $prices
    }
} elseif ($null -ne $prevQuotes) {
    $prevQuotes
} else {
    [ordered]@{ date = ""; twseDate = ""; tpexDate = ""; returns = @{}; prices = @{} }
}

$rankDates = @($fundsOut.Values | ForEach-Object { $_.rankingDate } | Where-Object { $_ } | Sort-Object -Descending)
$holdDates = @($fundsOut.Values | ForEach-Object { $_.date } | Where-Object { $_ } | Sort-Object -Descending)
$activeCount = @($fundsOut.Values | Where-Object { $_.strategy -eq '主動式' }).Count
$passiveCount = @($fundsOut.Values | Where-Object { $_.strategy -eq '被動式' }).Count
$completeCount = @($fundsOut.Values | Where-Object { $_.complete -eq $true }).Count

$snapshot = [ordered]@{
    generatedAt       = (Get-Date).ToString("yyyy-MM-ddTHH:mm:sszzz")
    topN              = $TopN
    rankingDate       = if ($rankDates.Count -gt 0) { $rankDates[0] } else { "" }
    latestHoldingDate = if ($holdDates.Count -gt 0) { $holdDates[0] } else { "" }
    quotes            = $quotesOut
    funds             = $fundsOut
    stats             = [ordered]@{
        totalFunds    = $fundsOut.Count
        activeCount   = $activeCount
        passiveCount  = $passiveCount
        completeCount = $completeCount
        uniqueStocks  = $heldTickers.Count
        quotedStocks  = $returns.Count
        updatedFunds  = $updatedCount
        fallbackFunds = $fallbackFunds
    }
}

function Escape-JsonString([string]$s) {
    $sb = New-Object System.Text.StringBuilder
    [void]$sb.Append('"')
    foreach ($ch in $s.ToCharArray()) {
        switch ([int]$ch) {
            34 { [void]$sb.Append('\"') }
            92 { [void]$sb.Append('\\') }
            8  { [void]$sb.Append('\b') }
            12 { [void]$sb.Append('\f') }
            10 { [void]$sb.Append('\n') }
            13 { [void]$sb.Append('\r') }
            9  { [void]$sb.Append('\t') }
            default {
                if ([int]$ch -lt 32) {
                    [void]$sb.Append(('\u{0:x4}' -f [int]$ch))
                } else {
                    [void]$sb.Append($ch)
                }
            }
        }
    }
    [void]$sb.Append('"')
    return $sb.ToString()
}

function ConvertTo-PureJson($obj) {
    if ($null -eq $obj) { return "null" }
    if ($obj -is [bool]) { return $(if ($obj) { "true" } else { "false" }) }
    if ($obj -is [string]) { return Escape-JsonString $obj }
    if ($obj -is [int] -or $obj -is [long] -or $obj -is [double] -or $obj -is [decimal] -or $obj -is [float]) {
        return ([System.Convert]::ToString($obj, [System.Globalization.CultureInfo]::InvariantCulture))
    }
    if ($obj -is [System.Collections.IDictionary]) {
        $pairs = New-Object System.Collections.Generic.List[string]
        foreach ($k in $obj.Keys) {
            $pairs.Add((Escape-JsonString ([string]$k)) + ":" + (ConvertTo-PureJson $obj[$k]))
        }
        return "{" + ($pairs -join ",") + "}"
    }
    if ($obj -is [System.Collections.IEnumerable]) {
        $items = New-Object System.Collections.Generic.List[string]
        foreach ($it in $obj) {
            $items.Add((ConvertTo-PureJson $it))
        }
        return "[" + ($items -join ",") + "]"
    }
    return Escape-JsonString ([string]$obj)
}

$dataDir = Split-Path -Parent $SnapshotPath
if (-not (Test-Path $dataDir)) { New-Item -ItemType Directory -Path $dataDir -Force | Out-Null }

$jsonText = ConvertTo-PureJson $snapshot
[System.IO.File]::WriteAllText($SnapshotPath, $jsonText, (New-Object System.Text.UTF8Encoding($false)))

$kb = [math]::Round((Get-Item $SnapshotPath).Length / 1024, 1)
Write-Host "`nDone! Wrote $SnapshotPath ($kb KB) — $completeCount/$($fundsOut.Count) complete, $($returns.Count)/$($heldTickers.Count) stocks quoted."
