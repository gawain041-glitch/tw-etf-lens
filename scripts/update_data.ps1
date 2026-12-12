<#
.SYNOPSIS
    台股 ETF 持股透視 & 競品觀測站 — Windows 本機更新腳本 (PowerShell 5.1+)
    包含：
    - 規模採用當日單位數 × 當日預估淨值 (f)，並計算同源前日規模 (c-d)×h 與單日淨申贖 (d×f)
    - 完整擷取現股(含股數)、期貨多空(含無尾碼個股期貨)、選擇權(含負權重賣出買權)與公告現金(Basic0007)
    - 上市(MI_INDEX)/上櫃(TPEx) 分市場收盤日與除權息標記 (excludedReasons)
    - 自動歸檔 data/history/YYYY-MM-DD.json 與 index.json
#>

[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$OutputEncoding = [System.Text.Encoding]::UTF8

$RootDir = Split-Path -Parent $PSScriptRoot
$SnapshotPath = Join-Path $RootDir "data\snapshot.json"
$HistoryDir = Join-Path $RootDir "data\history"
$HistoryIndexPath = Join-Path $HistoryDir "index.json"
$TopN = 100
$MaxHistoryDays = 60
$RequestDelayMs = 450
$UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36"

$OverseasRegex = '國外|海外|跨國|美國|日本|中國|香港|越南|歐洲|印度|全球|韓國|英國|澳洲|東南亞|債券|公債|公司債|美債|金融債|電信債|科技債|投等債|非投等|高收益|期貨|黃金|原油|白銀|黃豆|銅|比特幣|虛擬|不動產|REIT|NASDAQ|S&P|費城|道瓊|日經|恆生|滬深|MSCI世界|標普|那斯達克|富時|羅素|航運期|正2|反1'
$DomesticNameRegex = '台灣|臺灣|台股|台50|台ESG|高股息|高息|科技優息|半導體|公司治理'

$IssuerDomains = @(
    @("yuantaetfs.com", "元大投信"),
    @("yuantafunds.com", "元大投信"),
    @("cathaysite.com.tw", "國泰投信"),
    @("capitalfund.com.tw", "群益投信"),
    @("fsit.com.tw", "富邦投信"),
    @("ezmoney.com.tw", "統一投信"),
    @("kgifund.com.tw", "凱基投信"),
    @("ctbcinvestments.com", "中國信託投信"),
    @("uobam.com.tw", "大華銀投信"),
    @("fhtrust.com.tw", "復華投信"),
    @("nomurafunds.com.tw", "野村投信"),
    @("sinopac.com", "永豐投信"),
    @("fsitc.com.tw", "第一金投信"),
    @("megafunds.com.tw", "兆豐投信"),
    @("taishinfund.com.tw", "台新投信"),
    @("skit.com.tw", "新光投信"),
    @("allianzgi.com", "安聯投信"),
    @("am.jpmorgan.com", "摩根投信"),
    @("abfunds.com.tw", "聯博投信"),
    @("ftft.com.tw", "富蘭克林華美投信"),
    @("schroders.com", "施羅德投信"),
    @("pgim.com", "保德信投信"),
    @("hnitc.com.tw", "華南永昌投信"),
    @("eastspring.com", "瀚亞投信"),
    @("pinebridge.com", "柏瑞投信"),
    @("blackrock.com", "貝萊德投信"),
    @("nb.com", "路博邁投信"),
    @("hsbc.com", "匯豐投信"),
    @("manulife", "宏利投信"),
    @("jsfunds.com.tw", "日盛投信"),
    @("usitc.com.tw", "聯邦投信")
)

$IssuerPrefixes = @(
    @("元大", "元大投信"), @("國泰", "國泰投信"), @("群益", "群益投信"),
    @("富邦", "富邦投信"), @("統一", "統一投信"), @("凱基", "凱基投信"),
    @("中國信託", "中國信託投信"), @("中信", "中國信託投信"),
    @("大華銀", "大華銀投信"), @("大華", "大華銀投信"),
    @("復華", "復華投信"), @("野村", "野村投信"), @("永豐", "永豐投信"),
    @("第一金", "第一金投信"), @("兆豐", "兆豐投信"), @("台新", "台新投信"),
    @("新光", "新光投信"), @("安聯", "安聯投信"), @("摩根", "摩根投信"),
    @("聯博", "聯博投信"), @("富蘭克林華美", "富蘭克林華美投信"), @("FT", "富蘭克林華美投信"),
    @("玉山", "玉山投信"), @("施羅德", "施羅德投信"), @("保德信", "保德信投信"),
    @("華南永昌", "華南永昌投信"), @("華南", "華南永昌投信"), @("瀚亞", "瀚亞投信"),
    @("柏瑞", "柏瑞投信"), @("貝萊德", "貝萊德投信"), @("路博邁", "路博邁投信"),
    @("匯豐", "匯豐投信"), @("宏利", "宏利投信"), @("日盛", "日盛投信"),
    @("聯邦", "聯邦投信")
)

function Resolve-Issuer([string]$issuerUrl, [string]$name, [string]$fullName = "") {
    $u = "$issuerUrl".ToLowerInvariant()
    foreach ($pair in $IssuerDomains) {
        if ($u.Contains($pair[0])) { return $pair[1] }
    }
    $cleaned = ("$name").Trim() -replace '^主動', ''
    foreach ($cand in @($cleaned, ("$fullName").Trim())) {
        foreach ($pair in $IssuerPrefixes) {
            if ($cand.StartsWith($pair[0])) { return $pair[1] }
        }
    }
    return "其他投信"
}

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
                if ([int]$ch -lt 32) { [void]$sb.Append(('\u{0:x4}' -f [int]$ch)) }
                else { [void]$sb.Append($ch) }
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

function Fetch-MoneyDjCash([string]$code, [string]$suffix) {
    $url = "https://www.moneydj.com/ETF/X/Basic/Basic0007.xdjhtm?etfid=$code.$suffix"
    try {
        $html = Get-Utf8String $url
    } catch {
        return $null
    }
    $tbls = [regex]::Matches($html, '<table[^>]*>.*?</table>', [System.Text.RegularExpressions.RegexOptions]::Singleline)
    foreach ($t in $tbls) {
        if ($t.Value -notmatch '現金' -or $t.Value -notmatch '比例') { continue }
        $trs = [regex]::Matches($t.Value, '<tr[^>]*>(.*?)</tr>', [System.Text.RegularExpressions.RegexOptions]::Singleline)
        foreach ($tr in $trs) {
            $cells = [regex]::Matches($tr.Groups[1].Value, '<t[dh][^>]*>(.*?)</t[dh]>', [System.Text.RegularExpressions.RegexOptions]::Singleline)
            $vals = @()
            foreach ($c in $cells) {
                $vals += ($c.Groups[1].Value -replace '<[^>]+>', '' -replace '&nbsp;', ' ' -replace '\s+', ' ').Trim()
            }
            for ($i = 0; $i -lt $vals.Count; $i++) {
                if ($vals[$i] -eq '現金') {
                    for ($j = $vals.Count - 1; $j -gt $i; $j--) {
                        $v = Parse-DoubleOrNull $vals[$j]
                        if ($null -ne $v -and $v -ge -50.0 -and $v -le 100.0) {
                            return [math]::Round($v, 2)
                        }
                    }
                }
            }
        }
    }
    return $null
}

$prevFunds = @{}
$prevQuotes = $null
if (Test-Path $SnapshotPath) {
    try {
        $prevObj = [System.IO.File]::ReadAllText($SnapshotPath, [System.Text.Encoding]::UTF8) | ConvertFrom-Json
        if ($prevObj.funds) {
            foreach ($p in $prevObj.funds.PSObject.Properties) { $prevFunds[$p.Name] = $p.Value }
        }
        $prevQuotes = $prevObj.quotes
    } catch {}
}

Write-Host "[1/5] Fetching live ETF AUM, units & net flows from TWSE all_etf.txt ..."
$allEtf = (Get-Utf8String "https://mis.twse.com.tw/stock/data/all_etf.txt" "https://mis.twse.com.tw/stock/etf_nav.jsp?ex=tse") | ConvertFrom-Json
$aumMap = @{}
foreach ($grp in $allEtf.a1) {
    $refUrl = "$($grp.refURL)".Trim()
    foreach ($m in $grp.msgArray) {
        $code = "$($m.a)".Trim()
        if (-not $code) { continue }
        $units = Parse-DoubleOrNull $m.c
        if ($null -eq $units) { $units = 0.0 }
        $unitChange = Parse-DoubleOrNull $m.d
        $estNav = Parse-DoubleOrNull $m.f
        $prevNav = Parse-DoubleOrNull $m.h
        $price = Parse-DoubleOrNull $m.e
        $navDate = Convert-RocToIso $m.i
        $navTime = "$($m.j)".Trim()

        $navUsed = 0.0
        $aumBasis = "無淨值資料"
        if ($null -ne $estNav -and $estNav -gt 0) {
            $navUsed = $estNav
            $aumBasis = if ($navDate) { "當日單位數×預估淨值 ($navDate)" } else { "當日單位數×預估淨值" }
        } elseif ($null -ne $prevNav -and $prevNav -gt 0) {
            $navUsed = $prevNav
            $aumBasis = "當日單位數×前日淨值 (待公告當日淨值)"
        }

        $aumYi = if ($units -gt 0 -and $navUsed -gt 0) { [math]::Round(($units * $navUsed) / 1e8, 2) } else { 0.0 }
        $netFlowYi = if ($null -ne $unitChange -and $navUsed -gt 0) { [math]::Round(($unitChange * $navUsed) / 1e8, 2) } else { $null }
        $aumPrevYi = $null
        $aumDayDeltaYi = $null
        if ($null -ne $unitChange -and $null -ne $prevNav -and $prevNav -gt 0 -and $units -gt 0) {
            $prevUnits = $units - $unitChange
            if ($prevUnits -gt 0) {
                $aumPrevYi = [math]::Round(($prevUnits * $prevNav) / 1e8, 2)
                if ($aumYi -gt 0) { $aumDayDeltaYi = [math]::Round($aumYi - $aumPrevYi, 2) }
            }
        }

        $aumMap[$code] = [ordered]@{
            code          = $code
            name          = Clean-EtfName $m.b
            aumYi         = $aumYi
            aumPrevYi     = $aumPrevYi
            aumDayDeltaYi = $aumDayDeltaYi
            aumBasis      = $aumBasis
            units         = [long][math]::Round($units)
            unitChange    = if ($null -ne $unitChange) { [long][math]::Round($unitChange) } else { $null }
            netFlowYi     = $netFlowYi
            nav           = if ($navUsed -gt 0) { [math]::Round($navUsed, 4) } else { $null }
            navPrev       = if ($null -ne $prevNav -and $prevNav -gt 0) { [math]::Round($prevNav, 4) } else { $null }
            navDate       = $navDate
            navTime       = $navTime
            price         = if ($null -ne $price) { [math]::Round($price, 2) } else { $null }
            date          = $navDate
            issuerUrl     = $refUrl
        }
    }
}
Write-Host "      Loaded $($aumMap.Count) ETFs from all_etf.txt"

Write-Host "[2/5] Fetching listed ETF catalog from TWSE t187ap47_L ..."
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
    $finalName = if ($shortName) { $shortName } else { $ai.name }
    $finalFull = if ($fullName) { $fullName } else { $finalName }
    $candidates += [PSCustomObject]@{
        code          = $code
        name          = $finalName
        fullName      = $finalFull
        issuer        = Resolve-Issuer $ai.issuerUrl $finalName $finalFull
        indexName     = $indexName
        strategy      = $strategy
        market        = "上市"
        aumYi         = $ai.aumYi
        aumPrevYi     = $ai.aumPrevYi
        aumDayDeltaYi = $ai.aumDayDeltaYi
        aumBasis      = $ai.aumBasis
        units         = $ai.units
        unitChange    = $ai.unitChange
        netFlowYi     = $ai.netFlowYi
        nav           = $ai.nav
        navPrev       = $ai.navPrev
        navDate       = $ai.navDate
        navTime       = $ai.navTime
        rankingDate   = $ai.date
        issuerUrl     = $ai.issuerUrl
    }
}

