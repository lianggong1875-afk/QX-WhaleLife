using System.IO;
using System.Net;
using System.Net.Sockets;
using System.Text;
using System.Text.Json;
using QX.WhaleLife.Desktop;

static void Expect(bool result)
{
    if (!result) throw new Exception("Gateway smoke assertion failed.");
}

foreach (var bad in new[] {
    "http://127.0.0.1", "http://127.0.0.1:0", "http://127.0.0.1:65536",
    "http://localhost:3210", "http://2130706433:3210", "http://[::1]:3210",
    "https://127.0.0.1:3210", "http://a@127.0.0.1:3210", "http://127.0.0.1:3210/a/..",
    "http://127.0.0.1:3210/?x=y", "http://127.0.0.1:3210/#x", "http://127.0.0.1:3210/\n"
}) Expect(Gateway.ParseOrigin(bad) is null);
var known = new Gateway(Gateway.ParseOrigin("http://127.0.0.1:3210/")!);
Expect(known.Allows("http://127.0.0.1:3210/api/status"));
Expect(!known.Allows("http://127.0.0.1:3211/api/status"));
Expect(!known.Allows("https://127.0.0.1:3210/api/status"));
Expect(!known.Allows("mailto:test@example.com"));
Expect(known.AllowsResource("ws://127.0.0.1:3210/ws"));
Expect(known.AllowsResource("blob:http://127.0.0.1:3210/blob"));
Expect(known.AllowsResource("data:image/png;base64,abc"));
Expect(!known.AllowsResource("ws://127.0.0.1:3211/ws"));
Expect(!known.AllowsResource("data:text/html,abc"));
const string pickerId = "8ee4f9bfd13844afaf81cd52b7eef894";
const string pickerPage = "http://127.0.0.1:3210/plugins/qx-life/life.html";
var pickerRequest = JsonSerializer.Serialize("qx.workspace.choose:" + pickerId);
Expect(known.WorkspaceFolderRequest(pickerPage + "#memory", pickerRequest) == ("choose", pickerId));
Expect(known.WorkspaceFolderRequest(pickerPage, pickerRequest) == ("choose", pickerId));
Expect(known.WorkspaceFolderRequest(pickerPage, pickerRequest.Replace("choose", "probe")) == ("probe", pickerId));
foreach (var source in new[] { pickerPage.Replace(":3210", ":3211"), pickerPage.Replace("127.0.0.1", "example.com"),
    pickerPage + "?pretender=1", pickerPage.Replace("life.html", "assets.html"), "file:///plugins/qx-life/life.html",
    "http://127.0.0.1:3210/#chat", pickerPage.Replace("://", "://user@") })
    Expect(known.WorkspaceFolderRequest(source, pickerRequest) is null);
foreach (var message in new[] { """{"cmd":"start"}""", JsonSerializer.Serialize("qx.workspace.choose:D:/private"),
    pickerRequest.Replace("choose", "read"), pickerRequest.Replace("qx.workspace", "qxXworkspace"),
    pickerRequest.Replace("8ee4", "zzzz"), pickerRequest + " " })
    Expect(known.WorkspaceFolderRequest(pickerPage, message) is null);

var refJob = JsonSerializer.Serialize(new { type = "qx.novel.reference", job = new {
    draft = new { model = "nai-diffusion-5-full" }, requestId = Guid.NewGuid().ToString("D"), requestHash = new string('a',64)
} });
Expect(known.NovelReferenceDraft(pickerPage, refJob) is not null);
Expect(known.NovelReferenceDraft(pickerPage+"?pretender=1", refJob) is null);
Expect(known.NovelReferenceDraft(pickerPage.Replace(":3210",":3211"), refJob) is null);
Expect(known.NovelReferenceDraft(pickerPage, refJob.Replace("5-full","4-5-full")) is null);
Expect(known.NovelReferenceDraft(pickerPage, refJob.Replace("\"draft\":","\"referenceFile\":\"outside.png\",\"draft\":")) is null);
Expect(known.NovelReferenceDraft(pickerPage, refJob+new string(' ',64*1024)) is null);

