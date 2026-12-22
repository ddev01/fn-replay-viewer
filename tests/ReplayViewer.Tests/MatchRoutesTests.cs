using System.Net;
using System.Reflection;
using System.Text;

namespace ReplayViewer.Tests;

public sealed class MatchRoutesTests : IAsyncLifetime
{
    private static readonly MatchDocument Match = new(
        "demo.replay",
        DateTimeOffset.UnixEpoch,
        null,
        null,
        null,
        null,
        null,
        null,
        null,
        [],
        []
    );

    private readonly FakeScraper _scraper = new();
    private LoopbackRoute _server = null!;

    public async ValueTask InitializeAsync()
    {
        var routes = new MatchRoutes(_scraper);
        _server = await LoopbackRoute.StartAsync(
            async (context, cancellationToken) =>
            {
                await routes.HandleAsync(context, cancellationToken);
                return true;
            }
        );
    }

    public async ValueTask DisposeAsync() => await _server.DisposeAsync();

    [Fact]
    public async Task Post_delete_passes_the_names_on_and_rejects_a_bad_body()
    {
        using var ok = await PostTo("/api/demos/delete", "{\"names\":[\"a.replay\"]}");
        using var bad = await PostTo("/api/demos/delete", "{\"names\":[1]}");

        Assert.Equal(HttpStatusCode.OK, ok.StatusCode);
        Assert.Equal(["a.replay"], _scraper.Deleted);
        Assert.Equal(HttpStatusCode.BadRequest, bad.StatusCode);
    }

    private async Task<HttpResponseMessage> PostTo(string path, string json) =>
        await _server.Client.PostAsync(
            _server.Url(path),
            new StringContent(json, Encoding.UTF8, "application/json"),
            TestContext.Current.CancellationToken
        );

    [Fact]
    public async Task Post_scrape_without_a_json_content_type_is_415()
    {
        using var response = await Post("hello", "text/plain");

        Assert.Equal(HttpStatusCode.UnsupportedMediaType, response.StatusCode);
        Assert.Equal(0, _scraper.Calls);
    }

    [Fact]
    public async Task Post_scrape_body_over_64_kb_is_413()
    {
        using var response = await Post(new string(' ', 65 * 1024), "application/json");

        Assert.Equal(HttpStatusCode.RequestEntityTooLarge, response.StatusCode);
        Assert.Equal(0, _scraper.Calls);
    }

    [Fact]
    public async Task Post_scrape_with_invalid_json_is_400()
    {
        using var response = await Post("{", "application/json");

        Assert.Equal(HttpStatusCode.BadRequest, response.StatusCode);
        Assert.Equal(0, _scraper.Calls);
    }

    [Fact]
    public async Task Get_match_before_any_scrape_is_404()
    {
        ResetLastMatch();

        using var response = await _server.Client.GetAsync(
            _server.Url("/api/match"),
            TestContext.Current.CancellationToken
        );

        Assert.Equal(HttpStatusCode.NotFound, response.StatusCode);
    }

    [Fact]
    public async Task Post_scrape_returns_the_match_and_get_match_serves_it_afterwards()
    {
        ResetLastMatch();

        using var posted = await Post("""{"path":"demo.replay"}""", "application/json");
        Assert.Equal(HttpStatusCode.OK, posted.StatusCode);
        Assert.Equal("demo.replay", _scraper.LastPath);

        using var fetched = await _server.Client.GetAsync(
            _server.Url("/api/match"),
            TestContext.Current.CancellationToken
        );
        Assert.Equal(HttpStatusCode.OK, fetched.StatusCode);
        Assert.Contains(
            "demo.replay",
            await fetched.Content.ReadAsStringAsync(TestContext.Current.CancellationToken)
        );
    }

    [Fact]
    public async Task Post_scrape_maps_a_replay_that_is_still_writing_to_409()
    {
        _scraper.OnScrape = () => throw new ReplayStillWritingException();

        using var response = await Post("{}", "application/json");

        Assert.Equal(HttpStatusCode.Conflict, response.StatusCode);
    }

    [Fact]
    public async Task Post_scrape_maps_a_live_replay_to_422()
    {
        _scraper.OnScrape = () => throw new LiveReplayException();

        using var response = await Post("{}", "application/json");

        Assert.Equal(HttpStatusCode.UnprocessableEntity, response.StatusCode);
    }