foreach ($code in $aumMap.Keys) {
    if ($twseCodes.ContainsKey($code)) { continue }
    if ($code -match '[BLRUK]$') { continue }
    $ai = $aumMap[$code]
    if ($ai.aumYi -le 0) { continue }
    if (($ai.name -replace '中國信託', '') -match $OverseasRegex) { continue }
    if ($ai.name -notmatch $DomesticNameRegex) { continue }
    $candidates += [PSCustomObject]@{
        code          = $code
        name          = $ai.name
        fullName      = $ai.name
        issuer        = Resolve-Issuer $ai.issuerUrl $ai.name $ai.name
        indexName     = ""
        strategy      = if ($code -match 'A$') { "主動式" } else { "被動式" }
        market        = "上櫃"
        aumYi         = $ai.aumYi
        aumPrevYi     = $ai.aumPrevYi
        aumDayDeltaYi = $ai.aumDayDeltaYi
        aumBasis      = $ai.aumBasis
        units         = $ai.units
        unitChange    = $ai.unitChange
        netFlowYi     = $ai.netFlowYi
        nav           = $ai.nav
        navPrev       = $ai.navPrev
        navDate       = $ai.navDate
        navTime       = $ai.navTime
        rankingDate   = $ai.date
        issuerUrl     = $ai.issuerUrl
    }
}