const string artUrl = "http://127.0.0.1:3210/plugins/qx-life/assets.html#chat-art=8ee4f9bfd13844afaf81cd52b7eef894";
Expect(known.AllowsChatArtwork(artUrl));
foreach (var invalid in new[] { artUrl.Replace(":3210", ":3211"), artUrl.Replace("127.0.0.1", "127.0.1"),
    artUrl.Replace("://", "://user@"), artUrl.Replace("http", "https"), artUrl.Replace("assets.html", "life.html"),
    artUrl.Replace(".html#", ".html?x=1#"), artUrl.Replace("chat-art", "art"), artUrl + "\n", artUrl + "ff",
    artUrl.Replace("8ee4", "8EE4") }) Expect(!known.AllowsChatArtwork(invalid));

const string operatorUrl = "http://127.0.0.1:3210/plugins/qx-life/open-novel-operator#chat-draft=8ee4f9bfd13844afaf81cd52b7eef894";
Expect(known.NovelOperatorTicket(operatorUrl) == pickerId);
foreach (var invalid in new[] { operatorUrl.Replace(":3210", ":3211"), operatorUrl.Replace("://", "://user@"),
    operatorUrl.Replace("#chat-draft", "?command=pwsh#chat-draft"), operatorUrl + "/script.ps1",
    operatorUrl.Replace("8ee4", "8EE4"), artUrl })
    Expect(known.NovelOperatorTicket(invalid) is null);

var novelScript = Path.Combine(Path.GetTempPath(), "qx-novel-smoke", "Invoke-NovelArt.ps1");
var novelStart = NovelOperator.BuildStartInfo("pwsh.exe", novelScript, pickerId, "node.exe");
Expect(!novelStart.UseShellExecute);
Expect(!novelStart.CreateNoWindow);
Expect(novelStart.WorkingDirectory == Path.GetDirectoryName(novelScript));
Expect(novelStart.ArgumentList.SequenceEqual(new[] {
    "-NoProfile", "-File", novelScript, "-DraftPipe", pickerId, "-NodePath", "node.exe"
}));
var novelWithRef = NovelOperator.BuildStartInfo("pwsh.exe", novelScript, pickerId, "node.exe", "ref.png");
Expect(!novelWithRef.UseShellExecute);
Expect(!novelWithRef.CreateNoWindow);
Expect(novelWithRef.ArgumentList.SequenceEqual(new[] {
    "-NoProfile", "-File", novelScript, "-DraftPipe", pickerId, "-NodePath", "node.exe", "-ReferenceFile", "ref.png"
}));

