# Smoke Test Checklist (`TEST.md`)

Run this quick checklist before tagging a release or opening a PR that touches accounting, GST, backups, or packaging.

## Automated checks (run from `_system/`)

```bash
npm run test:unit
npm run build
```

Both must exit with code `0`.

## Manual smoke checklist (use test data only)

### 1. Install, startup & PIN lock
- [ ] Windows `.exe` installs cleanly to `%LOCALAPPDATA%\Programs\SD Dynamics`.
- [ ] `SD-Dynamics.exe` opens in the **native WebView2 desktop window** (no browser address bar/tabs), with single-instance focus on relaunch and `Open in browser` fallback in tray menu.
- [ ] Startup shows the SD splash gate while checking PIN status (Dashboard never flashes before PIN screen).
- [ ] Control Panel shows matching **App version**, **Node version**, **Port**, and **Data folder size**.
- [ ] **Restart Server** shows `"Starting again…"` overlay and auto-reloads cleanly.

### 2. Multi-company isolation
- [ ] Switch between two business profiles: Dashboard, Invoices, Work Orders, POs, Receipts, Clients, Financial Books, and Analytics isolate properly.
- [ ] **Control Panel → Isolate Multi-Business Masters** creates a safety backup before tagging legacy records.

### 3. Invoicing, quotations & PDFs
- [ ] Create a Quotation (`R0`), edit commercial items → revision increments to `R1`.
- [ ] Mark Quotation **Sent** / **Accepted** → status badge shows date & ActionMenu marks `(current)`.
- [ ] Convert Quotation → Tax Invoice: Bank/UPI details display properly and bi-directional link shows (`From QUO/...` / `→ SD/...`).
- [ ] **Save & Download** saves the bill first, downloads a crisp vector PDF, and never opens a duplicate Save As dialog or false PDF error.
- [ ] **Share** modal previews **WhatsApp** & **Email** templates (`Quotation (First Send)`, `Standard`, `Reminder`).

### 4. Accounting, GST & contracting guards
- [ ] Payment over outstanding amount is rejected (unless within ₹1 rounding tolerance).
- [ ] Cancelled invoice posts reversal journals (append-only; no silent deletes).
- [ ] Credit Note cannot be issued against a cancelled invoice.
- [ ] Work Order over-budget shows Warning + optional audited override confirmation.
- [ ] Cash Book balances match Bank/Cash GL (1100 / 1210) for a test month.
- [ ] GSTR-1 / GSTR-3B dates match **11th** / **20th** in IST and skip cancelled invoices.

### 5. Bank Feed & HRMS
- [ ] Bank Feed imports `.xls`, `.xlsx`, `.csv` with no narration overlap and flags GST/TDS/vendor/invoice matches.
- [ ] HRMS Attendance grid cycles statuses on double-click and toggles whole day column on header click.
- [ ] CLRA Labour Registers export **both Excel and Signed PDF** using the selected site's statutory header.

### 6. Backups, `.pfx` signing & offline update
- [ ] Upload a test `.pfx` under **Settings → Security**: Invoices, Quotations, PO, Receipts, Letters & BDV show green **`DIGITALLY SIGNED`** badge with clickable PKCS#7 widget and smart company location.
- [ ] **System Health → Check My Books** runs cleanly with zero unexpected errors.
- [ ] **GSTR-3B JSON/CSV** export displays parity check / warns on `> ₹1` variance and excludes cancelled docs from active invoice KPI count.
- [ ] **Move to another PC** creates an unlocked ZIP without SQLite file-lock errors.
- [ ] **Encrypted Export (`.sdbak.enc`)** exports and verifies cleanly.
- [ ] **Update from File (ZIP)** takes a safety backup and never overwrites `data/`.

## 5-Minute Tester Mission
If you are trying SD Dynamics for the first time, test these 5 flows on sample data and [report any bug with screenshots](https://github.com/veeranki97/sd-dynamics-erp/issues/new?template=bug_report.md):
1. Create a Quotation (`R0`) → edit qty/rate → verify `R1` → download vector PDF.
2. Convert Quotation → Tax Invoice → verify GSTIN/Place of Supply & **Save as Client** fills all fields.
3. Record a Receipt → reverse it → confirm **Cash Book** nets to `₹0` and **Check My Books** passes.
4. Open **GSTR Returns** → check **3.1(a)** parity banner and try **GSTR-3B JSON** export.
5. Check the **Invoices** table scrollbar and **Actions** column pinning at your screen resolution.
