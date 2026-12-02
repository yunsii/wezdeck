using System.Globalization;
using System.Text.Json;

namespace WezDeck.Runtime;

// GET /api/v1/rime/stats: Rime commit (上屏) counts written by
// scripts/dev/rime-commit-counter, one file per local day under
// state\rime-commits\YYYY-MM-DD.jsonl. A past day never changes, so each file
// is summed once and cached by length + mtime; only the file that grew (today)
// is read again. "today" is the local day. Days older than a year are
// deleted once per day. The old single file (state\rime-commits.jsonl) is
// still summed while it exists — install.sh folds it into day files.
internal sealed partial class RuntimeWebServer
{
    private const int RimeKeepDays = 365;
    private readonly object rimeLock = new();
    private readonly Dictionary<string, RimeFileSummary> rimeFiles = new(StringComparer.OrdinalIgnoreCase);
    private string rimePrunedOn = string.Empty;

    private sealed record RimeFileSummary(long Length, DateTime WrittenUtc, int Events, long Chars, int TodayEvents, long TodayChars, string? First, string? Last);

    private Dictionary<string, object?> ReadRimeStats()
    {
        var stateDir = Path.GetFullPath(Path.Combine(Path.GetDirectoryName(config.StatePath) ?? string.Empty, ".."));
        var daysDir = Path.Combine(stateDir, "rime-commits");
        var today = DateTime.Now.ToString("yyyy-MM-dd", CultureInfo.InvariantCulture);
        long events = 0, chars = 0, todayEvents = 0, todayChars = 0;
        string? first = null, last = null;
        lock (rimeLock)
        {
            if (Directory.Exists(daysDir))
            {
                PruneRimeDays(daysDir, today);
            }
            var paths = Directory.Exists(daysDir)
                ? Directory.EnumerateFiles(daysDir, "????-??-??.jsonl").ToList()
                : new List<string>();
            var legacy = Path.Combine(stateDir, "rime-commits.jsonl");
            if (File.Exists(legacy))
            {
                paths.Add(legacy);
            }
            var used = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            foreach (var path in paths)
            {
                var day = Path.GetFileNameWithoutExtension(path);
                // the legacy file mixes days: its today share must not be cached past midnight
                var summary = SummarizeRimeFile(path, path == legacy ? today : day == today ? today : null, used);
                events += summary.Events;
                chars += summary.Chars;
                todayEvents += summary.TodayEvents;
                todayChars += summary.TodayChars;
                if (summary.First is not null && (first is null || string.CompareOrdinal(summary.First, first) < 0)) first = summary.First;
                if (summary.Last is not null && (last is null || string.CompareOrdinal(summary.Last, last) > 0)) last = summary.Last;
            }
            foreach (var stale in rimeFiles.Keys.Where(key => !used.Contains(key)).ToList())
            {
                rimeFiles.Remove(stale);
            }
        }
        return new Dictionary<string, object?>
        {
            ["events"] = events,
            ["chars"] = chars,
            ["today_events"] = todayEvents,
            ["today_chars"] = todayChars,
            ["first_ts"] = first,
            ["last_ts"] = last,
        };
    }

    // todayKey: null when no row of this file can fall on today; otherwise
    // today's local date, and the cached sum is keyed to it as well.
    private RimeFileSummary SummarizeRimeFile(string path, string? todayKey, HashSet<string> used)
    {
        var info = new FileInfo(path);
        var cacheKey = todayKey is null ? path : path + "|" + todayKey;
        used.Add(cacheKey);
        if (rimeFiles.TryGetValue(cacheKey, out var cached) && cached.Length == info.Length && cached.WrittenUtc == info.LastWriteTimeUtc)
        {
            return cached;
        }
        int events = 0, todayEvents = 0;
        long chars = 0, todayChars = 0;
        string? first = null, last = null;
        try
        {
            foreach (var line in File.ReadLines(path))
            {
                try
                {
                    using var document = JsonDocument.Parse(line);
                    var root = document.RootElement;
                    var count = root.TryGetProperty("chars", out var charsValue) && charsValue.ValueKind == JsonValueKind.Number
                        ? Math.Max(charsValue.GetInt32(), 0)
                        : 0;
                    var timestamp = root.TryGetProperty("ts", out var tsValue) && tsValue.ValueKind == JsonValueKind.String
                        ? tsValue.GetString()
                        : null;
                    events += 1;
                    chars += count;
                    if (timestamp is null) continue;
                    if (first is null || string.CompareOrdinal(timestamp, first) < 0) first = timestamp;
                    if (last is null || string.CompareOrdinal(timestamp, last) > 0) last = timestamp;
                    if (todayKey is not null &&
                        DateTimeOffset.TryParse(timestamp, CultureInfo.InvariantCulture, DateTimeStyles.AssumeUniversal, out var parsed) &&
                        parsed.ToLocalTime().ToString("yyyy-MM-dd", CultureInfo.InvariantCulture) == todayKey)
                    {
                        todayEvents += 1;
                        todayChars += count;
                    }
                }
                catch (JsonException)
                {
                    // Ignore a partial line while the Lua writer is appending.
                }
            }
        }
        catch (IOException)
        {
            // the writer holds the file for a moment; the next poll reads it
        }
        var summary = new RimeFileSummary(info.Length, info.LastWriteTimeUtc, events, chars, todayEvents, todayChars, first, last);
        rimeFiles[cacheKey] = summary;
        return summary;
    }

    private void PruneRimeDays(string daysDir, string today)
    {
        if (rimePrunedOn == today) return;
        rimePrunedOn = today;
        var cutoff = DateTime.ParseExact(today, "yyyy-MM-dd", CultureInfo.InvariantCulture).AddDays(-RimeKeepDays);
        var removed = 0;
        foreach (var path in Directory.EnumerateFiles(daysDir, "????-??-??.jsonl"))
        {
            if (DateTime.TryParseExact(Path.GetFileNameWithoutExtension(path), "yyyy-MM-dd", CultureInfo.InvariantCulture, DateTimeStyles.None, out var day) && day < cutoff)
            {
                try
                {
                    File.Delete(path);
                    removed += 1;
                }
                catch (Exception ex) when (ex is IOException or UnauthorizedAccessException)
                {
                    // retried tomorrow
                }
            }
        }
        if (removed > 0)
        {
            logger.Info("wezdeck_runtime", "rime commit days pruned", new Dictionary<string, string?>
            {
                ["removed"] = removed.ToString(CultureInfo.InvariantCulture),
                ["keep_days"] = RimeKeepDays.ToString(CultureInfo.InvariantCulture),
            });
        }
    }
}