$topEtfs = $candidates | Sort-Object aumYi -Descending | Select-Object -First $TopN
# Fix issuer feeds (e.g. SinoPac) that echo today's NAV into navPrev (f == h): fall back to archived prior day NAV
$currRankDate = (@($topEtfs | ForEach-Object { $_.rankingDate } | Where-Object { $_ } | Sort-Object -Descending) | Select-Object -First 1)
$priorDayFunds = @{}
if (Test-Path $HistoryDir) {
    $priorFiles = @(Get-ChildItem -Path $HistoryDir -Filter "*.json" -File | Where-Object { $_.BaseName -match '^\d{4}-\d{2}-\d{2}$' -and (-not $currRankDate -or $_.BaseName -lt $currRankDate) } | Sort-Object BaseName -Descending)
    if ($priorFiles.Count -gt 0) {
        try {
            $pDoc = [System.IO.File]::ReadAllText($priorFiles[0].FullName, [System.Text.Encoding]::UTF8) | ConvertFrom-Json
            foreach ($fp in $pDoc.funds.PSObject.Properties) { $priorDayFunds[$fp.Name] = $fp.Value }
        } catch {}
    }
}
foreach ($it in $topEtfs) {
    if ($null -ne $it.nav -and $null -ne $it.navPrev -and [math]::Abs($it.nav - $it.navPrev) -le 1e-6) {
        $pf = if ($priorDayFunds.ContainsKey($it.code)) { $priorDayFunds[$it.code] } elseif ($prevFunds.ContainsKey($it.code)) { $prevFunds[$it.code] } else { $null }
        $fbNav = $null
        if ($null -ne $pf) {
            $pfDate = if ($pf.navDate) { "$($pf.navDate)" } else { "$($pf.rankingDate)" }
            $cand = Parse-DoubleOrNull $pf.nav
            if ($null -ne $cand -and $cand -gt 0 -and $pfDate -and $it.navDate -and $pfDate -lt $it.navDate) {
                $fbNav = [math]::Round($cand, 4)
            }
        }
        if ($null -ne $fbNav -and $it.units -gt 0) {
            $prevUnits = $it.units - $(if ($null -ne $it.unitChange) { $it.unitChange } else { 0 })
            if ($prevUnits -gt 0) {
                $it.navPrev = $fbNav
                $it.aumPrevYi = [math]::Round(($prevUnits * $fbNav) / 1e8, 2)
                $it.aumDayDeltaYi = [math]::Round($it.aumYi - $it.aumPrevYi, 2)
                continue
            }
        }
        $it.aumPrevYi = $null
        $it.aumDayDeltaYi = $null
    }
}
Write-Host "      Selected Top $($topEtfs.Count) domestic Taiwan equity ETFs by AUM"