using var listener = new TcpListener(IPAddress.Loopback, 0);
listener.Start();
var live = new Gateway(Gateway.ParseOrigin($"http://127.0.0.1:{((IPEndPoint)listener.LocalEndpoint).Port}")!);
async Task<bool> Send(string body, string status = "200 OK", string media = "application/json", string extra = "", Gateway? target = null)
{
    var check = (target ?? live).IsReadyAsync(CancellationToken.None);
    using var socket = await listener.AcceptTcpClientAsync();
    using var stream = socket.GetStream();
    using var reader = new StreamReader(stream, leaveOpen: true);
    Expect(await reader.ReadLineAsync() == (target is null
        ? "GET /api/status HTTP/1.1"
        : "GET /__qx_native_ready HTTP/1.1"));
    string? line;
    do { line = await reader.ReadLineAsync(); } while (!string.IsNullOrEmpty(line));
    var bytes = Encoding.UTF8.GetBytes(body);
    await stream.WriteAsync(Encoding.ASCII.GetBytes($"HTTP/1.1 {status}\r\nConnection: close\r\nContent-Type: {media}\r\nContent-Length: {bytes.Length}\r\n{extra}\r\n"));
    await stream.WriteAsync(bytes);
    return await check;
}
const string valid = """{"identity":{"id":"qx"},"token":"not-for-logging"}""";
Expect(await Send(valid));
Expect(!await Send("""{"identity":{"id":"wrong"}}"""));
Expect(!await Send("""{"identity":null}"""));
Expect(!await Send("{"));
Expect(!await Send(valid, media: "text/html"));
Expect(!await Send(valid, "302 Found", extra: "Location: http://127.0.0.1:1/\r\n"));
Expect(!await Send(valid + new string(' ', 32768)));
var native = new Gateway(live.Origin, 123, "75c0ba09d9eab697248097de5fe593c7");
var nativeBody = System.Text.Json.JsonSerializer.Serialize(new {
    url = live.Origin.AbsoluteUri, pid = 123, instance = "75c0ba09d9eab697248097de5fe593c7"
});
Expect(await Send(nativeBody, target: native));
Expect(!await Send(nativeBody.Replace("123", "124"), target: native));
Expect(!await Send(nativeBody.Replace("75c0", "45d0"), target: native));
Expect(!await Send(valid, target: native));
Expect(!await Send(nativeBody.Replace(live.Origin.AbsoluteUri, "http://127.0.0.1:1"), target: native));
listener.Stop();
Expect(!await live.IsReadyAsync(CancellationToken.None));
if (args.Length == 1 && args[0] != "--stop-retry" && args[0] != "--diagnostics")
{
    var real = new Gateway(Gateway.ParseOrigin(args[0]) ?? throw new ArgumentException());
    Expect(await real.IsReadyAsync(CancellationToken.None));
}
Console.WriteLine("Gateway smoke assertions passed.");

if (args.Length == 4 && args[0] == "--native")
{
    // This path is created by the test, never supplied by an operator.
    // Its name checks argument passing through spaces and Unicode.
    var owned = Directory.CreateTempSubdirectory("QX 测试 空格 ");
    var data = Path.Combine(owned.FullName, "data");
    using var host = new NativeHost(new InstallConfig(
        Path.GetFullPath(args[1]), Path.GetFullPath(args[2]), Path.GetFullPath(args[3]),
        data, Path.Combine(owned.FullName, "web")), new LifecycleLog(data));
    var stopped = false;
    try
    {
        var first = await host.ConnectAsync(CancellationToken.None);
        Expect(first is not null);
        Expect(File.Exists(Path.Combine(data, "native-runtime.lock")));
        Expect(File.Exists(Path.Combine(data, LifecycleLog.FileName)));
        Expect((await first!.TryNativeBlankLoginAsync(CancellationToken.None))?.Length == 64);
        Expect(await host.ConnectAsync(CancellationToken.None) == first);
    }
    finally
    {
        stopped = await host.StopAsync();
        if (stopped && !File.Exists(Path.Combine(data, "native-runtime.lock")) &&
            !File.Exists(Path.Combine(data, "native-runtime.json")))
            owned.Delete(true);
    }
    Expect(stopped && !owned.Exists);
    Console.WriteLine("Actual isolated native host startup and cooperative shutdown passed.");
}

if (args.Length == 1 && args[0] == "--stop-retry")
{
    if (!OperatingSystem.IsWindows())
    {
        Console.WriteLine("SKIP: Windows named-event retry test.");
        return 77;
    }
    // Keep ownership on one thread. No files or production processes are involved.
    var key = Path.Combine(Path.GetTempPath(), "qx-test-stop-" + Guid.NewGuid().ToString("N"));
    using var done = new AutoResetEvent(false);
    using var desktop = new DesktopInstance(key);
    Expect(desktop.Enter());
    int signals = 0;
    desktop.Listen(() => {}, () => { Interlocked.Increment(ref signals); done.Set(); });
    for (var i = 0; i < 2; i++)
    {
        // Separate thread prevents recursive acquisition of the test desktop's mutex.
        Expect(Task.Run(() =>
        {
            if (!OperatingSystem.IsWindows()) return false;
            using var request = new DesktopInstance(key);
            return !request.Enter() && request.Request("stop");
        }).GetAwaiter().GetResult());
        Expect(done.WaitOne(2500));
        // The first refusal is simulated by keeping the listener and mutex alive.
        Expect(Volatile.Read(ref signals) == i + 1);
    }
    Console.WriteLine("Windows stop signal remains retryable after simulated first refusal.");
}

