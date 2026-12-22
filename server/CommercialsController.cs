using System.Net.Http.Headers;
using System.Text.RegularExpressions;
using MediaBrowser.Controller.Library;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;

namespace Jellyfin.Plugin.Multiview;

[ApiController]
[Authorize]
[Route("Multiview/Commercials")]
public sealed class CommercialsController(ILibraryManager library, IUserManager users) : ControllerBase
{
    private static readonly HttpClient Client = new(new HttpClientHandler { AllowAutoRedirect = false, UseCookies = false })
    {
        Timeout = TimeSpan.FromSeconds(7),
        MaxResponseContentBufferSize = 65536
    };

    [HttpGet("{itemId:guid}")]
    [ResponseCache(NoStore = true, Duration = 0)]
    public async Task<IActionResult> GetIntervals(Guid itemId, [FromQuery] Guid? libraryUserId, CancellationToken cancellationToken)
    {
        var token = Environment.GetEnvironmentVariable("MULTIVIEW_MARKER_TOKEN");
        if (string.IsNullOrWhiteSpace(token) ||
            !Uri.TryCreate(Environment.GetEnvironmentVariable("MULTIVIEW_SCRAPER_ORIGIN"), UriKind.Absolute, out var origin) ||
            origin.Scheme is not ("http" or "https") || origin.UserInfo.Length != 0)
            return NotFound();

        if (!Guid.TryParse(User.FindFirst("Jellyfin-UserId")?.Value, out var userId) || itemId == Guid.Empty)
            return NotFound();

        // Jellyfin service keys have an empty user id. Only an administrator
        // may select a library context, and that user's visibility still applies.
        if (userId == Guid.Empty)
        {
            if (!User.IsInRole("Administrator") || libraryUserId is null || libraryUserId == Guid.Empty)
                return Forbid();
            userId = libraryUserId.Value;
        }

        if (users.GetUserById(userId) is not { } user ||
            library.GetItemById(itemId) is not { } item || !item.IsVisible(user))
            return NotFound();

        // Only the numeric id crosses the boundary. Never request a URL supplied by the item.
        var path = item.Path;
        if (string.IsNullOrEmpty(path) || !Path.IsPathFullyQualified(path) ||
            !path.EndsWith(".strm", StringComparison.OrdinalIgnoreCase))
            return NotFound();
        try
        {
            if (new FileInfo(path).Length > 8192) return NotFound();
            var line = (await System.IO.File.ReadAllTextAsync(path, cancellationToken)).Trim();
            if (!Uri.TryCreate(line, UriKind.Absolute, out var source) ||
                source.GetLeftPart(UriPartial.Authority) != origin.GetLeftPart(UriPartial.Authority))
                return NotFound();
            var match = Regex.Match(source.AbsolutePath, @"^/(?:movie|live)/[^/]+/[^/]+/([0-9]{1,10})(?:\.(?:auto|stable|fmp4|direct))?\.m3u8$");
            if (!match.Success) return NotFound();
            using var request = new HttpRequestMessage(HttpMethod.Get, new Uri(origin, "/commercials/" + match.Groups[1].Value));
            request.Headers.Authorization = new AuthenticationHeaderValue("Bearer", token);
            using var response = await Client.SendAsync(request, cancellationToken);
            if (response.StatusCode == System.Net.HttpStatusCode.NotFound) return NotFound();
            if (!response.IsSuccessStatusCode) return StatusCode(503);
            return Content(await response.Content.ReadAsStringAsync(cancellationToken), "application/json");
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException or HttpRequestException or OperationCanceledException)
        {
            return StatusCode(503);
        }
    }
}
