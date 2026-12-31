using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Net;
using System.Reflection;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

namespace SDDynamicsLauncher
{
    static class Program
    {
        [STAThread]
        static void Main()
        {
            string baseDir = Path.GetFullPath(AppDomain.CurrentDomain.BaseDirectory).TrimEnd('\\');
            string sysDir = Path.Combine(baseDir, "_system");
            string serverJs = Path.Combine(sysDir, "server.js");
            string portFile = Path.Combine(sysDir, "data", "port.txt");
            string wv2Dir = Path.Combine(baseDir, "webview2");

            // Load WebView2 managed assemblies from <app>\webview2\ (keeps root folder clean)
            AppDomain.CurrentDomain.AssemblyResolve += delegate(object sender, ResolveEventArgs args)
            {
                try
                {
                    string shortName = new AssemblyName(args.Name).Name;
                    string candidate = Path.Combine(wv2Dir, shortName + ".dll");
                    if (File.Exists(candidate)) return Assembly.LoadFrom(candidate);
                    string rootCandidate = Path.Combine(baseDir, shortName + ".dll");
                    if (File.Exists(rootCandidate)) return Assembly.LoadFrom(rootCandidate);
                }
                catch { }
                return null;
            };

            if (!File.Exists(serverJs))
            {
                MessageBox.Show(
                    "Could not find _system\\server.js.\nPlease reinstall SD Dynamics.",
                    "SD Dynamics",
                    MessageBoxButtons.OK,
                    MessageBoxIcon.Error
                );
                return;
            }

            string idHash = ShortHash(baseDir.ToLowerInvariant());
            string mutexName = "Local\\SDDynamicsTray_" + idHash;
            string showEventName = "Local\\SDDynamicsShow_" + idHash;

            bool createdNew = false;
            using (var mutex = new Mutex(true, mutexName, out createdNew))
            {
                if (!createdNew)
                {
                    // Signal existing tray instance to bring the native WebView2 window to front
                    try
                    {
                        EventWaitHandle showEvt;
                        if (EventWaitHandle.TryOpenExisting(showEventName, out showEvt))
                        {
                            using (showEvt) { showEvt.Set(); }
                            return;
                        }
                    }
                    catch { }

                    int existingPort = ReadPort(portFile, 47371);
                    if (!IsHealthy(existingPort) && existingPort != 47371 && IsHealthy(47371))
                        existingPort = 47371;
                    OpenBrowserFallback("http://127.0.0.1:" + existingPort);
                    return;
                }

                Application.EnableVisualStyles();
                Application.SetCompatibleTextRenderingDefault(false);
                Application.Run(new TrayAppContext(baseDir, sysDir, serverJs, portFile, wv2Dir, showEventName));
            }
        }

        internal static string ShortHash(string s)
        {
            using (var sha = SHA256.Create())
            {
                byte[] b = sha.ComputeHash(Encoding.UTF8.GetBytes(s));
                var sb = new StringBuilder();
                for (int i = 0; i < 8; i++) sb.Append(b[i].ToString("x2"));
                return sb.ToString();
            }
        }

        internal static int ReadPort(string portFile, int fallback)
        {
            try
            {
                if (File.Exists(portFile))
                {
                    int p;
                    if (int.TryParse(File.ReadAllText(portFile).Trim(), out p) && p > 0 && p < 65536)
                        return p;
                }
            }
            catch { }
            return fallback;
        }

        internal static bool IsHealthy(int port)
        {
            try
            {
                var req = (HttpWebRequest)WebRequest.Create("http://127.0.0.1:" + port + "/api/health");
                req.Timeout = 450;
                req.ReadWriteTimeout = 450;
                using (var resp = (HttpWebResponse)req.GetResponse())
                {
                    return ((int)resp.StatusCode) >= 200 && ((int)resp.StatusCode) < 400;
                }
            }
            catch
            {
                return false;
            }
        }