    [Theory]
    [InlineData("[]")]
    [InlineData("\"x\"")]
    public async Task Post_scrape_rejects_a_body_that_is_not_a_JSON_object_with_400(string body)
    {
        using var response = await Post(body, "application/json");

        Assert.Equal(HttpStatusCode.BadRequest, response.StatusCode);
    }

    [Fact]
    public async Task Post_scrape_maps_an_invalid_path_to_400()
    {
        _scraper.OnScrape = () => throw new InvalidReplayPathException("nope");

        using var response = await Post("{}", "application/json");

        Assert.Equal(HttpStatusCode.BadRequest, response.StatusCode);
    }

    [Fact]
    public async Task Post_scrape_maps_a_timeout_to_504()
    {
        _scraper.OnScrape = () => throw new TimeoutException("slow");

        using var response = await Post("{}", "application/json");

        Assert.Equal(HttpStatusCode.GatewayTimeout, response.StatusCode);
    }

    [Fact]
    public async Task Post_scrape_maps_an_unexpected_failure_to_500()
    {
        _scraper.OnScrape = () => throw new InvalidOperationException("boom");

        using var response = await Post("{}", "application/json");

        Assert.Equal(HttpStatusCode.InternalServerError, response.StatusCode);
    }

    [Fact]
    public async Task Get_config_reports_linking_only_when_it_is_configured()
    {
        using var off = await _server.Client.GetAsync(
            _server.Url("/api/config"),
            TestContext.Current.CancellationToken
        );
        Assert.Contains(
            "\"linking\":false",
            await off.Content.ReadAsStringAsync(TestContext.Current.CancellationToken),
            StringComparison.Ordinal
        );

        var routes = new MatchRoutes(_scraper, linking: true);
        await using var on = await LoopbackRoute.StartAsync(
            async (context, cancellationToken) =>
            {
                await routes.HandleAsync(context, cancellationToken);
                return true;
            }
        );
        using var response = await on.Client.GetAsync(
            on.Url("/api/config"),
            TestContext.Current.CancellationToken
        );
        Assert.Contains(
            "\"linking\":true",
            await response.Content.ReadAsStringAsync(TestContext.Current.CancellationToken),
            StringComparison.Ordinal
        );
    }

    [Fact]
    public async Task Get_config_reports_the_name_fn_url()
    {
        using var response = await _server.Client.GetAsync(
            _server.Url("/api/config"),
            TestContext.Current.CancellationToken
        );

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        Assert.Equal(
            "application/json",
            response.Content.Headers.ContentType?.MediaType
        );

        // An empty override hides the button, and null properties are not written at all.
        var body = await response.Content.ReadAsStringAsync(TestContext.Current.CancellationToken);
        Assert.Equal(
            AppConfig.NameFnPublicUrl is null,
            !body.Contains("nameFnPublicUrl", StringComparison.Ordinal)
        );
    }

    [Fact]
    public async Task Get_match_json_is_404_before_any_scrape()
    {
        ResetLastMatch();

        using var response = await _server.Client.GetAsync(
            _server.Url("/api/match.json"),
            TestContext.Current.CancellationToken
        );

        Assert.Equal(HttpStatusCode.NotFound, response.StatusCode);
    }

    [Fact]
    public async Task Get_match_json_downloads_the_last_match()
    {
        ResetLastMatch();
        using var posted = await Post("""{"path":"demo.replay"}""", "application/json");
        Assert.Equal(HttpStatusCode.OK, posted.StatusCode);

        using var response = await _server.Client.GetAsync(
            _server.Url("/api/match.json"),
            TestContext.Current.CancellationToken
        );

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        // The attachment header is what makes "Export JSON" download instead of open in a tab.
        var disposition = response.Content.Headers.ContentDisposition;
        Assert.NotNull(disposition);
        Assert.Equal("attachment", disposition.DispositionType);
        Assert.Contains("match.json", disposition.ToString(), StringComparison.Ordinal);
        Assert.Contains(
            "demo.replay",
            await response.Content.ReadAsStringAsync(TestContext.Current.CancellationToken)
        );
    }

