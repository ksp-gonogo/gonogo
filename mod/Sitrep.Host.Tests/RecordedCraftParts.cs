using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Text.Json;
using Sitrep.Contract;
using Sitrep.Host;

namespace Sitrep.Host.Tests
{
    /// <summary>
    /// The parts of a craft read from the game with its meshes posed, as the
    /// capture writes them, so a test packs the tree a real craft makes.
    /// </summary>
    internal sealed class RecordedCraftParts
    {
        private readonly List<object?> _rows;

        public RecordedCraftParts()
        {
            var root = AppContext.BaseDirectory;
            while (!Directory.Exists(Path.Combine(root, "packages")))
            {
                root = Path.GetDirectoryName(root) ?? throw new DirectoryNotFoundException("no packages folder above the tests");
            }
            using var doc = JsonDocument.Parse(File.ReadAllText(
                Path.Combine(root, "packages", "core", "src", "planning", "__fixtures__", "editor-aeris4a.json")));
            _rows = (List<object?>)Raw(doc.RootElement.GetProperty("parts").GetProperty("parts"))!;
        }

        /// <summary>The <c>vessel.parts</c> payload at <paramref name="ut"/>, every part a little warmer or cooler than the second before.</summary>
        public object? At(double ut)
        {
            foreach (var part in _rows.Cast<Dictionary<string, object?>>())
            {
                part["currentTemp"] = 290 + 3.0 * Math.Sin(ut / 3);
            }
            return VesselPartsViewProvider.BuildPartsWire(new KspSnapshot
            {
                Ut = ut,
                Values = new Dictionary<string, object?>
                {
                    ["vessel"] = new Dictionary<string, object?>
                    {
                        ["identity"] = new Dictionary<string, object?> { ["id"] = "A" },
                        ["topology"] = _rows,
                    },
                },
            });
        }

        private static object? Raw(JsonElement json)
        {
            switch (json.ValueKind)
            {
                case JsonValueKind.Object:
                    var entries = json.EnumerateObject().ToDictionary(p => p.Name, p => Raw(p.Value));
                    return entries.Count == 3 && entries.ContainsKey("x") && entries.ContainsKey("y") && entries.ContainsKey("z")
                        ? new[] { "x", "y", "z" }.Select(axis => Convert.ToDouble(entries[axis])).ToArray()
                        : entries;
                case JsonValueKind.Array:
                    return json.EnumerateArray().Select(Raw).ToList();
                case JsonValueKind.String:
                    return json.GetString();
                case JsonValueKind.Number:
                    return json.TryGetInt32(out var whole) ? whole : json.GetDouble();
                case JsonValueKind.Null:
                    return null;
                default:
                    return json.GetBoolean();
            }
        }
    }
}
