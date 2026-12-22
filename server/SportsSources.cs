using MediaBrowser.Model.Entities;
using Microsoft.AspNetCore.Http;
using System.Text.RegularExpressions;
using Jellyfin.Data.Enums;
using MediaBrowser.Controller;
using MediaBrowser.Controller.Entities;
using MediaBrowser.Controller.Library;
using MediaBrowser.Controller.Plugins;
using MediaBrowser.Model.Dto;
using MediaBrowser.Model.MediaInfo;
using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.Mvc.Filters;
using Microsoft.Extensions.DependencyInjection;

namespace Jellyfin.Plugin.Multiview;

public sealed class SportsSources : IMediaSourceProvider
{
    private static readonly Regex SignedPlaylist = new(
        @"^/movie/direct/[a-f0-9]{64}/[0-9]{1,10}\.direct\.m3u8$",
        RegexOptions.CultureInvariant);

    public async Task<IEnumerable<MediaSourceInfo>> GetMediaSources(BaseItem item, CancellationToken cancellationToken)
    {
        var text = await SignedSource(item, cancellationToken);
        if (text == null) return [];
        // The relay copies exactly the first video and audio of the normalized HLS.
        var tracks = item.GetMediaStreams();
        var video = tracks.FirstOrDefault(t => t.Type == MediaStreamType.Video);
        var audio = tracks.FirstOrDefault(t => t.Type == MediaStreamType.Audio);
        if (video?.Codec != "h264" || audio?.Codec != "aac") return [];
        return [new MediaSourceInfo
        {
            Id = "sportsmp4" + item.Id.ToString("N"),
            Name = "Direct Play",
            Path = text[..^4] + "mp4",
            Container = "mp4",
            Protocol = MediaProtocol.Http,
            IsRemote = true,
            SupportsDirectPlay = true,
            SupportsDirectStream = false,
            SupportsTranscoding = false,
            MediaStreams = [video, audio]
        }];
    }

    internal static async Task<string?> SignedSource(BaseItem item, CancellationToken cancellationToken)
    {
        var path = item.Path;
        if (string.IsNullOrEmpty(path) || !path.EndsWith(".strm", StringComparison.OrdinalIgnoreCase)
            || !Path.IsPathFullyQualified(path)
            || !Uri.TryCreate(Environment.GetEnvironmentVariable("MULTIVIEW_SCRAPER_ORIGIN"), UriKind.Absolute, out var origin)
            || origin.Scheme is not ("http" or "https")) return null;

        string text;
        try
        {
            var file = new FileInfo(path);
            if (file.LinkTarget != null || file.Length > 8192) return null;
            text = (await File.ReadAllTextAsync(path, cancellationToken)).Trim();
        }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException) { return null; }

        if (!Uri.TryCreate(text, UriKind.Absolute, out var uri)
            || uri.GetLeftPart(UriPartial.Authority) != origin.GetLeftPart(UriPartial.Authority)
            || uri.UserInfo.Length != 0 || uri.Query.Length != 0 || uri.Fragment.Length != 0
            || !SignedPlaylist.IsMatch(uri.AbsolutePath)) return null;

        return text;
    }

    public Task<ILiveStream> OpenMediaSource(string openToken, List<ILiveStream> currentLiveStreams,
        CancellationToken cancellationToken) => throw new NotSupportedException();
}

public sealed class SportsSelection(ILibraryManager library) : IResultFilter, IAsyncActionFilter
{
    // Roku requests MPEG-TS directly. Jellyfin can remux HLS for iOS.
    private static readonly object PreferHls = new();

    public async Task OnActionExecutionAsync(ActionExecutingContext context, ActionExecutionDelegate next)
    {
        // Web sends the item's own ID before it knows about dynamic alternatives.
        // Keep explicit alternative IDs and requests for unrelated items intact.
        var args = context.ActionArguments;
        if (args.TryGetValue("playbackInfoDto", out var dto) && dto != null &&
            args.TryGetValue("itemId", out var value) && value is Guid itemId)
        {
            var property = dto.GetType().GetProperty("MediaSourceId");
            args.TryGetValue("mediaSourceId", out var query);
            var pinned = query as string ?? property?.GetValue(dto) as string;
            var client = context.HttpContext.User.FindFirst("Jellyfin-Client")?.Value;
            var deviceClient = client is "Jellyfin Roku" or "Jellyfin iOS";
            if ((pinned == null ? deviceClient : Guid.TryParse(pinned, out var requested) && requested == itemId) &&
                library.GetItemById(itemId) is { } item &&
                await SportsSources.SignedSource(item, context.HttpContext.RequestAborted) != null)
            {
                if (deviceClient) context.HttpContext.Items[PreferHls] = true;
                if (client == "Jellyfin Roku" &&
                    dto.GetType().GetProperty("DeviceProfile")?.GetValue(dto) is MediaBrowser.Model.Dlna.DeviceProfile profile)
                {
                    // Roku advertises AAC in TS for playback but omits it from HLS output.
                    if (profile.DirectPlayProfiles.Any(p =>
                        p.Container == "ts" && p.AudioCodec?.Split(',').Contains("aac") == true))
                    {
                        foreach (var target in profile.TranscodingProfiles.Where(p =>
                            p.Container == "ts" && p.Protocol.ToString().Equals("hls", StringComparison.OrdinalIgnoreCase) && p.VideoCodec?.Contains("h264") == true))
                        {
                            if (target.AudioCodec?.Split(',').Contains("aac", StringComparer.OrdinalIgnoreCase) != true)
                                target.AudioCodec = "aac," + target.AudioCodec;
                        }
                    }
                }
                args["mediaSourceId"] = null;
                if (property?.CanWrite == true) property.SetValue(dto, null);
            }
        }
        await next();
    }

    public void OnResultExecuting(ResultExecutingContext context)
    {
        // Jellyfin ranks the library item's ID ahead of dynamic sources.
        if (context.Result is not ObjectResult { Value: PlaybackInfoResponse result }
            || !HttpMethods.IsPost(context.HttpContext.Request.Method)
            || result.MediaSources.Count != 2) return;
        var first = result.MediaSources[0];
        var other = result.MediaSources[1];
        if (other.Id == "sportsmp4" + first.Id)
            result.MediaSources = !context.HttpContext.Items.ContainsKey(PreferHls) && other.SupportsDirectPlay && !first.SupportsDirectPlay ? [other] : [first];
    }
    public void OnResultExecuted(ResultExecutedContext context) { }
}

public sealed class SportsRegistration : IPluginServiceRegistrator
{
    public void RegisterServices(IServiceCollection services, IServerApplicationHost host)
        => services.Configure<MvcOptions>(options => options.Filters.Add<SportsSelection>());
}
