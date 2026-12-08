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
    [STAThread] static void Main(string[] args) {
        Application.EnableVisualStyles(); Application.SetCompatibleTextRenderingDefault(false);
        string url;
        try { url = Validate(args.Length > 0 ? args[0] : ""); }
        catch (Exception error) { MessageBox.Show(error.Message, "독립창"); return; }
        if (new Uri(url).AbsolutePath == "/quick-note.html") Identity = "MarketThrough.Note.Independent.v1";
        if (new Uri(url).AbsolutePath == "/vi-monitor.html") Identity = "MarketThrough.VI.Independent.v1";
        if (new Uri(url).AbsolutePath == "/short-stoploss.html") Identity = "MarketThrough.ShortStopLoss.Independent.v1";
        if (new Uri(url).AbsolutePath == "/multi-tracking.html") Identity = "MarketThrough.MultiTracking.Independent.v1";
        bool created;
        using (var mutex = new Mutex(true, "Local\\" + Identity, out created)) {
            if (!created) {
                try { using (var pipe = new NamedPipeClientStream(".", Identity, PipeDirection.Out)) {
                    pipe.Connect(3000); using (var writer = new StreamWriter(pipe)) { writer.WriteLine(url); writer.Flush(); }
                }} catch { MessageBox.Show("이미 실행된 독립창을 닫고 다시 실행하세요.", "독립창"); }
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
        bool vi = target.AbsolutePath == "/vi-monitor.html" || target.AbsolutePath == "/short-stoploss.html" || target.AbsolutePath == "/multi-tracking.html"; // 대주창(2026-11-20) · 멀티 트래킹(2026-12-08)도 VI 창처럼 #token=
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
        folder = stateDirectory ?? Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "MarketThrough", "State", pagePath == "/quick-note.html" ? "Note" : pagePath == "/vi-monitor.html" ? "VI" : pagePath == "/short-stoploss.html" ? "ShortStopLoss" : pagePath == "/multi-tracking.html" ? "MultiTracking" : "");
        initial = url; current = url; allowed = new Uri(url).GetLeftPart(UriPartial.Authority);
        Text = "MarketThrough 독립창"; Font = new Font("맑은 고딕", 9F); FormBorderStyle = FormBorderStyle.Sizable; BackColor = Color.FromArgb(210, 218, 230);
        if (pagePath == "/quick-note.html") Text = "MarketThrough 노트";
        if (pagePath == "/vi-monitor.html") Text = "MarketThrough VI 모니터링";
        if (pagePath == "/short-stoploss.html") Text = "MarketThrough 주문"; // 2026-11-29 대주 StopLoss → 주문(현물 · 대주 탭)
        if (pagePath == "/multi-tracking.html") Text = "MarketThrough 멀티 트래킹";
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
                var env = await CoreWebView2Environment.CreateAsync(null, Path.Combine(folder, "WebView2"));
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
                ready = true; web.CoreWebView2.Navigate(initial);
                var thread = new Thread(Listen); thread.IsBackground = true; thread.Start();
            } catch (Exception error) { MessageBox.Show("WebView2를 초기화할 수 없습니다. 독립창 앱을 다시 설치하세요.\n" + error.Message, "독립창"); Close(); }
        };
        FormClosing += delegate(object sender, FormClosingEventArgs e) {
            if (pagePath == "/quick-note.html" && noteDirty && MessageBox.Show(this, "저장하지 않은 변경 내용을 버리고 닫을까요?", "노트", MessageBoxButtons.OKCancel, MessageBoxIcon.Question) != DialogResult.OK) { e.Cancel = true; return; }
            boundsRecovery.Stop();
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
                    if (url != null && !exiting) BeginInvoke(new Action(delegate {
                        try { Program.Validate("marketthrough://open?url=" + Uri.EscapeDataString(url));
                            if (new Uri(url).AbsolutePath != pagePath || new Uri(url).GetLeftPart(UriPartial.Authority) != allowed) return;
                            NotifyClose(); current = url; rankPeerToken = null; allowed = new Uri(url).GetLeftPart(UriPartial.Authority);
                            WindowState = FormWindowState.Normal; TopMost = false; EnsureVisibleBounds(); Show(); BringToFront(); Activate();
                            if (pagePath == "/quick-note.html") web.CoreWebView2.ExecuteScriptAsync("window.refreshNativeNoteCredentials(" + json.Serialize(new Uri(url).Fragment.Substring(7)) + ")");
                            else if (pagePath == "/vi-monitor.html") web.CoreWebView2.ExecuteScriptAsync("window.refreshNativeViCredentials(" + json.Serialize(new Uri(url).Fragment.Substring(7)) + ")");
                            else if (pagePath == "/short-stoploss.html") web.CoreWebView2.ExecuteScriptAsync("window.refreshNativeShortStopLossCredentials(" + json.Serialize(new Uri(url).Fragment.Substring(7)) + ")");
                            else if (pagePath == "/multi-tracking.html") web.CoreWebView2.ExecuteScriptAsync("window.refreshNativeMultiTrackingCredentials(" + json.Serialize(new Uri(url).Fragment.Substring(7)) + ")");
                            else web.CoreWebView2.Navigate(url);
                        } catch { }
                    }));
                }
            } catch { if (exiting) return; }
        }
    }
    void NotifyClose() {
        if (pagePath == "/quick-note.html" || pagePath == "/vi-monitor.html" || pagePath == "/short-stoploss.html" || pagePath == "/multi-tracking.html") return;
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