Write-Host "[3/5] Fetching complete daily holdings, futures, options & cash for Top $TopN ETFs ..."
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
        $futures = New-Object System.Collections.ArrayList
        $options = New-Object System.Collections.ArrayList
        $otherPos = New-Object System.Collections.ArrayList
        $seenTicker = @{}

        $trMatches = [regex]::Matches($targetHtml, '<tr[^>]*>(.*?)</tr>', [System.Text.RegularExpressions.RegexOptions]::Singleline)
        foreach ($tr in $trMatches) {
            $tdMatches = [regex]::Matches($tr.Groups[1].Value, '<td[^>]*>(.*?)</td>', [System.Text.RegularExpressions.RegexOptions]::Singleline)
            if ($tdMatches.Count -lt 2) { continue }
            $nameCell = ($tdMatches[0].Groups[1].Value -replace '<[^>]+>', '' -replace '&nbsp;', ' ' -replace '\s+', ' ').Trim()
            $wtText = ($tdMatches[1].Groups[1].Value -replace '<[^>]+>', '' -replace '&nbsp;', ' ').Trim()
            $qtyText = if ($tdMatches.Count -ge 3) { ($tdMatches[2].Groups[1].Value -replace '<[^>]+>', '' -replace '&nbsp;', ' ').Trim() } else { "" }
            $wt = Parse-DoubleOrNull $wtText
            $qtyD = Parse-DoubleOrNull $qtyText
            $qtyNum = if ($null -ne $qtyD) { [long][math]::Round($qtyD) } else { $null }
            if (-not $nameCell -or $null -eq $wt -or [math]::Abs($wt) -lt 1e-9) { continue }

            if ($nameCell -match '^(.+?)\(([A-Z0-9]+)\.(TW|TWO|TF)\)$') {
                $secName = $matches[1].Trim()
                $ticker = $matches[2].Trim()
                $mkt = $matches[3].Trim()
                if ($mkt -eq 'TF') {
                    if ($secName -match '選擇權|買權|賣權') {
                        [void]$options.Add([PSCustomObject]@{ t = $ticker; n = $secName; w = [math]::Round($wt, 4); q = $qtyNum })
                    } else {
                        [void]$futures.Add([PSCustomObject]@{ t = $ticker; n = $secName; w = [math]::Round($wt, 4); q = $qtyNum })
                    }
                } else {
                    if ($seenTicker.ContainsKey($ticker)) { continue }
                    $seenTicker[$ticker] = $true
                    if ($wt -gt 0) {
                        [void]$stocks.Add([PSCustomObject]@{ t = $ticker; n = $secName; w = [math]::Round($wt, 4); q = $qtyNum })
                    }
                }
            } else {
                if ($nameCell -match '選擇權|買權|賣權') {
                    [void]$options.Add([PSCustomObject]@{ t = "OPT:$nameCell"; n = $nameCell; w = [math]::Round($wt, 4); q = $qtyNum })
                } elseif ($nameCell -match '期貨|期') {
                    [void]$futures.Add([PSCustomObject]@{ t = "FUT:$nameCell"; n = $nameCell; w = [math]::Round($wt, 4); q = $qtyNum })
                } else {
                    [void]$otherPos.Add([PSCustomObject]@{ t = "OTH:$nameCell"; n = $nameCell; w = [math]::Round($wt, 4); q = $qtyNum })
                }
            }
        }

        if ($stocks.Count -gt 0) {
            $sortedStockObjs = @($stocks | Sort-Object w -Descending)
            $cleanStocks = New-Object System.Collections.ArrayList
            $stockSumRaw = 0.0
            foreach ($so in $sortedStockObjs) {
                $stockSumRaw += $so.w
                [void]$cleanStocks.Add([object[]]@([string]$so.t, [string]$so.n, [double]$so.w, $so.q))
            }

            $sortedFutObjs = @($futures | Sort-Object { [math]::Abs($_.w) } -Descending)
            $cleanFutures = New-Object System.Collections.ArrayList
            $futLongRaw = 0.0; $futShortRaw = 0.0
            foreach ($fo in $sortedFutObjs) {
                if ($fo.w -gt 0) { $futLongRaw += $fo.w } else { $futShortRaw += $fo.w }
                [void]$cleanFutures.Add([object[]]@([string]$fo.t, [string]$fo.n, [double]$fo.w, $fo.q))
            }

            $sortedOptObjs = @($options | Sort-Object { [math]::Abs($_.w) } -Descending)
            $cleanOptions = New-Object System.Collections.ArrayList
            $optNetRaw = 0.0
            foreach ($oo in $sortedOptObjs) {
                $optNetRaw += $oo.w
                [void]$cleanOptions.Add([object[]]@([string]$oo.t, [string]$oo.n, [double]$oo.w, $oo.q))
            }

            $cleanOthers = New-Object System.Collections.ArrayList
            $otherRaw = 0.0
            foreach ($ot in $otherPos) {
                $otherRaw += $ot.w
                [void]$cleanOthers.Add([object[]]@([string]$ot.t, [string]$ot.n, [double]$ot.w, $ot.q))
            }

            $stockSum = [math]::Round($stockSumRaw, 2)
            $futLong = [math]::Round($futLongRaw, 2)
            $futShort = [math]::Round($futShortRaw, 2)
            $futNet = [math]::Round($futLongRaw + $futShortRaw, 2)
            $optNet = [math]::Round($optNetRaw, 2)
            $otherSum = [math]::Round($otherRaw, 2)

            $prevF = if ($prevFunds.ContainsKey($code)) { $prevFunds[$code] } else { $null }
            if ($null -ne $prevF -and $asOf -and "$($prevF.date)" -eq $asOf -and "$($prevF.cashCheckedDate)" -eq $asOf) {
                $cashPct = $prevF.cashPct
            } else {
                Start-Sleep -Milliseconds 150
                $cashPct = Fetch-MoneyDjCash $code $suffix
            }

            $parsed = [ordered]@{
                code              = [string]$code
                name              = [string]$item.name
                fullName          = [string]$item.fullName
                issuer            = [string]$item.issuer
                indexName         = [string]$item.indexName
                strategy          = [string]$item.strategy
                market            = [string]$item.market
                aumYi             = [double]$item.aumYi
                aumPrevYi         = $item.aumPrevYi
                aumDayDeltaYi     = $item.aumDayDeltaYi
                aumBasis          = [string]$item.aumBasis
                aumRank           = [int]$rank
                units             = $item.units
                unitChange        = $item.unitChange
                netFlowYi         = $item.netFlowYi
                nav               = $item.nav
                navPrev           = $item.navPrev
                navDate           = [string]$item.navDate
                navTime           = [string]$item.navTime
                rankingDate       = [string]$item.rankingDate
                issuerUrl         = [string]$item.issuerUrl
                date              = [string]$asOf
                complete          = [bool]($stockSum -ge 65.0 -and $cleanStocks.Count -ge 15)
                stocks            = $cleanStocks
                stockWeightSum    = [double]$stockSum
                futures           = $cleanFutures
                futuresLongSum    = [double]$futLong
                futuresShortSum   = [double]$futShort
                futuresNetSum     = [double]$futNet
                options           = $cleanOptions
                optionsNetSum     = [double]$optNet
                otherPositions    = $cleanOthers
                otherPositionsSum = [double]$otherSum
                derivatives       = $cleanFutures
                derivativesSum    = [double]$futNet
                cashPct           = $cashPct
                cashCheckedDate   = [string]$asOf
                cashSource        = if ($null -ne $cashPct) { "MoneyDJ 資產配置表" } else { "" }
                source            = "MoneyDJ 全部持股 / 投信每日申報"
                url               = [string]$url
            }
            break
        }
    }

    if ($null -ne $parsed) {
        $fundsOut[$code] = $parsed
        $updatedCount++
        foreach ($s in $parsed.stocks) { $heldTickers[$s[0]] = $true }
        $cashDisp = if ($null -ne $parsed.cashPct) { ("{0:F2}%" -f $parsed.cashPct) } else { "未揭露" }
        $dDisp = if ($null -ne $parsed.aumDayDeltaYi) { ("{0:+0.00;-0.00;0.00}" -f $parsed.aumDayDeltaYi) } else { "N/A" }
        Write-Host ("      [OK] #{0:D2} {1,-6} {2,-6} AUM={3,8:F2}億(Δ{4}) | 股{5,5:F2}% 期{6:+0.00;-0.00;0.00}% 選{7:+0.00;-0.00;0.00}% 現{8} | {9}" -f $rank, $code, $item.issuer, $item.aumYi, $dDisp, $parsed.stockWeightSum, $parsed.futuresNetSum, $parsed.optionsNetSum, $cashDisp, $parsed.date)
    } elseif ($prevFunds.ContainsKey($code)) {
        $fundsOut[$code] = $prevFunds[$code]
        foreach ($s in $prevFunds[$code].stocks) { $heldTickers[$s[0]] = $true }
        $fallbackFunds += $code
        Write-Host "      [FALLBACK] $code kept previous snapshot"
    } else {
        $fallbackFunds += $code
        Write-Host "      [MISS] $code no holdings found"
    }
    Start-Sleep -Milliseconds $RequestDelayMs
}

