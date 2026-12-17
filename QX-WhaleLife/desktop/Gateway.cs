using System.IO;
using System.Net;
using System.Net.Http;
using System.Text.Json;
using System.Text.RegularExpressions;

namespace QX.WhaleLife.Desktop;

internal sealed class Gateway(Uri origin, int? nativePid = null, string? nativeInstance = null)
{
    private static readonly HttpClient Client = new(new SocketsHttpHandler
    {
        AllowAutoRedirect = false, UseProxy = false, UseCookies = false,
    }) { Timeout = Timeout.InfiniteTimeSpan };

    public Uri Origin { get; } = origin;

    public static Uri? ParseOrigin(string input)
    {
        // Inspect the original text so Uri normalization cannot admit implicit ports,
        // alternate loopback spellings, dot segments, userinfo, queries or fragments.
        var match = Regex.Match(input, @"\Ahttp://127\.0\.0\.1:([1-9][0-9]{0,4})/?\z",
            RegexOptions.CultureInvariant);
        if (!match.Success || !int.TryParse(match.Groups[1].Value, out var port) || port > 65535)
            return null;
        return new Uri($"http://127.0.0.1:{port}/");
    }

    public bool Allows(string input) =>
        Uri.TryCreate(input, UriKind.Absolute, out var uri) && uri.Scheme == Uri.UriSchemeHttp
        && uri.Host == "127.0.0.1" && uri.Port == Origin.Port && uri.UserInfo.Length == 0;

    public (string Action,string Ticket)? WorkspaceFolderRequest(string source, string json)
    {
        if (!Allows(source) || new Uri(source).PathAndQuery != "/plugins/qx-life/life.html")
            return null;
        var match = Regex.Match(json, "\\A\"qx\\.workspace\\.(choose|probe):([0-9a-f]{32})\"\\z", RegexOptions.CultureInvariant);
        return match.Success ? (match.Groups[1].Value, match.Groups[2].Value) : null;
    }

    public byte[]? NovelReferenceDraft(string source, string json)
    {
        if (!Allows(source) || new Uri(source).PathAndQuery != "/plugins/qx-life/life.html"
            || System.Text.Encoding.UTF8.GetByteCount(json) > 64 * 1024) return null;
        try
        {
            using var document = JsonDocument.Parse(json, new JsonDocumentOptions { MaxDepth = 12 });
            var root = document.RootElement;
            if (root.ValueKind != JsonValueKind.Object || root.EnumerateObject().Count() != 2
                || !root.TryGetProperty("type", out var type) || type.ValueKind != JsonValueKind.String
                || type.GetString() != "qx.novel.reference" || !root.TryGetProperty("job", out var job)
                || job.ValueKind != JsonValueKind.Object || job.EnumerateObject().Count() != 3
                || !job.TryGetProperty("requestHash", out var hash) || hash.ValueKind != JsonValueKind.String
                || !Regex.IsMatch(hash.GetString()!, @"\A[0-9a-f]{64}\z", RegexOptions.CultureInvariant)
                || !job.TryGetProperty("requestId", out var nonce) || nonce.ValueKind != JsonValueKind.String
                || !Guid.TryParseExact(nonce.GetString(), "D", out _)
                || !job.TryGetProperty("draft", out var draft) || draft.ValueKind != JsonValueKind.Object
                || draft.TryGetProperty("referenceSha256", out _)
                || !draft.TryGetProperty("model", out var model) || model.ValueKind != JsonValueKind.String
                || model.GetString() is not ("nai-diffusion-5-full" or "nai-diffusion-5-curated"))
                return null;
            return System.Text.Encoding.UTF8.GetBytes(job.GetRawText());
        }
        catch (JsonException) { return null; }
    }

    public bool AllowsChatArtwork(string input)
    {
        var prefix = Origin.GetLeftPart(UriPartial.Authority) + "/plugins/qx-life/assets.html#chat-art=";
        return input.StartsWith(prefix, StringComparison.Ordinal) &&
            Regex.IsMatch(input[prefix.Length..], @"\A[0-9a-f]{32}\z", RegexOptions.CultureInvariant);
    }

    public string? NovelOperatorTicket(string input)
    {
        var prefix = Origin.GetLeftPart(UriPartial.Authority) + "/plugins/qx-life/open-novel-operator#chat-draft=";
        return input.StartsWith(prefix, StringComparison.Ordinal) &&
            Regex.IsMatch(input[prefix.Length..], @"\A[0-9a-f]{32}\z", RegexOptions.CultureInvariant) ? input[prefix.Length..] : null;
    }

