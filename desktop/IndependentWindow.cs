using System;
using System.Drawing;
using System.IO;
using System.IO.Pipes;
using System.Net;
using System.Threading;
using System.Windows.Forms;
using System.Web.Script.Serialization;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

internal static class Program {
    internal static string Identity = "MarketThrough.Rank.Independent.v1";
    // 시작 기록(2026-12-28): 멀티 차트가 안 열리던 원인을 보려고 시작 · 연결 · 거부 · 오류를 한 줄씩 남긴다. 토큰은 쓰지 않고 창 종류(경로)만 적는다. 200KB를 넘으면 지운다.
    internal static void Log(string text) {
        try {
            string path = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "MarketThrough", "State", "launch.log");
            Directory.CreateDirectory(Path.GetDirectoryName(path));
            if (File.Exists(path) && new FileInfo(path).Length > 200000) File.Delete(path);
            File.AppendAllText(path, DateTime.Now.ToString("yyyy-MM-dd HH:mm:ss") + " [" + System.Diagnostics.Process.GetCurrentProcess().Id + "] " + text + Environment.NewLine);
        } catch { }
    }
    [STAThread] static void Main(string[] args) {
        Application.EnableVisualStyles(); Application.SetCompatibleTextRenderingDefault(false);
        string url;
        try { url = Validate(args.Length > 0 ? args[0] : ""); }
        catch (Exception error) { Log("실행 거부: " + error.Message); MessageBox.Show(error.Message, "독립창"); return; }
        if (new Uri(url).AbsolutePath == "/quick-note.html") Identity = "MarketThrough.Note.Independent.v1";
        if (new Uri(url).AbsolutePath == "/vi-monitor.html") Identity = "MarketThrough.VI.Independent.v1";
        if (new Uri(url).AbsolutePath == "/short-stoploss.html") Identity = "MarketThrough.ShortStopLoss.Independent.v1";
        if (new Uri(url).AbsolutePath == "/multi-tracking.html") Identity = "MarketThrough.MultiTracking.Independent.v1";
        if (new Uri(url).AbsolutePath == "/multi-chart.html") Identity = "MarketThrough.MultiChart.Independent.v1"; // 멀티 차트(2026-12-27): 멀티 트래킹과 동시에 열 수 있게 따로 둔다
        Log("시작 " + new Uri(url).AbsolutePath);
        bool created;
        using (var mutex = new Mutex(true, "Local\\" + Identity, out created)) {
            Log(created ? "새 창으로 실행" : "이미 실행 중인 창이 있어 주소만 넘김");
            if (!created) {
                try { using (var pipe = new NamedPipeClientStream(".", Identity, PipeDirection.Out)) {
                    pipe.Connect(3000); using (var writer = new StreamWriter(pipe)) { writer.WriteLine(url); writer.Flush(); }
                    Log("실행 중인 창에 주소를 넘김");
                }} catch (Exception error) { Log("실행 중인 창에 주소를 넘기지 못함: " + error.Message); MessageBox.Show("이미 실행된 독립창을 닫고 다시 실행하세요.", "독립창"); }
                return;
            }
            Application.Run(new IndependentForm(url));
        }
    }
    internal static string Validate(string launch) {
        var protocol = new Uri(launch);
        if (protocol.Scheme != "marketthrough" || protocol.Host != "open") throw new Exception("웹페이지의 독립창 버튼으로 실행하세요.");
        string query = protocol.Query.TrimStart('?');
        if (!query.StartsWith("url=", StringComparison.Ordinal) || query.IndexOf('&') >= 0) throw new Exception("잘못된 독립창 주소입니다.");
        string url = Uri.UnescapeDataString(query.Substring(4)); var target = new Uri(url);
        string[] allowed = File.ReadAllLines(Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "server-origin.txt"));
        bool trusted = Array.Exists(allowed, address => address.Trim().TrimEnd('/') == target.GetLeftPart(UriPartial.Authority));
        bool note = target.AbsolutePath == "/quick-note.html";
        bool vi = target.AbsolutePath == "/vi-monitor.html" || target.AbsolutePath == "/short-stoploss.html" || target.AbsolutePath == "/multi-tracking.html" || target.AbsolutePath == "/multi-chart.html"; // 대주창(2026-11-20) · 멀티 트래킹(2026-12-08)도 VI 창처럼 #token=
        if (!trusted || (!note && !vi && target.AbsolutePath != "/rank-independent.html") || target.Query.Length != 0 || target.UserInfo.Length != 0
            || !System.Text.RegularExpressions.Regex.IsMatch(target.Fragment, note || vi ? "^#token=[a-f0-9]{64}$" : "^#id=[a-f0-9]{32}&token=[a-f0-9]{64}$")) throw new Exception("허용되지 않은 독립창 서버 주소입니다.");
        return url;
    }
}
internal sealed class IndependentForm : Form {
    readonly WebView2 web = new WebView2();
    readonly string folder;
    readonly string initial;
    string current;
    string allowed;
    readonly string pagePath;
    bool ready, exiting;
    bool noteDirty;
    string rankPeerToken; // 수급 창이 여는 토큰을 바꿔 받은 창 토큰(2026-11-20). 창을 닫을 때 이 값으로 닫힘을 알린다
    Rectangle preferredBounds;
    bool movingBounds;
    string displayLayout;
    DateTime layoutChangedAt = DateTime.MinValue;
    readonly System.Windows.Forms.Timer boundsRecovery = new System.Windows.Forms.Timer { Interval = 2000 };
    NamedPipeServerStream serverPipe;
    readonly JavaScriptSerializer json = new JavaScriptSerializer();
    static readonly string[] NoteMenuItems = { "undo", "redo", "cut", "copy", "paste", "pasteAndMatchStyle", "selectAll", "copyImage", "emoji" };
    internal IndependentForm(string url) : this(url, null) { }
    internal IndependentForm(string url, string stateDirectory) {
        pagePath = new Uri(url).AbsolutePath;
        folder = stateDirectory ?? Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "MarketThrough", "State", pagePath == "/quick-note.html" ? "Note" : pagePath == "/vi-monitor.html" ? "VI" : pagePath == "/short-stoploss.html" ? "ShortStopLoss" : pagePath == "/multi-tracking.html" ? "MultiTracking" : pagePath == "/multi-chart.html" ? "MultiChart" : "");
        initial = url; current = url; allowed = new Uri(url).GetLeftPart(UriPartial.Authority);
        Text = "MarketThrough 독립창"; Font = new Font("맑은 고딕", 9F); FormBorderStyle = FormBorderStyle.Sizable; BackColor = Color.FromArgb(210, 218, 230);
        if (pagePath == "/quick-note.html") Text = "MarketThrough 노트";
        if (pagePath == "/vi-monitor.html") Text = "MarketThrough VI 모니터링";
        if (pagePath == "/short-stoploss.html") Text = "MarketThrough 주문"; // 2026-11-29 대주 StopLoss → 주문(현물 · 대주 탭)
        if (pagePath == "/multi-tracking.html") Text = "MarketThrough 멀티 트래킹";
        if (pagePath == "/multi-chart.html") Text = "MarketThrough 멀티 차트";
        MinimumSize = new Size(320, 160); Size = new Size(1250, 800); StartPosition = FormStartPosition.Manual;
        Directory.CreateDirectory(folder); RestoreBoundsFromDisk();
        displayLayout = GetDisplayLayout();
        web.Dock = DockStyle.Fill; Controls.Add(web);
        Activated += delegate { QueueBoundsRecovery(); };
        ResizeEnd += delegate { movingBounds = false; RememberBounds(); EnsureVisibleBounds(); };
        Microsoft.Win32.SystemEvents.DisplaySettingsChanged += DisplaySettingsChanged;
        boundsRecovery.Tick += delegate { if (Visible && Control.MouseButtons == MouseButtons.None && !Capture) EnsureVisibleBounds(); };
        Disposed += delegate { boundsRecovery.Dispose(); Microsoft.Win32.SystemEvents.DisplaySettingsChanged -= DisplaySettingsChanged; };
        Shown += async delegate {
            EnsureVisibleBounds(); boundsRecovery.Start();
            try {
                // 최소화된 창에서도 시장경보를 바로 받도록 보이지 않는 창의 타이머 지연을 끈다(2026-12-12)
                var envOptions = new CoreWebView2EnvironmentOptions { AdditionalBrowserArguments = "--disable-background-timer-throttling --disable-renderer-backgrounding --disable-backgrounding-occluded-windows --disable-features=IntensiveWakeUpThrottling" };
                var env = await CoreWebView2Environment.CreateAsync(null, Path.Combine(folder, "WebView2"), envOptions);
                await web.EnsureCoreWebView2Async(env);
                web.CoreWebView2.Settings.AreDevToolsEnabled = false;
                // 노트 창만 기본 오른쪽 메뉴를 켜고 편집 항목(그림 복사 포함)만 남긴다(2026-11-17). 다른 창은 끈다.
                web.CoreWebView2.Settings.AreDefaultContextMenusEnabled = pagePath == "/quick-note.html";
                if (pagePath == "/quick-note.html") web.CoreWebView2.ContextMenuRequested += delegate(object sender, CoreWebView2ContextMenuRequestedEventArgs e) {
                    var items = e.MenuItems; bool separator = false;
                    for (int i = items.Count - 1; i >= 0; i--) {
                        var item = items[i];
                        if (item.Kind == CoreWebView2ContextMenuItemKind.Separator) { if (separator || i == items.Count - 1) items.RemoveAt(i); separator = true; continue; }
                        if (Array.IndexOf(NoteMenuItems, item.Name) < 0) { items.RemoveAt(i); continue; }
                        separator = false;
                    }
                    while (items.Count > 0 && items[0].Kind == CoreWebView2ContextMenuItemKind.Separator) items.RemoveAt(0);
                    if (items.Count == 0) e.Handled = true;
                };
                web.CoreWebView2.Settings.IsStatusBarEnabled = false;
                web.CoreWebView2.NewWindowRequested += delegate(object sender, CoreWebView2NewWindowRequestedEventArgs e) { e.Handled = true; };
                web.CoreWebView2.PermissionRequested += delegate(object sender, CoreWebView2PermissionRequestedEventArgs e) { e.State = CoreWebView2PermissionState.Deny; };
                web.CoreWebView2.ProcessFailed += delegate(object sender, CoreWebView2ProcessFailedEventArgs e) {
                    if (!exiting && (e.ProcessFailedKind == CoreWebView2ProcessFailedKind.BrowserProcessExited || e.ProcessFailedKind == CoreWebView2ProcessFailedKind.RenderProcessExited)) {
                        exiting = true;
                        BeginInvoke(new Action(delegate { MessageBox.Show("WebView2 연결이 종료되었습니다. 웹페이지에서 독립창을 다시 실행하세요.", "독립창"); Close(); }));
                    }
                };
                web.CoreWebView2.NavigationStarting += delegate(object sender, CoreWebView2NavigationStartingEventArgs e) {
                    Uri next; if (!Uri.TryCreate(e.Uri, UriKind.Absolute, out next) || next.GetLeftPart(UriPartial.Authority) != allowed || next.AbsolutePath != pagePath) e.Cancel = true;
                    else TopMost = false;
                };
                web.CoreWebView2.WebMessageReceived += delegate(object sender, CoreWebView2WebMessageReceivedEventArgs e) {
                    Uri source;
                    if (!Uri.TryCreate(e.Source, UriKind.Absolute, out source) || source.GetLeftPart(UriPartial.Authority) != allowed || source.AbsolutePath != pagePath) return;
                    string message;
                    try { message = e.TryGetWebMessageAsString(); } catch { return; }
                    if (message == "connection-ended") Close();
                    else if (message.StartsWith("note-dirty:") && pagePath == "/quick-note.html") noteDirty = message == "note-dirty:true";
                    else if (message == "note-close" && pagePath == "/quick-note.html") Close();
                    else if (message.StartsWith("rank-peer-token:") && pagePath == "/rank-independent.html" && System.Text.RegularExpressions.Regex.IsMatch(message.Substring(16), "^[a-f0-9]{64}$")) rankPeerToken = message.Substring(16);
                    else if (message.StartsWith("alert-popup:")) ShowAlertPopup(message.Substring(12));
                    else if (message == "alert-popup-close") CloseAlertPopup();
                    else if (message.StartsWith("save-png:") && (pagePath == "/multi-tracking.html" || pagePath == "/multi-chart.html")) SavePng(message.Substring(9));
                    else if (message == "topmost:true") TopMost = true;
                    else if (message == "topmost:false") TopMost = false;
                    else if (message.StartsWith("page-scale:")) {
                        double ratio;
                        if (double.TryParse(message.Substring(11), System.Globalization.NumberStyles.Float, System.Globalization.CultureInfo.InvariantCulture, out ratio) && ratio >= 0.25 && ratio <= 4) web.ZoomFactor = Math.Max(0.25, Math.Min(4, web.ZoomFactor * ratio));
                    }
                    else if (message.StartsWith("resize-window:")) {
                        var values = message.Substring(14).Split(','); int dw, dh, vw, vh;
                        if (values.Length != 4 || !int.TryParse(values[0], out dw) || !int.TryParse(values[1], out dh) || !int.TryParse(values[2], out vw) || !int.TryParse(values[3], out vh) || vw < 1 || vh < 1 || Math.Abs((long)dw) > 10000 || Math.Abs((long)dh) > 10000) return;
                        if (WindowState == FormWindowState.Minimized) return;
                        var previousSize = Size; var previousClientSize = web.ClientSize;
                        WindowState = FormWindowState.Normal;
                        var area = Screen.FromRectangle(Bounds).WorkingArea;
                        if (pagePath == "/short-stoploss.html") {
                            // 대주창 접기 · 펴기(2026-11-20): 창 위치(왼쪽 위)는 옮기지 않고 폭만 바꾼다. 화면 오른쪽 끝을 넘으면 거기까지만 늘린다
                            Width = Math.Max(MinimumSize.Width, Math.Min(Math.Max(area.Right - Left, MinimumSize.Width), previousSize.Width + (int)Math.Round(dw * (double)previousClientSize.Width / vw)));
                            // 높이(2026-11-28): 설정란이 넘치면 화면이 그만큼 늘려 달라고 한다. 아래 끝을 넘으면 창을 위로 올리고, 화면 높이까지만
                            if (dh != 0) {
                                int h = Math.Max(MinimumSize.Height, Math.Min(area.Height, previousSize.Height + (int)Math.Round(dh * (double)previousClientSize.Height / vh)));
                                if (Top + h > area.Bottom) Top = Math.Max(area.Top, area.Bottom - h);
                                Height = h;
                            }
                        } else {
                        Width = Math.Max(MinimumSize.Width, Math.Min(area.Width, previousSize.Width + (int)Math.Round(dw * (double)previousClientSize.Width / vw)));
                        Height = Math.Max(MinimumSize.Height, Math.Min(area.Height, previousSize.Height + (int)Math.Round(dh * (double)previousClientSize.Height / vh)));
                        Left = Math.Max(area.Left, Math.Min(Left, area.Right - Width)); Top = Math.Max(area.Top, Math.Min(Top, area.Bottom - Height));
                        }
                        RememberBounds();
                        web.CoreWebView2.ExecuteScriptAsync("window.dispatchEvent(new Event('rank-native-resize-complete'))");
                    }
                };
                web.CoreWebView2.NavigationCompleted += delegate(object sender, CoreWebView2NavigationCompletedEventArgs e) { Program.Log("화면 읽기 " + (e.IsSuccess ? "성공" : "실패 " + e.WebErrorStatus)); };
                ready = true; Program.Log("화면 열기 " + pagePath); web.CoreWebView2.Navigate(initial);
                var thread = new Thread(Listen); thread.IsBackground = true; thread.Start();
            } catch (Exception error) { Program.Log("WebView2 초기화 실패: " + error.Message); MessageBox.Show("WebView2를 초기화할 수 없습니다. 독립창 앱을 다시 설치하세요.\n" + error.Message, "독립창"); Close(); }
        };
        FormClosing += delegate(object sender, FormClosingEventArgs e) {
            if (pagePath == "/quick-note.html" && noteDirty && MessageBox.Show(this, "저장하지 않은 변경 내용을 버리고 닫을까요?", "노트", MessageBoxButtons.OKCancel, MessageBoxIcon.Question) != DialogResult.OK) { e.Cancel = true; return; }
            boundsRecovery.Stop(); CloseAlertPopup();
            NotifyClose();
            exiting = true; if (serverPipe != null) serverPipe.Dispose();
            try {
                var bounds = preferredBounds;
                File.WriteAllText(Path.Combine(folder, "bounds.json"), json.Serialize(new int[] { bounds.X, bounds.Y, bounds.Width, bounds.Height }));
                if (ready) web.CoreWebView2.ExecuteScriptAsync("window.dispatchEvent(new Event('pagehide'))");
            } catch { }
        };
    }
    void Listen() {
        while (!exiting) {
            try {
                using (serverPipe = new NamedPipeServerStream(Program.Identity, PipeDirection.In, 1)) {
                    serverPipe.WaitForConnection(); string url;
                    using (var reader = new StreamReader(serverPipe)) { url = reader.ReadLine(); }
                    Program.Log("주소를 받음 " + (url == null ? "(없음)" : new Uri(url).AbsolutePath));
                    if (url != null && !exiting) BeginInvoke(new Action(delegate {
                        try { Program.Validate("marketthrough://open?url=" + Uri.EscapeDataString(url));
                            if (new Uri(url).AbsolutePath != pagePath || new Uri(url).GetLeftPart(UriPartial.Authority) != allowed) return;
                            NotifyClose(); current = url; rankPeerToken = null; allowed = new Uri(url).GetLeftPart(UriPartial.Authority);
                            WindowState = FormWindowState.Normal; TopMost = false; EnsureVisibleBounds(); Show(); BringToFront(); Activate();
                            if (pagePath == "/quick-note.html") web.CoreWebView2.ExecuteScriptAsync("window.refreshNativeNoteCredentials(" + json.Serialize(new Uri(url).Fragment.Substring(7)) + ")");
                            else if (pagePath == "/vi-monitor.html") web.CoreWebView2.ExecuteScriptAsync("window.refreshNativeViCredentials(" + json.Serialize(new Uri(url).Fragment.Substring(7)) + ")");
                            else if (pagePath == "/short-stoploss.html") web.CoreWebView2.ExecuteScriptAsync("window.refreshNativeShortStopLossCredentials(" + json.Serialize(new Uri(url).Fragment.Substring(7)) + ")");
                            else if (pagePath == "/multi-tracking.html" || pagePath == "/multi-chart.html") web.CoreWebView2.ExecuteScriptAsync("window.refreshNativeMultiTrackingCredentials(" + json.Serialize(new Uri(url).Fragment.Substring(7)) + ")");
                            else web.CoreWebView2.Navigate(url);
                        } catch { }
                    }));
                }
            } catch { if (exiting) return; }
        }
    }
    // 시장경보 팝업(2026-12-12): 모니터마다 정중앙에 하나씩. 여러 독립창 프로세스가 같은 경보를 받으므로 경보 번호별 뮤텍스를 먼저 잡은 창만 띄운다.
    // 팝업을 누르면 이 창의 화면이 서버에 확인을 보내고(acknowledgeAll), 다른 창에서 확인돼 화면이 close 메시지를 보내도 닫는다.
    System.Collections.Generic.List<Form> alertForms = new System.Collections.Generic.List<Form>();
    Mutex alertLock;
    void ShowAlertPopup(string payload) {
        try {
            var info = json.Deserialize<System.Collections.Generic.Dictionary<string, object>>(payload);
            string id = Convert.ToString(info["id"]);
            CloseAlertPopup();
            var name = "Local\\MarketThrough.AlertPopup." + Convert.ToString(System.Math.Abs(id.GetHashCode()));
            bool created; var mutex = new Mutex(true, name, out created);
            if (!created) { mutex.Dispose(); return; }
            alertLock = mutex;
            Action acknowledge = delegate {
                try { web.CoreWebView2.ExecuteScriptAsync("window.MarketAlertWindow&&window.MarketAlertWindow.acknowledgeAll()"); } catch { }
                CloseAlertPopup();
            };
            foreach (var screen in Screen.AllScreens) alertForms.Add(AlertPopupForm.Create(screen, info, acknowledge));
            foreach (var popup in alertForms) popup.Show();
        } catch { }
    }
    void CloseAlertPopup() {
        foreach (var popup in alertForms) { try { popup.Close(); popup.Dispose(); } catch { } }
        alertForms.Clear();
        if (alertLock != null) { try { alertLock.ReleaseMutex(); } catch { } alertLock.Dispose(); alertLock = null; }
    }
    // 멀티 트래킹 화면 PNG(2026-12-12): 화면이 보낸 전체 크기로 스크롤 아래까지 한 장을 찍어 저장 위치를 묻고 저장한다.
    async void SavePng(string size) {
        try {
            var parts = size.Split(','); int w = int.Parse(parts[0]), h = int.Parse(parts[1]);
            if (w < 1 || h < 1 || w > 8000 || h > 30000) return;
            // captureBeyondViewport + clip은 화면이 오른쪽 · 아래로 반복돼 찍혔다(2026-12-12 사용자 확인). 그래서 화면 크기를 전체 크기로 잠깐 늘렸다가 한 번에 찍고 되돌린다.
            string result = null; Exception failure = null;
            try {
                await web.CoreWebView2.CallDevToolsProtocolMethodAsync("Emulation.setDeviceMetricsOverride", "{\"width\":" + w + ",\"height\":" + h + ",\"deviceScaleFactor\":0,\"mobile\":false}");
                await System.Threading.Tasks.Task.Delay(800); // 크기가 바뀌어 다시 배치 · 그려질 시간
                await web.CoreWebView2.ExecuteScriptAsync("window.multiTrackingPrepareCapture&&window.multiTrackingPrepareCapture()");
                await System.Threading.Tasks.Task.Delay(500);
                result = await web.CoreWebView2.CallDevToolsProtocolMethodAsync("Page.captureScreenshot", "{\"format\":\"png\"}");
            } catch (Exception error) { failure = error; }
            try { await web.CoreWebView2.CallDevToolsProtocolMethodAsync("Emulation.clearDeviceMetricsOverride", "{}"); } catch { }
            if (failure != null) throw failure;
            var match = System.Text.RegularExpressions.Regex.Match(result, "\"data\"\\s*:\\s*\"([^\"]+)\"");
            if (!match.Success) throw new Exception("그림을 받지 못했습니다.");
            using (var dialog = new SaveFileDialog { Filter = "PNG 그림|*.png", FileName = "멀티트래킹-" + DateTime.Now.ToString("yyyyMMdd-HHmmss") + ".png", OverwritePrompt = true }) {
                if (dialog.ShowDialog(this) != DialogResult.OK) { web.CoreWebView2.ExecuteScriptAsync("window.multiTrackingPngDone&&window.multiTrackingPngDone(false)"); return; }
                File.WriteAllBytes(dialog.FileName, Convert.FromBase64String(match.Groups[1].Value));
                web.CoreWebView2.ExecuteScriptAsync("window.multiTrackingPngDone&&window.multiTrackingPngDone(true," + json.Serialize(Path.GetFileName(dialog.FileName)) + ")");
            }
        } catch (Exception error) {
            try { web.CoreWebView2.ExecuteScriptAsync("window.multiTrackingPngDone&&window.multiTrackingPngDone(false," + json.Serialize("PNG 저장 실패: " + error.Message) + ")"); } catch { }
        }
    }
    void NotifyClose() {
        if (pagePath == "/quick-note.html" || pagePath == "/vi-monitor.html" || pagePath == "/short-stoploss.html" || pagePath == "/multi-tracking.html" || pagePath == "/multi-chart.html") return;
        try {
            var target = new Uri(current); var values = target.Fragment.TrimStart('#').Split('&');
            string id = values[0].Substring(3), token = rankPeerToken ?? values[1].Substring(6);
            var request = (HttpWebRequest)WebRequest.Create(allowed + "/api/rank-independent/peer/" + id);
            request.Method = "POST"; request.ContentType = "application/json"; request.Headers["Authorization"] = "Bearer " + token; request.Timeout = 1500;
            var bytes = System.Text.Encoding.UTF8.GetBytes("{\"close\":true}"); request.ContentLength = bytes.Length;
            using (var stream = request.GetRequestStream()) stream.Write(bytes, 0, bytes.Length);
            using (var response = request.GetResponse()) { }
        } catch { }
    }
    void RestoreBoundsFromDisk() {
        var area = Screen.PrimaryScreen.WorkingArea;
        int width = 1250, height = 800;
        if (pagePath == "/short-stoploss.html") {
            // 대주창 처음 크기: 화면 안쪽 1220×880(웹 화면 단위, 2026-11-28 청산 조건 박스로 1200×660 → 1220×840, 2026-11-29 현물 · 대주 탭 줄만큼 880). 이 앱은 화면 배율을 인식하므로 배율만큼 키우고 테두리 · 제목 표시줄을 더한다
            float dpi = 96; using (var g = CreateGraphics()) dpi = g.DpiX;
            width = (int)Math.Round(1220 * dpi / 96) + SystemInformation.FrameBorderSize.Width * 2;
            height = (int)Math.Round(880 * dpi / 96) + SystemInformation.CaptionHeight + SystemInformation.FrameBorderSize.Height * 2;
        }
        Bounds = new Rectangle(area.Left + 30, area.Top + 30, Math.Min(width, area.Width), Math.Min(height, area.Height));
        preferredBounds = Bounds;
        try {
            var values = json.Deserialize<int[]>(File.ReadAllText(Path.Combine(folder, "bounds.json")));
            var saved = new Rectangle(values[0], values[1], Math.Max(320, values[2]), Math.Max(160, values[3]));
            preferredBounds = saved;
            var screen = Screen.FromRectangle(saved).WorkingArea;
            saved.Width = Math.Min(saved.Width, screen.Width); saved.Height = Math.Min(saved.Height, screen.Height);
            saved.X = Math.Max(screen.Left, Math.Min(saved.X, screen.Right - saved.Width)); saved.Y = Math.Max(screen.Top, Math.Min(saved.Y, screen.Bottom - saved.Height)); Bounds = saved;
        } catch { }
    }
    void EnsureVisibleBounds() {
        if (WindowState != FormWindowState.Normal || movingBounds) return;
        string layout = GetDisplayLayout();
        if (layout != displayLayout) { displayLayout = layout; layoutChangedAt = DateTime.UtcNow; }
        // Remote display changes can arrive in several steps. Never adopt their
        // temporary window coordinates as the user's chosen placement.
        if ((DateTime.UtcNow - layoutChangedAt).TotalSeconds < 4) return;
        foreach (var screen in Screen.AllScreens) {
            if (screen.WorkingArea.Contains(preferredBounds)) {
                if (Bounds != preferredBounds) Bounds = preferredBounds;
                return;
            }
        }
        var bounds = Bounds;
        var area = Screen.FromRectangle(bounds).WorkingArea;
        var caption = new Rectangle(bounds.Left, bounds.Top, bounds.Width, SystemInformation.CaptionHeight + SystemInformation.FrameBorderSize.Height);
        var visible = Rectangle.Intersect(caption, area);
        if (visible.Width >= Math.Min(160, bounds.Width) && visible.Height == caption.Height) return;
        bounds.Width = Math.Min(bounds.Width, area.Width);
        bounds.Height = Math.Min(bounds.Height, area.Height);
        bounds.X = Math.Max(area.Left, Math.Min(bounds.X, area.Right - bounds.Width));
        bounds.Y = Math.Max(area.Top, Math.Min(bounds.Y, area.Bottom - bounds.Height));
        Bounds = bounds;
    }
    void RememberBounds() {
        if (WindowState == FormWindowState.Normal) preferredBounds = Bounds;
    }
    static string GetDisplayLayout() {
        var screens = Array.ConvertAll(Screen.AllScreens, screen => screen.DeviceName + ":" + screen.Bounds + ":" + screen.WorkingArea);
        Array.Sort(screens, StringComparer.Ordinal);
        return string.Join("|", screens);
    }
    protected override void WndProc(ref Message message) {
        if (message.Msg == 0x0231) movingBounds = true; // WM_ENTERSIZEMOVE
        base.WndProc(ref message);
    }
    void QueueBoundsRecovery() {
        if (exiting || IsDisposed || !IsHandleCreated) return;
        try { BeginInvoke(new Action(delegate { if (!IsDisposed && !exiting) EnsureVisibleBounds(); })); }
        catch (InvalidOperationException) { }
    }
    void DisplaySettingsChanged(object sender, EventArgs e) {
        if (exiting || IsDisposed || !IsHandleCreated) return;
        try { BeginInvoke(new Action(delegate { layoutChangedAt = DateTime.UtcNow; EnsureVisibleBounds(); })); }
        catch (InvalidOperationException) { }
    }
}

