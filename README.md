# 台股ETF 持股透視（AUM 前 30 大每日自動更新）

純靜態前端 ＋ GitHub Actions 每日排程更新的台股 ETF 持股分析網站。輸入你持有的 ETF 與市值，即可立即拆解實際公司曝險、單日股價報酬貢獻、ETF 兩兩重疊率，並支援反查個股與自訂 CSV 匯入。

## 核心功能

- **組合透視（1～8 檔 ETF）**：計算加權後的實際公司持股比例、等值新台幣金額、前 10 大持股長條圖與單日股價貢獻（台股紅漲綠跌慣例）。
- **ETF 兩兩重疊分析**：以 $\sum \min(w_A, w_B)$ 計算加權重疊率，點擊即可展開每一檔重疊成分股明細。
- **反查個股**：輸入股票代號或名稱（如 `2330`、`台積電`），立即查看 AUM 前 30 大 ETF 誰持有最多並可一鍵加入組合。
- **AUM 前 30 大總覽與自訂匯入**：動態依規模排序（含上市、上櫃與主動／被動台股 ETF），並支援瀏覽器本機匯入任何自訂 ETF CSV。
- **匯出與分享**：支援一鍵匯出 UTF-8 CSV（Excel 可直接開啟）與產生可分享的組合網址 `?p=0050:100000,00878:100000`。

## 資料來源與更新頻率

| 資料項目 | 資料來源 | 更新時機 |
| --- | --- | --- |
| 全市場 ETF 規模（AUM 排名） | 證交所基本市況 `all_etf.txt` ＋ OpenAPI `t187ap47_L` | 工作日 15:30、20:00（台北時間） |
| 前 30 大 ETF 完整每日持股 | MoneyDJ 全部持股彙整頁（投信每日申報明細） | 工作日 15:30、20:00（台北時間） |
| 上市／上櫃個股收盤漲跌幅 | 證交所 `STOCK_DAY_ALL` ＋ 櫃買中心 `tpex_mainboard_daily_close_quotes` | 工作日 15:30、20:00（台北時間） |

> 單一 ETF 抓取異常時會自動沿用前次成功快照，不會覆蓋既有有效資料。

## 本機快速預覽與手動更新（Windows 免安裝 Python / Node）

1. **啟動本機預覽伺服器**：
   ```powershell
   powershell -ExecutionPolicy Bypass -File .\scripts\preview.ps1
   ```
   開啟瀏覽器前往 `http://127.0.0.1:8080`。

2. **在本機手動更新最新資料**：
   ```powershell
   powershell -ExecutionPolicy Bypass -File .\scripts\update_data.ps1
   ```
   （若有安裝 Python 3，亦可執行 `pip install -r scripts/requirements.txt` 後跑 `python scripts/update_data.py`。）

## 部署到 GitHub Pages（免費自動每日更新）

1. 建立一個新的 GitHub Repository 並將本專案推送到 `main` 分支：
   ```bash
   git init
   git add .
   git commit -m "feat: initial Taiwan ETF holdings lens"
   git branch -M main
   git remote add origin https://github.com/<你的帳號>/<你的Repo>.git
   git push -u origin main
   ```
2. 前往 GitHub Repo 的 **Settings → Pages → Build and deployment → Source**，選擇 **GitHub Actions**。
3. 前往 **Settings → Actions → General → Workflow permissions**，確認勾選 **Read and write permissions**（讓每日排程能自動 commit 更新 `data/snapshot.json`）。
4. 之後每個工作日台北時間 15:30 與 20:00 就會自動抓最新持股與股價並重新發佈網站；也可以隨時在 **Actions → Update ETF Snapshot → Run workflow** 手動觸發更新。