    public async Task<byte[]?> NovelDraftAsync(string ticket, string cookie, CancellationToken cancellation)
    {
        if (nativePid is null || !Regex.IsMatch(ticket, @"\A[0-9a-f]{32}\z", RegexOptions.CultureInvariant)
            || !Regex.IsMatch(cookie, @"\A[a-f0-9]{64}\z", RegexOptions.CultureInvariant)) return null;
        using var deadline = CancellationTokenSource.CreateLinkedTokenSource(cancellation);
        deadline.CancelAfter(TimeSpan.FromSeconds(4));
        using var message = new HttpRequestMessage(HttpMethod.Get, new Uri(Origin, "/plugins/qx-life/local-art-result?ticket=" + ticket));
        message.Headers.TryAddWithoutValidation("Cookie", "whale=" + cookie);
        using var response = await Client.SendAsync(message, HttpCompletionOption.ResponseHeadersRead, deadline.Token);
        if (response.StatusCode != HttpStatusCode.OK || response.Content.Headers.ContentType?.MediaType != "application/json") return null;
        const int limit = 64 * 1024; // MAX_NOVEL_JOB_BYTES
        using var stream = await response.Content.ReadAsStreamAsync(deadline.Token);
        var buffer = new byte[limit + 1];
        try
        {
            var n = await stream.ReadAtLeastAsync(buffer, buffer.Length, false, deadline.Token);
            if (n == 0 || n > limit) return null;
            using var doc = JsonDocument.Parse(buffer.AsMemory(0, n));
            var body = doc.RootElement;
            if (body.ValueKind != JsonValueKind.Object ||
                !body.TryGetProperty("draft", out var draft) || draft.ValueKind != JsonValueKind.Object ||
                !body.TryGetProperty("requestId", out var request) || request.ValueKind != JsonValueKind.String ||
                !Guid.TryParseExact(request.GetString(), "D", out var key) || key.ToString("N") != ticket ||
                !body.TryGetProperty("requestHash", out var hash) || hash.ValueKind != JsonValueKind.String ||
                !Regex.IsMatch(hash.GetString()!, @"\A[a-f0-9]{64}\z", RegexOptions.CultureInvariant))
                return null;
            return buffer[..n];
        }
        finally { Array.Clear(buffer); }
    }

    public bool AllowsResource(string input) =>
        Allows(input) ||
        (Uri.TryCreate(input, UriKind.Absolute, out var uri) && uri.Scheme == "ws"
            && uri.Host == "127.0.0.1" && uri.Port == Origin.Port && uri.UserInfo.Length == 0)
        || (input.StartsWith("blob:", StringComparison.Ordinal) && Allows(input[5..]))
        || input.StartsWith("data:image/", StringComparison.OrdinalIgnoreCase);

    // A blank-password host already accepts this exact native login. A protected
    // host returns 401; we leave its own login form to the operator. Nothing from
    // this exchange is logged, and the normal upstream cookie still gates its RPCs.
    public async Task<string?> TryNativeBlankLoginAsync(CancellationToken cancellation)
    {
        if (nativePid is null) return null;
        using var deadline = CancellationTokenSource.CreateLinkedTokenSource(cancellation);
        deadline.CancelAfter(TimeSpan.FromSeconds(4));
        try
        {
            using var message = new HttpRequestMessage(HttpMethod.Post, new Uri(Origin, "/api/login"));
            message.Content = new StringContent("""{"password":""}""", System.Text.Encoding.UTF8, "application/json");
            message.Headers.TryAddWithoutValidation("Origin", Origin.GetLeftPart(UriPartial.Authority));
            using var response = await Client.SendAsync(message, HttpCompletionOption.ResponseHeadersRead, deadline.Token);
            if (response.StatusCode != HttpStatusCode.OK || !response.Headers.TryGetValues("Set-Cookie", out var cookies))
                return null;
            var matched = cookies.Select(header => Regex.Match(header,
                @"\Awhale=([a-f0-9]{64}); HttpOnly; SameSite=Strict; Path=/\z", RegexOptions.CultureInvariant))
                .Where(match => match.Success).ToArray();
            return matched.Length == 1 ? matched[0].Groups[1].Value : null;
        }
        catch (Exception ex) when (ex is HttpRequestException or IOException or OperationCanceledException or InvalidOperationException)
        {
            return null;
        }
    }

    public async Task<bool> IsReadyAsync(CancellationToken cancellation)
    {
        using var deadline = CancellationTokenSource.CreateLinkedTokenSource(cancellation);
        deadline.CancelAfter(TimeSpan.FromSeconds(4));
        try
        {
            using var response = await Client.GetAsync(new Uri(Origin, nativePid is null ? "/api/status" : "/__qx_native_ready"),
                HttpCompletionOption.ResponseHeadersRead, deadline.Token);
            if (response.StatusCode != HttpStatusCode.OK ||
                response.Content.Headers.ContentType?.MediaType != "application/json")
                return false;

            const int limit = 32 * 1024;
            using var stream = await response.Content.ReadAsStreamAsync(deadline.Token);
            var buffer = new byte[limit + 1];
            try
            {
                var count = await stream.ReadAtLeastAsync(buffer, buffer.Length,
                    false, deadline.Token);
                if (count > limit) return false;
                // Only use identity. Never log the body or transfer its token to the browser.
                using var doc = JsonDocument.Parse(buffer.AsMemory(0, count));
                var root = doc.RootElement;
                if (root.ValueKind != JsonValueKind.Object) return false;
                if (nativePid is not null)
                    return root.TryGetProperty("pid", out var pid) && pid.ValueKind == JsonValueKind.Number
                        && pid.TryGetInt32(out var observedPid) && observedPid == nativePid
                        && root.TryGetProperty("instance", out var instance) && instance.ValueKind == JsonValueKind.String
                        && instance.ValueEquals(nativeInstance)
                        && root.TryGetProperty("url", out var url) && url.ValueKind == JsonValueKind.String
                        && ParseOrigin(url.GetString() ?? "") == Origin;
                return root.TryGetProperty("identity", out var identity)
                    && identity.ValueKind == JsonValueKind.Object
                    && identity.TryGetProperty("id", out var id)
                    && id.ValueKind == JsonValueKind.String && id.ValueEquals("qx");
            }
            finally { Array.Clear(buffer); }
        }
        catch (Exception ex) when (ex is HttpRequestException or IOException or JsonException
            or OperationCanceledException or InvalidOperationException)
        {
            return false;
        }
    }
}