Write-Host "[4/5] Fetching daily closing quotes (TWSE MI_INDEX/OpenAPI + TPEx) ..."
$twseDate = ""
$twseReturns = [ordered]@{}
$twsePrices = [ordered]@{}
$twseExcluded = [ordered]@{}
$taiexReturn = $null

try {
    $mi = (Get-Utf8String "https://www.twse.com.tw/rwd/zh/afterTrading/MI_INDEX?type=ALLBUT0999&response=json") | ConvertFrom-Json
    if ($mi.stat -eq "OK") {
        $miDate = Convert-RocToIso $mi.date
        foreach ($tbl in $mi.tables) {
            if (-not $tbl.data) { continue }
            foreach ($r in $tbl.data) {
                if ($r.Count -ge 5 -and ("$($r[0])").Trim() -eq "發行量加權股價指數") {
                    $pctVal = Parse-DoubleOrNull $r[4]
                    $sTxt = ("$($r[2])" -replace '<[^>]+>', '').Trim()
                    if ($null -ne $pctVal) {
                        $taiexReturn = [math]::Round($(if ($sTxt -match '-') { -[math]::Abs($pctVal) } else { [math]::Abs($pctVal) }), 4)
                    }
                    break
                }
            }
            if ($null -ne $taiexReturn) { break }
        }
        $targetData = $null
        foreach ($tbl in $mi.tables) {
            if ($tbl.data -and $tbl.data.Count -gt 500 -and ($tbl.fields -contains "證券代號")) {
                $targetData = $tbl.data
                break
            }
        }
        if ($targetData) {
            $twseDate = $miDate
            foreach ($row in $targetData) {
                $c = "$($row[0])".Trim()
                if (-not $heldTickers.ContainsKey($c)) { continue }
                $close = Parse-DoubleOrNull $row[8]
                if ($null -eq $close -or $close -le 0) { continue }
                $twsePrices[$c] = [math]::Round($close, 2)
                $signTxt = ("$($row[9])" -replace '<[^>]+>', '').Trim()
                $diffVal = Parse-DoubleOrNull $row[10]
                if ($signTxt -match '[Xx]') {
                    $twseExcluded[$c] = "除權息"
                    continue
                }
                if ($null -eq $diffVal) { continue }
                $signedChg = if ($signTxt -match '-') { -[math]::Abs($diffVal) } elseif ($signTxt -match '\+') { [math]::Abs($diffVal) } else { 0.0 }
                $prevP = $close - $signedChg
                if ($prevP -gt 0) { $twseReturns[$c] = [math]::Round(($signedChg / $prevP) * 100.0, 4) }
            }
            Write-Host "      TWSE MI_INDEX loaded: $($twsePrices.Count) held stocks ($twseDate), $($twseExcluded.Count) ex-div"
        }
    }
} catch {
    Write-Warning "TWSE MI_INDEX fetch failed: $($_.Exception.Message)"
}