// 시장경보 팝업 창(2026-12-12): 테두리 없는 맨 위 창, 활성화하지 않고 뜬다(입력 중인 창을 빼앗지 않음). 어디를 눌러도 확인 처리한다.
internal sealed class AlertPopupForm : Form {
    protected override bool ShowWithoutActivation { get { return true; } }
    protected override CreateParams CreateParams { get { var p = base.CreateParams; p.ExStyle |= 0x08000000 | 0x00000008 | 0x00000080; return p; } } // NOACTIVATE | TOPMOST | TOOLWINDOW
    internal static Form Create(Screen screen, System.Collections.Generic.Dictionary<string, object> info, Action acknowledge) {
        string color = Convert.ToString(info["color"]);
        Color accent = color == "red" ? Color.FromArgb(201, 0, 0) : color == "blue" ? Color.FromArgb(37, 99, 235) : color == "green" ? Color.FromArgb(21, 128, 61) : color == "violet" ? Color.FromArgb(124, 58, 237) : Color.FromArgb(249, 115, 22);
        double until = info.ContainsKey("until") ? Convert.ToDouble(info["until"]) : 0;
        var form = new AlertPopupForm();
        form.FormBorderStyle = FormBorderStyle.None; form.ShowInTaskbar = false; form.TopMost = true; form.StartPosition = FormStartPosition.Manual;
        form.BackColor = Color.White; form.Padding = new Padding(8);
        var area = screen.Bounds;
        int width = Math.Max(720, Math.Min(1200, (int)(area.Width * 0.6))), height = Math.Max(420, Math.Min(640, (int)(area.Height * 0.5)));
        form.Size = new Size(width, height);
        form.Location = new Point(area.Left + (area.Width - width) / 2, area.Top + (area.Height - height) / 2);
        var border = new Panel { Dock = DockStyle.Fill, BackColor = accent, Padding = new Padding(6) };
        var body = new Panel { Dock = DockStyle.Fill, BackColor = Color.White };
        border.Controls.Add(body); form.Controls.Add(border);
        Func<string, float, FontStyle, Color, ContentAlignment, int, Label> label = delegate(string text, float size, FontStyle style, Color fore, ContentAlignment align, int h) {
            return new Label { Text = text, Dock = DockStyle.Top, Height = h, Font = new Font("맑은 고딕", size, style), ForeColor = fore, TextAlign = align, AutoSize = false };
        };
        var footer = label("아무 곳이나 눌러 확인(모든 창의 깜박임이 멈춥니다)", 12F, FontStyle.Regular, Color.FromArgb(71, 85, 105), ContentAlignment.MiddleCenter, 44);
        footer.Dock = DockStyle.Bottom; footer.BackColor = Color.FromArgb(241, 245, 249);
        var header = label(info.ContainsKey("header") ? Convert.ToString(info["header"]) : "⚠ 시장경보 · " + Convert.ToString(info["at"]) + " 발동", 18F, FontStyle.Bold, Color.White, ContentAlignment.MiddleLeft, 56);
        header.BackColor = accent; header.Padding = new Padding(16, 0, 0, 0);
        var action = label("[조치] " + Convert.ToString(info["action"]), 16F, FontStyle.Regular, Color.FromArgb(30, 41, 59), ContentAlignment.MiddleLeft, 64);
        var condition = label("[조건] " + Convert.ToString(info["condition"]), 16F, FontStyle.Regular, Color.FromArgb(30, 41, 59), ContentAlignment.MiddleLeft, 64);
        var count = label(until > 0 ? "" : (info.ContainsKey("final") && Convert.ToBoolean(info["final"]) ? "당일 시장 종료" : ""), 26F, FontStyle.Bold, Color.FromArgb(15, 23, 42), ContentAlignment.MiddleCenter, 64);
        count.Font = new Font("Consolas", 26F, FontStyle.Bold);
        var title = label(Convert.ToString(info["title"]), 30F, FontStyle.Bold, accent, ContentAlignment.MiddleCenter, 120);
        // Dock 순서: 나중에 넣은 것이 맨 위
        action.Padding = new Padding(24, 0, 24, 0); condition.Padding = new Padding(24, 0, 24, 0);
        foreach (var c in new Control[] { footer, action, condition, count, title, header }) body.Controls.Add(c);
        if (until > 0) {
            var timer = new System.Windows.Forms.Timer { Interval = 100 };
            timer.Tick += delegate {
                double left = until - (DateTime.UtcNow - new DateTime(1970, 1, 1)).TotalMilliseconds;
                if (left <= 0) count.Text = "해제 수신 대기";
                else count.Text = "해제까지(" + ((int)(left / 60000)).ToString("00") + ":" + ((int)(left / 1000) % 60).ToString("00") + ":" + ((int)left % 1000).ToString("000") + ")";
            };
            timer.Start(); form.Disposed += delegate { timer.Dispose(); };
        }
        EventHandler click = delegate { acknowledge(); };
        form.Click += click; border.Click += click; body.Click += click;
        foreach (Control c in body.Controls) c.Click += click;
        return form;
    }
}