        internal static string TryGetBackupFolder(int port)
        {
            try
            {
                var req = (HttpWebRequest)WebRequest.Create("http://127.0.0.1:" + port + "/api/backup-folder");
                req.Timeout = 1000;
                req.ReadWriteTimeout = 1000;
                using (var resp = (HttpWebResponse)req.GetResponse())
                using (var sr = new StreamReader(resp.GetResponseStream()))
                {
                    string json = sr.ReadToEnd();
                    var m = Regex.Match(json, "\"(effectivePath|path|folder)\"\\s*:\\s*\"((?:\\\\.|[^\"])*)\"");
                    if (m.Success)
                    {
                        string val = m.Groups[2].Value.Replace("\\\\", "\\").Replace("\\/", "/");
                        if (!string.IsNullOrWhiteSpace(val) && Directory.Exists(val)) return val;
                    }
                }
            }
            catch { }
            string fallback = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.MyDocuments), "SDDynamics Backups");
            try { if (!Directory.Exists(fallback)) Directory.CreateDirectory(fallback); } catch { }
            return fallback;
        }

        internal static string FindNode()
        {
            string appDir = AppDomain.CurrentDomain.BaseDirectory;
            string[] candidates = new[]
            {
                Path.Combine(appDir, @"node\node.exe"),
                Path.Combine(appDir, @"_system\portable-node\node.exe"),
                @"C:\Program Files\nodejs\node.exe",
                @"C:\Program Files (x86)\nodejs\node.exe",
                Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), @"Programs\nodejs\node.exe")
            };
            foreach (var c in candidates)
            {
                if (File.Exists(c)) return c;
            }
            try
            {
                var psi = new ProcessStartInfo
                {
                    FileName = "where.exe",
                    Arguments = "node",
                    UseShellExecute = false,
                    RedirectStandardOutput = true,
                    CreateNoWindow = true
                };
                using (var p = Process.Start(psi))
                {
                    string outTxt = p.StandardOutput.ReadToEnd().Trim();
                    p.WaitForExit(2000);
                    if (!string.IsNullOrEmpty(outTxt))
                    {
                        string first = outTxt.Split(new[] { '\r', '\n' }, StringSplitOptions.RemoveEmptyEntries)[0].Trim();
                        if (File.Exists(first)) return first;
                    }
                }
            }
            catch { }
            return null;
        }

        internal static bool IsWebView2Available(string wv2Dir)
        {
            try
            {
                string loader = Path.Combine(wv2Dir, "WebView2Loader.dll");
                string core = Path.Combine(wv2Dir, "Microsoft.Web.WebView2.Core.dll");
                string wf = Path.Combine(wv2Dir, "Microsoft.Web.WebView2.WinForms.dll");
                if (!File.Exists(loader) || !File.Exists(core) || !File.Exists(wf)) return false;
                string ver = CoreWebView2Environment.GetAvailableBrowserVersionString();
                return !string.IsNullOrEmpty(ver);
            }
            catch
            {
                return false;
            }
        }

        internal static void OpenBrowserFallback(string url)
        {
            string[] browsers = new[]
            {
                @"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe",
                @"C:\Program Files\Microsoft\Edge\Application\msedge.exe",
                @"C:\Program Files\Google\Chrome\Application\chrome.exe",
                @"C:\Program Files (x86)\Google\Chrome\Application\chrome.exe",
                Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), @"Google\Chrome\Application\chrome.exe")
            };
            foreach (var b in browsers)
            {
                if (File.Exists(b))
                {
                    try
                    {
                        Process.Start(new ProcessStartInfo
                        {
                            FileName = b,
                            Arguments = "--app=" + url,
                            UseShellExecute = true
                        });
                        return;
                    }
                    catch { }
                }
            }
            try { Process.Start(new ProcessStartInfo { FileName = url, UseShellExecute = true }); } catch { }
        }

        internal static bool IsLocalAppUrl(string uriStr)
        {
            try
            {
                if (string.IsNullOrEmpty(uriStr)) return true;
                if (uriStr.StartsWith("about:", StringComparison.OrdinalIgnoreCase)) return true;
                if (uriStr.StartsWith("blob:", StringComparison.OrdinalIgnoreCase)) return true;
                if (uriStr.StartsWith("data:", StringComparison.OrdinalIgnoreCase)) return true;
                Uri u;
                if (!Uri.TryCreate(uriStr, UriKind.Absolute, out u)) return true;
                if (u.Scheme != "http" && u.Scheme != "https") return false;
                string h = (u.Host ?? "").ToLowerInvariant();
                return h == "127.0.0.1" || h == "localhost";
            }
            catch
            {
                return true;
            }
        }
    }

    sealed class AppWindowForm : Form
    {
        private readonly WebView2 _webView;
        private readonly string _userDataDir;
        private readonly string _wv2Dir;
        private readonly Action<string> _onFallback;
        private string _pendingUrl;
        private bool _ready;
        private bool _initStarted;
        public bool AllowClose;

        public AppWindowForm(Icon icon, string userDataDir, string wv2Dir, string initialUrl, Action<string> onFallback)
        {
            _userDataDir = userDataDir;
            _wv2Dir = wv2Dir;
            _pendingUrl = initialUrl;
            _onFallback = onFallback;
            AllowClose = false;

            Text = "SD Dynamics";
            Icon = icon ?? SystemIcons.Application;
            StartPosition = FormStartPosition.CenterScreen;
            MinimumSize = new Size(960, 620);

            Rectangle area = Screen.PrimaryScreen.WorkingArea;
            int w = Math.Min(1380, Math.Max(980, area.Width - 80));
            int h = Math.Min(860, Math.Max(640, area.Height - 60));
            Size = new Size(w, h);
            if (area.Width <= 1400 || area.Height <= 860)
            {
                WindowState = FormWindowState.Maximized;
            }

            BackColor = Color.FromArgb(248, 250, 252);
            _webView = new WebView2();
            _webView.Dock = DockStyle.Fill;
            _webView.DefaultBackgroundColor = Color.FromArgb(248, 250, 252);
            Controls.Add(_webView);

            FormClosing += delegate(object s, FormClosingEventArgs e)
            {
                if (!AllowClose && e.CloseReason == CloseReason.UserClosing)
                {
                    e.Cancel = true;
                    Hide();
                }
            };

            Load += delegate { InitWebViewAsync(); };
        }

        public void NavigateOrShow(string url)
        {
            if (InvokeRequired)
            {
                BeginInvoke(new Action(delegate { NavigateOrShow(url); }));
                return;
            }
            if (!string.IsNullOrEmpty(url))
            {
                _pendingUrl = url;
                if (_ready && _webView.CoreWebView2 != null)
                {
                    try { _webView.CoreWebView2.Navigate(url); } catch { }
                }
            }
            if (!Visible) Show();
            if (WindowState == FormWindowState.Minimized) WindowState = FormWindowState.Normal;
            Activate();
            BringToFront();
        }

        private async void InitWebViewAsync()
        {
            if (_initStarted) return;
            _initStarted = true;
            try
            {
                try
                {
                    if (Directory.Exists(_wv2Dir))
                    {
                        CoreWebView2Environment.SetLoaderDllFolderPath(_wv2Dir);
                    }
                }
                catch { }

                try { Directory.CreateDirectory(_userDataDir); } catch { }

                var env = await CoreWebView2Environment.CreateAsync(null, _userDataDir, null);
                await _webView.EnsureCoreWebView2Async(env);

                var core = _webView.CoreWebView2;
                core.Settings.IsStatusBarEnabled = false;
                core.Settings.AreDefaultContextMenusEnabled = true;
                core.Settings.AreDevToolsEnabled = true;
                core.Settings.IsZoomControlEnabled = true;

                core.DocumentTitleChanged += delegate
                {
                    try
                    {
                        string t = core.DocumentTitle;
                        Text = string.IsNullOrWhiteSpace(t) ? "SD Dynamics" : t;
                    }
                    catch { }
                };

                // Open external links (Google Cloud Console, WhatsApp Web, etc.) in default browser
                core.NewWindowRequested += delegate(object sender, CoreWebView2NewWindowRequestedEventArgs e)
                {
                    try
                    {
                        if (!Program.IsLocalAppUrl(e.Uri))
                        {
                            e.Handled = true;
                            Process.Start(new ProcessStartInfo { FileName = e.Uri, UseShellExecute = true });
                        }
                        else if (!string.IsNullOrEmpty(e.Uri))
                        {
                            // Keep local popups (e.g., previews) in same desktop window
                            e.Handled = true;
                            core.Navigate(e.Uri);
                        }
                    }
                    catch { }
                };

                core.NavigationStarting += delegate(object sender, CoreWebView2NavigationStartingEventArgs e)
                {
                    try
                    {
                        if (!Program.IsLocalAppUrl(e.Uri))
                        {
                            e.Cancel = true;
                            Process.Start(new ProcessStartInfo { FileName = e.Uri, UseShellExecute = true });
                        }
                    }
                    catch { }
                };

                _ready = true;
                if (!string.IsNullOrEmpty(_pendingUrl))
                {
                    core.Navigate(_pendingUrl);
                }
            }
            catch
            {
                AllowClose = true;
                try { Close(); } catch { }
                if (_onFallback != null) _onFallback(_pendingUrl);
            }
        }

        public void ForceShutdown()
        {
            AllowClose = true;
            try
            {
                if (_webView != null) _webView.Dispose();
            }
            catch { }
            try { Close(); } catch { }
        }
    }

    sealed class TrayAppContext : ApplicationContext
    {
        private readonly string _baseDir;
        private readonly string _sysDir;
        private readonly string _serverJs;
        private readonly string _portFile;
        private readonly string _wv2Dir;
        private readonly string _userDataDir;
        private readonly NotifyIcon _tray;
        private readonly Icon _appIcon;
        private readonly EventWaitHandle _showEvent;
        private readonly Control _uiMarshal;
        private AppWindowForm _appForm;
        private bool _useWebView2;
        private Process _serverProc;
        private int _port;
        private volatile bool _exiting;

        public TrayAppContext(string baseDir, string sysDir, string serverJs, string portFile, string wv2Dir, string showEventName)
        {
            _baseDir = baseDir;
            _sysDir = sysDir;
            _serverJs = serverJs;
            _portFile = portFile;
            _wv2Dir = wv2Dir;
            _userDataDir = Path.Combine(_sysDir, "data", "webview2-profile");
            _port = Program.ReadPort(_portFile, 47371);

            // Hidden control for reliable cross-thread UI invocation even before AppWindowForm exists
            _uiMarshal = new Control();
            IntPtr h = _uiMarshal.Handle;

            Icon icon = null;
            string icoPath = Path.Combine(_sysDir, "app-icon.ico");
            try
            {
                if (File.Exists(icoPath)) icon = new Icon(icoPath);
                else icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath);
            }
            catch { icon = SystemIcons.Application; }
            _appIcon = icon ?? SystemIcons.Application;

            var menu = new ContextMenuStrip();
            string appVer = "";
            try
            {
                string pkgPath = Path.Combine(_sysDir, "package.json");
                if (File.Exists(pkgPath))
                {
                    string txt = File.ReadAllText(pkgPath);
                    var m = Regex.Match(txt, "\"version\"\\s*:\\s*\"([^\"]+)\"");
                    if (m.Success) appVer = m.Groups[1].Value;
                }
            }
            catch { }
            var titleItem = new ToolStripMenuItem("SD Dynamics" + (appVer != "" ? " " + appVer : ""));
            titleItem.Enabled = false;

            var openItem = new ToolStripMenuItem("Open SD Dynamics");
            openItem.Font = new Font(openItem.Font, FontStyle.Bold);
            openItem.Click += delegate { OpenApp(); };

            var openBrowserItem = new ToolStripMenuItem("Open in browser");
            openBrowserItem.Click += delegate { OpenInBrowser(); };

            var updateItem = new ToolStripMenuItem("Check for updates");
            updateItem.Click += delegate { OpenAppUrl("/?view=controlpanel"); };

            var booksItem = new ToolStripMenuItem("Open books folder");
            booksItem.Click += delegate { OpenBooksFolder(); };

            var backupNowItem = new ToolStripMenuItem("Make a backup now");
            backupNowItem.Click += delegate { TriggerBackupNow(); };

            var backupsItem = new ToolStripMenuItem("Open Backups Folder");
            backupsItem.Click += delegate { OpenBackups(); };

            var restartItem = new ToolStripMenuItem("Restart Server");
            restartItem.Click += delegate { RestartServer(true); };

            var exitItem = new ToolStripMenuItem("Quit (stop the app)");
            exitItem.Click += delegate { ExitApp(); };

            menu.Items.Add(titleItem);
            menu.Items.Add(openItem);
            menu.Items.Add(openBrowserItem);
            menu.Items.Add(updateItem);
            menu.Items.Add(booksItem);
            menu.Items.Add(backupNowItem);
            menu.Items.Add(backupsItem);
            menu.Items.Add(restartItem);
            menu.Items.Add(new ToolStripSeparator());
            menu.Items.Add(exitItem);

            _tray = new NotifyIcon
            {
                Icon = _appIcon,
                Text = "SD Dynamics (Starting…)",
                ContextMenuStrip = menu,
                Visible = true
            };
            _tray.DoubleClick += delegate { OpenApp(); };

            // Detect WebView2 availability (falls back to Edge/Chrome --app mode if unavailable)
            _useWebView2 = CheckWebView2Safe();

            // Listen for second-launch signal to focus existing window
            try
            {
                _showEvent = new EventWaitHandle(false, EventResetMode.AutoReset, showEventName);
                var t = new Thread(delegate()
                {
                    while (!_exiting)
                    {
                        try
                        {
                            if (_showEvent.WaitOne(1000) && !_exiting)
                            {
                                _uiMarshal.BeginInvoke(new Action(delegate { OpenApp(); }));
                            }
                        }
                        catch { }
                    }
                });
                t.IsBackground = true;
                t.Start();
            }
            catch { }

            if (!EnsureServerRunning(true))
            {
                _exiting = true;
                _tray.Visible = false;
                _tray.Dispose();
                Environment.Exit(0);
                return;
            }

            _tray.Text = "SD Dynamics — Running on port " + _port;
            OpenApp();
            try
            {
                string modeLabel = _useWebView2 ? "Desktop app window ready." : "Opened in browser mode.";
                _tray.ShowBalloonTip(2200, "SD Dynamics", modeLabel + " Right-click this tray icon for backup, restart, or quit.", ToolTipIcon.Info);
            }
            catch { }
        }

        private bool CheckWebView2Safe()
        {
            try
            {
                if (Directory.Exists(_wv2Dir))
                {
                    string loader = Path.Combine(_wv2Dir, "WebView2Loader.dll");
                    if (File.Exists(loader)) CoreWebView2Environment.SetLoaderDllFolderPath(_wv2Dir);
                }
                return Program.IsWebView2Available(_wv2Dir);
            }
            catch
            {
                return false;
            }
        }

        private bool EnsureServerRunning(bool showDialogs)
        {
            _port = Program.ReadPort(_portFile, 47371);
            if (Program.IsHealthy(_port)) return true;

            string nodeExe = Program.FindNode();
            if (nodeExe == null)
            {
                if (showDialogs)
                {
                    MessageBox.Show(
                        "Node.js is not installed on this computer.\nPlease install Node.js LTS from https://nodejs.org and try again.",
                        "SD Dynamics - Node.js Required",
                        MessageBoxButtons.OK,
                        MessageBoxIcon.Warning
                    );
                }
                return false;
            }

            try
            {
                var psi = new ProcessStartInfo
                {
                    FileName = nodeExe,
                    Arguments = "\"" + _serverJs + "\"",
                    WorkingDirectory = _sysDir,
                    UseShellExecute = false,
                    CreateNoWindow = true,
                    WindowStyle = ProcessWindowStyle.Hidden
                };
                _serverProc = Process.Start(psi);
            }
            catch (Exception ex)
            {
                if (showDialogs)
                {
                    MessageBox.Show(
                        "Failed to start SD Dynamics server:\n" + ex.Message,
                        "SD Dynamics",
                        MessageBoxButtons.OK,
                        MessageBoxIcon.Error
                    );
                }
                return false;
            }

            for (int i = 0; i < 60; i++)
            {
                Thread.Sleep(250);
                _port = Program.ReadPort(_portFile, 47371);
                if (Program.IsHealthy(_port)) return true;
                if (_port != 47371 && Program.IsHealthy(47371)) { _port = 47371; return true; }
            }

            if (showDialogs)
            {
                MessageBox.Show(
                    "SD Dynamics server is still starting or failed to respond on port " + _port + ".\nTry again in a moment.",
                    "SD Dynamics",
                    MessageBoxButtons.OK,
                    MessageBoxIcon.Warning
                );
            }
            return false;
        }

        private void OpenApp()
        {
            OpenAppUrl("");
        }

        private void OpenInBrowser()
        {
            _port = Program.ReadPort(_portFile, 47371);
            if (!Program.IsHealthy(_port)) EnsureServerRunning(true);
            Program.OpenBrowserFallback("http://127.0.0.1:" + _port);
        }

        private void OpenAppUrl(string pathAndQuery)
        {
            _port = Program.ReadPort(_portFile, 47371);
            if (!Program.IsHealthy(_port)) EnsureServerRunning(true);
            string url = "http://127.0.0.1:" + _port + (pathAndQuery ?? "");

            if (_useWebView2)
            {
                try
                {
                    if (_appForm == null || _appForm.IsDisposed)
                    {
                        _appForm = new AppWindowForm(_appIcon, _userDataDir, _wv2Dir, url, delegate(string fallbackUrl)
                        {
                            _useWebView2 = false;
                            _appForm = null;
                            Program.OpenBrowserFallback(fallbackUrl);
                        });
                        _appForm.Show();
                        _appForm.Activate();
                    }
                    else
                    {
                        _appForm.NavigateOrShow(url);
                    }
                    return;
                }
                catch
                {
                    _useWebView2 = false;
                    _appForm = null;
                }
            }
            Program.OpenBrowserFallback(url);
        }

        private void OpenBooksFolder()
        {
            string dir = Path.Combine(_sysDir, "data");
            try
            {
                if (!Directory.Exists(dir)) Directory.CreateDirectory(dir);
                Process.Start(new ProcessStartInfo { FileName = "explorer.exe", Arguments = "\"" + dir + "\"", UseShellExecute = true });
            }
            catch { }
        }

        private void TriggerBackupNow()
        {
            ThreadPool.QueueUserWorkItem(delegate
            {
                try
                {
                    int p = Program.ReadPort(_portFile, 47371);
                    var req = (HttpWebRequest)WebRequest.Create("http://127.0.0.1:" + p + "/api/control-panel/backup");
                    req.Method = "POST";
                    req.ContentLength = 0;
                    req.Timeout = 15000;
                    using (var resp = (HttpWebResponse)req.GetResponse())
                    {
                        _tray.ShowBalloonTip(2500, "SD Dynamics", "Backup completed successfully.", ToolTipIcon.Info);
                    }
                }
                catch (Exception ex)
                {
                    _tray.ShowBalloonTip(3500, "SD Dynamics", "Backup failed: " + ex.Message + " (unlock PIN in app first if enabled).", ToolTipIcon.Warning);
                }
            });
        }

        private void OpenBackups()
        {
            string dir = Program.TryGetBackupFolder(_port);
            try { Process.Start(new ProcessStartInfo { FileName = "explorer.exe", Arguments = "\"" + dir + "\"", UseShellExecute = true }); }
            catch { }
        }

        private void StopOwnServer()
        {
            try
            {
                if (_serverProc != null && !_serverProc.HasExited)
                {
                    _serverProc.Kill();
                    _serverProc.WaitForExit(2000);
                }
            }
            catch { }
            _serverProc = null;

            try
            {
                string escaped = _serverJs.Replace("'", "''");
                var psi = new ProcessStartInfo
                {
                    FileName = "powershell.exe",
                    Arguments = "-NoProfile -WindowStyle Hidden -Command \"Get-CimInstance Win32_Process -Filter \\\"Name='node.exe'\\\" | Where-Object { $_.CommandLine -like '*" + escaped + "*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }\"",
                    UseShellExecute = false,
                    CreateNoWindow = true,
                    WindowStyle = ProcessWindowStyle.Hidden
                };
                using (var p = Process.Start(psi)) { p.WaitForExit(4000); }
            }
            catch { }
        }

        private void RestartServer(bool notify)
        {
            _tray.Text = "SD Dynamics — Restarting...";
            StopOwnServer();
            Thread.Sleep(600);
            bool ok = EnsureServerRunning(false);
            _tray.Text = ok ? ("SD Dynamics — Running on port " + _port) : "SD Dynamics — Server stopped";
            if (ok && _appForm != null && !_appForm.IsDisposed)
            {
                _appForm.NavigateOrShow("http://127.0.0.1:" + _port);
            }
            if (notify)
            {
                try
                {
                    _tray.ShowBalloonTip(2000, "SD Dynamics", ok ? ("Server restarted on port " + _port + ".") : "Could not restart server. Click Open SD Dynamics to retry.", ok ? ToolTipIcon.Info : ToolTipIcon.Warning);
                }
                catch { }
            }
        }

        private void CloseAppWindows()
        {
            if (_appForm != null && !_appForm.IsDisposed)
            {
                try { _appForm.ForceShutdown(); } catch { }
                _appForm = null;
            }
            try
            {
                string urlNeedle = "127.0.0.1:" + _port;
                string psCmd =
                    "$procs = Get-CimInstance Win32_Process -Filter \"Name='msedge.exe' OR Name='chrome.exe'\" -ErrorAction SilentlyContinue; " +
                    "foreach ($bp in $procs) { if ([string]$bp.CommandLine -match '--app=' -and ([string]$bp.CommandLine).Contains('" + urlNeedle + "')) { Stop-Process -Id $bp.ProcessId -Force -ErrorAction SilentlyContinue } }; " +
                    "Get-Process -Name msedge,chrome -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowTitle -like '*SD Dynamics*' } | ForEach-Object { try { $_.CloseMainWindow() | Out-Null } catch {} }";
                var psi = new ProcessStartInfo
                {
                    FileName = "powershell.exe",
                    Arguments = "-NoProfile -WindowStyle Hidden -Command \"" + psCmd + "\"",
                    UseShellExecute = false,
                    CreateNoWindow = true,
                    WindowStyle = ProcessWindowStyle.Hidden
                };
                using (var p = Process.Start(psi)) { p.WaitForExit(4000); }
            }
            catch { }
        }

        private void ExitApp()
        {
            _exiting = true;
            try { if (_showEvent != null) _showEvent.Set(); } catch { }
            CloseAppWindows();
            StopOwnServer();
            _tray.Visible = false;
            _tray.Dispose();
            try { if (_showEvent != null) _showEvent.Dispose(); } catch { }
            try { if (_uiMarshal != null) _uiMarshal.Dispose(); } catch { }
            ExitThread();
        }
    }
}