if (args.Length == 2 && args[0] == "--visibility")
{
    var owned = Directory.CreateTempSubdirectory("QX 模拟 托盘 ");
    var fake = Path.Combine(owned.FullName, "host-fixture.mjs");
    var recorder = Path.Combine(owned.FullName, "stdin.log");
    await File.WriteAllTextAsync(fake, """
    import { createServer } from 'node:http';
    import { appendFileSync } from 'node:fs';
    import { createInterface } from 'node:readline';
    const output = process.argv[process.argv.indexOf('--data') + 1];
    const instance = '3449e537341bd912764b71310fef148a';
    let endpoint;
    const server = createServer((request, response) => {
      response.writeHead(200, {'Content-Type':'application/json'});
      response.end(JSON.stringify(endpoint));
    });
    server.listen(0, '127.0.0.1', () => {
      endpoint = { url:'http://127.0.0.1:' + server.address().port, pid:process.pid, instance };
      console.log('QX-NATIVE-READY ' + JSON.stringify(endpoint));
    });
    const input = createInterface({input:process.stdin});
    input.on('line', line => {
      appendFileSync(output, line + '\n', {encoding:'utf8'});
      if(line==='stop'){ input.close(); process.stdin.pause(); server.close(() => process.exit(0)); server.closeAllConnections(); }
    });
    """);
    using var host = new NativeHost(new InstallConfig(Path.GetFullPath(args[1]), fake,
        owned.FullName, recorder, Path.Combine(owned.FullName, "web")));
    var stopped = false;
    try
    {
        await host.SetVisibilityAsync(true, 1); // No child: do not seed background as a policy.
        var first = await host.ConnectAsync(CancellationToken.None);
        Expect(first is not null && !File.Exists(recorder));
        await host.SetVisibilityAsync(true, 2);
        await host.SetVisibilityAsync(false, 3);
        await host.SetVisibilityAsync(true, 2); // Stale hide after restoration.
        Expect(await host.ConnectAsync(CancellationToken.None) == first);
    }
    finally { stopped = await host.StopAsync(); }
    Expect(stopped);
    Expect((await File.ReadAllLinesAsync(recorder)).SequenceEqual(new[] {"background", "foreground", "stop"}));
    owned.Delete(true);
    Console.WriteLine("Owned fake child received reversible visibility and stop controls exactly once.");
}

