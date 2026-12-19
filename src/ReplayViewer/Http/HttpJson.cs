using System.Net;
using System.Text;
using System.Text.Json;
using System.Text.Json.Serialization;

namespace ReplayViewer;

internal static class HttpJson
{
    private const int MaxBodyBytes = 64 * 1024;

    public static readonly JsonSerializerOptions Options = new()
    {
        PropertyNamingPolicy = JsonNamingPolicy.CamelCase,
        PropertyNameCaseInsensitive = true,
        DefaultIgnoreCondition = JsonIgnoreCondition.WhenWritingNull,
        Converters = { new JsonStringEnumConverter(JsonNamingPolicy.CamelCase) },
    };

    public static async Task WriteJsonAsync(
        HttpListenerResponse response,
        object value,
        int status = 200,
        string? fileName = null
    )
    {
        response.StatusCode = status;
        response.ContentType = "application/json; charset=utf-8";
        if (!string.IsNullOrWhiteSpace(fileName))
        {
            response.AddHeader(
                "Content-Disposition",
                $"attachment; filename=\"{fileName}\""
            );
        }

        await JsonSerializer.SerializeAsync(response.OutputStream, value, Options)
            .ConfigureAwait(false);
        response.OutputStream.Close();
    }

    public static async Task WriteErrorAsync(HttpListenerResponse response, int status, string error)
    {
        await WriteJsonAsync(response, new ErrorBody(error), status).ConfigureAwait(false);
    }

    /// <summary>
    /// The body of a JSON POST ("" when there is none), or null once a 415 or 413 has been sent.
    /// </summary>
    public static async Task<string?> ReadJsonBodyAsync(
        HttpListenerRequest request,
        HttpListenerResponse response,
        CancellationToken cancellationToken
    )
    {
        if (!(request.ContentType ?? "").StartsWith("application/json", StringComparison.OrdinalIgnoreCase))
        {
            await WriteErrorAsync(response, 415, "Expected JSON.").ConfigureAwait(false);
            return null;
        }

        string? body = "";
        if (request.HasEntityBody)
        {
            body = request.ContentLength64 > MaxBodyBytes
                ? null
                : await ReadBodyAsync(request.InputStream, request.ContentEncoding, cancellationToken)
                    .ConfigureAwait(false);
        }

        if (body is null)
        {
            await WriteErrorAsync(response, 413, "Request body is too large.").ConfigureAwait(false);
        }

        return body;
    }

    /// <summary>The text of <paramref name="body"/>, or null when it is longer than the limit.</summary>
    internal static async Task<string?> ReadBodyAsync(
        Stream body,
        Encoding encoding,
        CancellationToken cancellationToken
    )
    {
        using var reader = new StreamReader(body, encoding);
        var buffer = new char[MaxBodyBytes + 1];
        // ReadBlockAsync keeps reading until the buffer is full or the stream ends; a single
        // ReadAsync returns only what has arrived so far.
        var total = await reader.ReadBlockAsync(buffer, cancellationToken).ConfigureAwait(false);
        return total > MaxBodyBytes ? null : new string(buffer, 0, total);
    }

    private sealed record ErrorBody(string Error);
}