try {
    $twseRows = (Get-Utf8String "https://openapi.twse.com.tw/v1/exchangeReport/STOCK_DAY_ALL") | ConvertFrom-Json
    $oaDate = ""
    foreach ($row in $twseRows) {
        if ($row.Date) { $oaDate = Convert-RocToIso $row.Date; break }
    }
    if ($twsePrices.Count -eq 0 -or ($oaDate -and $oaDate -gt $twseDate)) {
        $twseDate = $oaDate
        $twseReturns = [ordered]@{}
        $twsePrices = [ordered]@{}
        $twseExcluded = [ordered]@{}
        foreach ($row in $twseRows) {
            $c = "$($row.Code)".Trim()
            if (-not $heldTickers.ContainsKey($c)) { continue }
            $close = Parse-DoubleOrNull $row.ClosingPrice
            $rawChg = "$($row.Change)".Trim()
            if ($null -ne $close -and $close -gt 0) {
                $twsePrices[$c] = [math]::Round($close, 2)
                if ($rawChg -match '^[Xx]') {
                    $twseExcluded[$c] = "除權息"
                    continue
                }
                $chg = Parse-DoubleOrNull $rawChg
                if ($null -ne $chg) {
                    $prevP = $close - $chg
                    if ($prevP -gt 0) { $twseReturns[$c] = [math]::Round(($chg / $prevP) * 100.0, 4) }
                }
            }
        }
        Write-Host "      TWSE OpenAPI selected: $($twsePrices.Count) held stocks ($twseDate)"
    }
} catch {
    Write-Warning "TWSE OpenAPI fetch failed: $($_.Exception.Message)"
}