if (args.Length == 2 && args[0] == "--host-lifecycle")
{
    var trial = Directory.CreateTempSubdirectory("QX 进程试验 ");
    var fixture = Path.Combine(trial.FullName, "host.mjs");
    var data = Directory.CreateDirectory(Path.Combine(trial.FullName, "data")).FullName;
    File.WriteAllText(Path.Combine(data, "native-runtime.format"), "QX_WHALELIFE_NATIVE_HOST_V1\n");
    var firstStopped = Path.Combine(data, "first-stopped");
    var started = Path.Combine(data, "start");
    var noReady = Path.Combine(data, "no-ready");
    var logPath = Path.Combine(data, LifecycleLog.FileName);
    const string canary = "SYNTHETIC_CHAT_AND_CREDENTIAL_CANARY";
    File.WriteAllText(fixture, """
        import {createServer} from 'node:http';
        import {appendFileSync, existsSync} from 'node:fs';
        import {join} from 'node:path';
        import {createInterface} from 'node:readline';
        const data=process.argv[process.argv.indexOf('--data')+1];
        const firstStopped=join(data,'first-stopped');
        const first=!existsSync(firstStopped), noReady=existsSync(join(data,'no-ready'));
        const canary='SYNTHETIC_CHAT_AND_CREDENTIAL_CANARY';
        let endpoint, stopRequested=false;
        const server=createServer((_req,res)=>{
          res.writeHead(200,{'Content-Type':'application/json'});
          res.end(JSON.stringify(first ? {...endpoint,pid:process.pid+1} : endpoint));
        });
        const input=createInterface({input:process.stdin});
        input.on('line',line=>{
          if(line==='background')process.exit(73);
          if(line==='stop'){
            stopRequested=true;
            if(first)appendFileSync(firstStopped,'stopped\n');
            appendFileSync(join(data,'stop'), '1\n');
            input.close(); process.stdin.pause();
            server.close(() => process.exit(0)); server.closeAllConnections();
          }
        });
        input.on('close',()=>{
          if(stopRequested)return;
          // A final diagnostic burst after stdin EOF cannot succeed if the shell
          // drops the output pipes at the same time as its input pipe.
          process.stderr.on('error',error=>appendFileSync(join(data,'pipe-error'),error.code+'\n'));
          process.stderr.write(canary.repeat(50000),error=>{
            if(!error)appendFileSync(join(data,'eof'),'1\n');
            server.close();server.closeAllConnections();
          });
        });
        setTimeout(()=>process.exit(78),12000).unref();
        server.listen(0,'127.0.0.1',()=>{
          appendFileSync(join(data,'start'),'1\n');
          if(noReady)return;
          endpoint={url:'http://127.0.0.1:'+server.address().port,pid:process.pid,instance:'80123456789abcdef0123456789abcde'};
          process.stderr.write(canary.repeat(50000));
          process.stdout.write(canary.repeat(50000)+'\n');
          process.stdout.write('QX-NATIVE-READY {'+canary+'}\n');
          console.log('QX-NATIVE-READY '+ JSON.stringify(endpoint));
        });
        """);
    var config = new InstallConfig(Path.GetFullPath(args[1]), fixture,
        trial.FullName, data, Path.Combine(trial.FullName, "web"));
    var log = new LifecycleLog(data);
    async Task WaitFor(string marker, int count)
    {
        using var deadline = new CancellationTokenSource(TimeSpan.FromSeconds(5));
        while(!File.Exists(marker) || File.ReadLines(marker).Count() < count)
            await Task.Delay(25, deadline.Token);
    }

    try
    {
        using (var host = new NativeHost(config, log))
        {
            try
            {
                Expect(await host.ConnectAsync(CancellationToken.None) is null);
                if (!File.Exists(firstStopped))
                    throw new Exception("An identity-rejected native process still owns the session. Reconnect cannot replace it.");
                var running = await host.ConnectAsync(CancellationToken.None);
                Expect(running is not null);
                var exited = new TaskCompletionSource<Gateway>(TaskCreationOptions.RunContinuationsAsynchronously);
                host.Disconnected += current => exited.TrySetResult(current);
                await host.SetVisibilityAsync(true, 1);
                Expect(await exited.Task.WaitAsync(TimeSpan.FromSeconds(5)) == running);
                Expect(File.ReadLines(started).Count() == 2); // No hidden auto-restart.
                var reopened = await host.ConnectAsync(CancellationToken.None);
                Expect(reopened is not null && reopened != running);
            }
            finally { Expect(await host.StopAsync()); }
        }
        Console.WriteLine("Identity rejection, abnormal exit while hidden, reconnect and cooperative stop passed.");

        using (var host = new NativeHost(config, log))
        using (var cancellation = new CancellationTokenSource())
        {
            File.WriteAllText(noReady, "");
            var pending = host.ConnectAsync(cancellation.Token);
            await WaitFor(started, 4);
            cancellation.Cancel();
            Expect(await pending.WaitAsync(TimeSpan.FromSeconds(2)) is null);
            Expect(File.ReadLines(Path.Combine(data,"stop")).Count() == 2); // Cancel is not a second stop.
            Expect(await host.StopAsync().WaitAsync(TimeSpan.FromSeconds(5)));
            Expect(File.ReadLines(Path.Combine(data,"stop")).Count() == 3);
            File.Delete(noReady);
        }
        Console.WriteLine("Cancelling startup releases the state gate and sends no extra stop command.");

        using (var host = new NativeHost(config, log))
            Expect(await host.ConnectAsync(CancellationToken.None) is not null);
        await WaitFor(Path.Combine(data,"eof"),1);
        var contents = File.ReadAllText(logPath);
        Expect(!contents.Contains(canary, StringComparison.Ordinal) &&
            !contents.Contains(data, StringComparison.Ordinal) && !contents.Contains("http://127", StringComparison.Ordinal));
        var rows = File.ReadLines(logPath).Skip(1).Select(line => JsonSerializer.Deserialize<JsonElement>(line)).ToArray();
        Expect(rows.Count(e => e.GetProperty("event").GetString() == "NativeUnexpectedExit" &&
            e.GetProperty("code").GetInt32() == 73) == 1);
        Expect(rows.Count(e => e.GetProperty("event").GetString() == "NativeExitAfterStopRequest") == 3);
        Expect(rows.Count(e => e.GetProperty("event").GetString() == "NativeReadinessFailed") == 1);
        Expect(rows.Count(e => e.GetProperty("event").GetString() == "NativePipeReleased") == 1);
        Expect(!File.Exists(Path.Combine(data, "pipe-error")));
        Expect(rows.Count(e => e.GetProperty("event").GetString() == "NativeExitAfterEof" &&
            e.GetProperty("code").GetInt32() == 0) == 1);
        Console.WriteLine("Disposal sends EOF. One numeric exit observation recorded; stdout, stderr, credentials and paths not recorded.");
    }
    finally { trial.Delete(true); }
}