    [Fact]
    public async Task Body_read_continues_until_the_stream_ends()
    {
        // A stream that hands back one byte per read stands in for a body that arrives in
        // pieces. HttpListener buffers the entity body, so this cannot be forced over the wire.
        var payload = """{"path":"demo.replay"}""";
        using var stream = new OneByteStream(Encoding.UTF8.GetBytes(payload));

        var body = await HttpJson.ReadBodyAsync(stream, Encoding.UTF8, TestContext.Current.CancellationToken);

        Assert.Equal(payload, body);
    }

    [Fact]
    public async Task A_body_over_the_limit_is_refused()
    {
        using var stream = new OneByteStream(new byte[64 * 1024 + 1]);

        Assert.Null(await HttpJson.ReadBodyAsync(stream, Encoding.UTF8, TestContext.Current.CancellationToken));
    }

    [Fact]
    public async Task A_scrape_path_that_is_not_a_string_is_400()
    {
        ResetLastMatch();

        using var response = await Post("""{"path":123}""", "application/json");

        Assert.Equal(HttpStatusCode.BadRequest, response.StatusCode);
        Assert.Equal(0, _scraper.Calls);
    }

    [Fact]
    public async Task A_scrape_while_another_is_running_is_409()
    {
        ResetLastMatch();
        var release = new TaskCompletionSource();
        var entered = new TaskCompletionSource();
        _scraper.OnScrapeAsync = async () =>
        {
            entered.TrySetResult();
            await release.Task;
            return new ScrapeResult(Match, Cached: false);
        };

        var first = Post("{}", "application/json");
        await entered.Task.WaitAsync(TestContext.Current.CancellationToken);

        using var second = await Post("{}", "application/json");
        Assert.Equal(HttpStatusCode.Conflict, second.StatusCode);
        Assert.Equal(1, _scraper.Calls);

        release.SetResult();
        using var firstResponse = await first;
        Assert.Equal(HttpStatusCode.OK, firstResponse.StatusCode);
    }

    private async Task<HttpResponseMessage> Post(string body, string contentType)
    {
        using var content = new StringContent(body, Encoding.UTF8, contentType);
        return await _server.Client.PostAsync(
            _server.Url("/api/scrape"),
            content,
            TestContext.Current.CancellationToken
        );
    }

    // shortcut: the last match is a private static cache, so clear it to pin the 404 contract.
    private static void ResetLastMatch() =>
        typeof(MatchRoutes)
            .GetField("s_last", BindingFlags.NonPublic | BindingFlags.Static)!
            .SetValue(null, null);

    private sealed class OneByteStream(byte[] data) : Stream
    {
        private int _offset;

        public override bool CanRead => true;
        public override bool CanSeek => false;
        public override bool CanWrite => false;
        public override long Length => data.Length;

        public override long Position
        {
            get => _offset;
            set => throw new NotSupportedException();
        }

        public override void Flush() { }

        public override int Read(byte[] buffer, int offset, int count)
        {
            if (_offset >= data.Length || count == 0)
            {
                return 0;
            }

            buffer[offset] = data[_offset++];
            return 1;
        }

        public override long Seek(long offset, SeekOrigin origin) =>
            throw new NotSupportedException();

        public override void SetLength(long value) => throw new NotSupportedException();

        public override void Write(byte[] buffer, int offset, int count) =>
            throw new NotSupportedException();
    }

    private sealed class FakeScraper : IMatchScraper
    {
        public Func<MatchDocument> OnScrape { get; set; } = () => Match;

        /// <summary>When set, used instead of <see cref="OnScrape"/> so a test can hold a scrape open.</summary>
        public Func<Task<ScrapeResult>>? OnScrapeAsync { get; set; }

        public int Calls { get; private set; }

        public string? LastPath { get; private set; }

        public bool BackfillRunning => false;

        public IReadOnlyList<DemoListItem> ListDemos() => [];

        public IEnumerable<MatchDocument> StatsMatches() => [Match];

        public void StartBackfill() { }

        public IReadOnlyList<string>? Deleted { get; private set; }

        public DeleteResult DeleteDemos(IReadOnlyList<string> names)
        {
            Deleted = names;
            return new DeleteResult(names, []);
        }

        public Task<ScrapeResult> ScrapeAsync(
            string? replayPath,
            CancellationToken cancellationToken
        )
        {
            Calls++;
            LastPath = replayPath;
            return OnScrapeAsync is null
                ? Task.FromResult(new ScrapeResult(OnScrape(), Cached: false))
                : OnScrapeAsync();
        }
    }
}