$returns = [ordered]@{}
$prices = [ordered]@{}
$markets = [ordered]@{}
$excludedReasons = [ordered]@{}
foreach ($k in $twsePrices.Keys) {
    $prices[$k] = $twsePrices[$k]
    $markets[$k] = "TWSE"
    if ($twseReturns.Contains($k)) { $returns[$k] = $twseReturns[$k] }
    if ($twseExcluded.Contains($k)) { $excludedReasons[$k] = $twseExcluded[$k] }
}

$tpexDate = ""
try {
    $tpexRows = (Get-Utf8String "https://www.tpex.org.tw/openapi/v1/tpex_mainboard_daily_close_quotes") | ConvertFrom-Json
    $tpexCount = 0
    foreach ($row in $tpexRows) {
        $c = "$($row.SecuritiesCompanyCode)".Trim()
        if (-not $tpexDate -and $row.Date) { $tpexDate = Convert-RocToIso $row.Date }
        if (-not $heldTickers.ContainsKey($c) -or $prices.Contains($c)) { continue }
        $close = Parse-DoubleOrNull $row.Close
        $rawChg = "$($row.Change)".Trim()
        if ($null -ne $close -and $close -gt 0) {
            $prices[$c] = [math]::Round($close, 2)
            $markets[$c] = "TPEx"
            $tpexCount++
            if ($rawChg -match '^[Xx]|除') {
                $excludedReasons[$c] = "除權息"
                continue
            }
            $chg = Parse-DoubleOrNull $rawChg
            if ($null -ne $chg) {
                $prevP = $close - $chg
                if ($prevP -gt 0) { $returns[$c] = [math]::Round(($chg / $prevP) * 100.0, 4) }
            }
        }
    }
    Write-Host "      TPEx OpenAPI loaded: $tpexCount held stocks ($tpexDate)"
} catch {
    Write-Warning "TPEx quote fetch failed: $($_.Exception.Message)"
}

$quoteDates = @($twseDate, $tpexDate) | Where-Object { $_ } | Sort-Object -Descending
$datesMatch = [bool]($twseDate -and $tpexDate -and ($twseDate -eq $tpexDate))
$quotesOut = if ($prices.Count -gt 0) {
    [ordered]@{
        date            = if ($quoteDates.Count -gt 0) { $quoteDates[0] } else { "" }
        twseDate        = $twseDate
        tpexDate        = $tpexDate
        datesMatch      = $datesMatch
        returns         = $returns
        prices          = $prices
        markets         = $markets
        excludedReasons = $excludedReasons
        taiexReturn     = $taiexReturn
    }
} elseif ($null -ne $prevQuotes) {
    $prevQuotes
} else {
    [ordered]@{ date = ""; twseDate = ""; tpexDate = ""; datesMatch = $false; returns = @{}; prices = @{}; markets = @{}; excludedReasons = @{} }
}