if (args.Length == 1 && args[0] == "--diagnostics")
{
    var trial = Directory.CreateTempSubdirectory("QX 诊断 ");
    try
    {
        var path = Path.Combine(trial.FullName, LifecycleLog.FileName);
        var log = new LifecycleLog(trial.FullName);
        log.Write(LifecycleEvent.DesktopStarted);
        Expect(!File.Exists(path)); // Empty until Node marks the root.
        File.WriteAllText(Path.Combine(trial.FullName, "native-runtime.format"), "QX_WHALELIFE_NATIVE_HOST_V1\r\n");
        File.WriteAllText(path, "unowned content");
        log.Write(LifecycleEvent.DesktopStarted);
        Expect(File.ReadAllText(path) == "unowned content");
        File.Delete(path);
        if (!OperatingSystem.IsWindows())
        {
            var outside = Path.Combine(trial.FullName, "canary");
            File.CreateSymbolicLink(path, outside);
            log.Write(LifecycleEvent.DesktopStarted);
            Expect(!File.Exists(outside)); // A broken symlink is not an owned diagnostics file.
            File.Delete(path);
        }
        for (var i = 0; i < 1000; i++)
        {
            log.Write(LifecycleEvent.NativeUnexpectedExit, i);
            Expect(new FileInfo(path).Length <= LifecycleLog.MaxBytes);
        }
        var lines = File.ReadAllLines(path);
        Expect(lines[0] == """{"schema":1,"type":"qx-desktop-lifecycle"}""");
        var tail = JsonSerializer.Deserialize<JsonElement>(lines[^1]);
        Expect(tail.GetProperty("code").GetInt32() == 999);
        Expect(Directory.EnumerateFiles(trial.FullName).Count() == 2);
        Console.WriteLine("Diagnostics stays in one bounded file and preserves foreign files and unformatted roots.");
    }
    finally { trial.Delete(true); }
}
return 0;