$rankDates = @($fundsOut.Values | ForEach-Object { $_.rankingDate } | Where-Object { $_ } | Sort-Object -Descending)
$holdDates = @($fundsOut.Values | ForEach-Object { $_.date } | Where-Object { $_ } | Sort-Object -Descending)
$activeCount = @($fundsOut.Values | Where-Object { $_.strategy -eq '主動式' }).Count
$passiveCount = @($fundsOut.Values | Where-Object { $_.strategy -eq '被動式' }).Count
$completeCount = @($fundsOut.Values | Where-Object { $_.complete -eq $true }).Count
$issuerCount = @($fundsOut.Values | ForEach-Object { $_.issuer } | Where-Object { $_ } | Select-Object -Unique).Count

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
        issuerCount   = $issuerCount
        uniqueStocks  = $heldTickers.Count
        quotedStocks  = $prices.Count
        updatedFunds  = $updatedCount
        fallbackFunds = $fallbackFunds
    }
}

$dataDir = Split-Path -Parent $SnapshotPath
if (-not (Test-Path $dataDir)) { New-Item -ItemType Directory -Path $dataDir -Force | Out-Null }
$utf8NoBom = New-Object System.Text.UTF8Encoding($false)

$jsonText = ConvertTo-PureJson $snapshot
[System.IO.File]::WriteAllText($SnapshotPath, $jsonText, $utf8NoBom)

Write-Host "[5/5] Archiving daily history snapshot & rebuilding index.json ..."
if (-not (Test-Path $HistoryDir)) { New-Item -ItemType Directory -Path $HistoryDir -Force | Out-Null }
$snapDate = if ($snapshot.rankingDate) { $snapshot.rankingDate } else { (Get-Date).ToString("yyyy-MM-dd") }
$dayPath = Join-Path $HistoryDir "$snapDate.json"
[System.IO.File]::WriteAllText($dayPath, $jsonText, $utf8NoBom)

$histFiles = @(Get-ChildItem -Path $HistoryDir -Filter "*.json" -File | Where-Object { $_.BaseName -match '^\d{4}-\d{2}-\d{2}$' } | Sort-Object BaseName -Descending)
if ($histFiles.Count -gt $MaxHistoryDays) {
    $histFiles | Select-Object -Skip $MaxHistoryDays | Remove-Item -Force -ErrorAction SilentlyContinue
    $histFiles = @($histFiles | Select-Object -First $MaxHistoryDays)
}

$entries = New-Object System.Collections.ArrayList
foreach ($hf in $histFiles) {
    try {
        $doc = [System.IO.File]::ReadAllText($hf.FullName, [System.Text.Encoding]::UTF8) | ConvertFrom-Json
        $aumSum = 0.0
        $fCount = 0
        $cCount = 0
        if ($doc.funds) {
            foreach ($fp in $doc.funds.PSObject.Properties) {
                $fCount++
                $aumSum += [double]$fp.Value.aumYi
                if ($fp.Value.complete) { $cCount++ }
            }
        }
        $rDate = if ($doc.rankingDate) { [string]$doc.rankingDate } else { [string]$hf.BaseName }
        [void]$entries.Add([ordered]@{
            date              = [string]$hf.BaseName
            rankingDate       = $rDate
            latestHoldingDate = [string]$doc.latestHoldingDate
            twseDate          = [string]$doc.quotes.twseDate
            tpexDate          = [string]$doc.quotes.tpexDate
            totalAumYi        = [math]::Round($aumSum, 2)
            totalFunds        = $fCount
            completeCount     = $cCount
        })
    } catch {
        Write-Warning "Failed indexing $($hf.Name): $($_.Exception.Message)"
    }
}

$indexObj = [ordered]@{
    updatedAt = (Get-Date).ToString("yyyy-MM-ddTHH:mm:sszzz")
    latest    = if ($entries.Count -gt 0) { $entries[0].date } else { $snapDate }
    dates     = $entries
}
[System.IO.File]::WriteAllText($HistoryIndexPath, (ConvertTo-PureJson $indexObj), $utf8NoBom)

$kb = [math]::Round((Get-Item $SnapshotPath).Length / 1024, 1)
Write-Host "`nDone! Wrote $SnapshotPath ($kb KB) + history/$snapDate.json ($($entries.Count) archived days) — TWSE=$twseDate TPEx=$tpexDate, $($excludedReasons.Count) ex-div."
