using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.IO.Compression;
using System.Text;
using UnityEngine;

namespace Gonogo.DevTools
{
    /// <summary>
    /// DEV-ONLY test tooling. Polls <c>PluginData/biome-dump-request.cfg</c> in the space
    /// centre and, for a new request id, writes one measurement per body that has a biome
    /// map: its size, how many distinct pixel colours it holds, how many runs a per-row
    /// run-length encoding of palette indices needs and what that costs raw and gzipped.
    /// Beside the size line it writes the real <c>CBAttributeMapSO.GetAtt</c> answer at
    /// thousands of points, which is the reference the published map's lookup is tested
    /// against.
    ///
    /// <code>
    /// BIOMEDUMP
    /// {
    ///     id = 1            // a new id runs the dump again
    ///     points = 20000    // random points per body, beside the grid and the edge cases
    /// }
    /// </code>
    ///
    /// <para>Results go to <c>PluginData/biome-dump-result.cfg</c> (one line per body) and
    /// <c>PluginData/biome-points-&lt;body&gt;.tsv</c> (lat, lon in degrees, attribute name
    /// and index). The tool takes no Sitrep types: it reads the map through the game's own
    /// public members.</para>
    /// </summary>
    [KSPAddon(KSPAddon.Startup.SpaceCentre, once: false)]
    public sealed class GonogoDevBiomeDump : MonoBehaviour
    {
        private const string LogPrefix = "[Gonogo] dev-biome-dump: ";

        private DevRequestLedger? _ledger;
        private string? _requestPath;
        private string? _pluginData;
        private float _sinceLastPoll;
        private bool _running;

        private void Start()
        {
            try
            {
                var assemblyDir = Path.GetDirectoryName(typeof(GonogoDevBiomeDump).Assembly.Location) ?? ".";
                _pluginData = Path.Combine(assemblyDir, "PluginData");
                _requestPath = Path.Combine(_pluginData, "biome-dump-request.cfg");
                _ledger = new DevRequestLedger(Path.Combine(_pluginData, "biome-dump-applied.cfg"));
            }
            catch (Exception ex)
            {
                UnityEngine.Debug.LogWarning(LogPrefix + "could not resolve its request path: " + ex.Message);
            }
        }

        private void Update()
        {
            if (_requestPath == null || _running)
            {
                return;
            }

            _sinceLastPoll += Time.unscaledDeltaTime;
            if (_sinceLastPoll < 1f)
            {
                return;
            }

            _sinceLastPoll = 0f;
            if (!File.Exists(_requestPath))
            {
                return;
            }

            var node = ConfigNode.Load(_requestPath);
            var request = node?.GetNode("BIOMEDUMP");
            if (request == null)
            {
                return;
            }

            var id = request.GetValue("id") ?? "";
            var points = 20000;
            int.TryParse(request.GetValue("points"), NumberStyles.Integer, CultureInfo.InvariantCulture, out points);
            if (points <= 0)
            {
                points = 20000;
            }

            var decision = _ledger!.Admit(id, File.GetLastWriteTimeUtc(_requestPath), out _);
            if (decision != DevRequestDecision.Apply)
            {
                return;
            }

            _running = true;
            StartCoroutine(Run(points));
        }

        private System.Collections.IEnumerator Run(int randomPoints)
        {
            var summary = new StringBuilder();
            foreach (var body in FlightGlobals.Bodies)
            {
                var map = body.BiomeMap;
                if (map == null)
                {
                    summary.AppendLine(body.bodyName + " map=none");
                    continue;
                }

                var sw = Stopwatch.StartNew();
                try
                {
                    summary.AppendLine(Measure(body.bodyName, map, sw));
                    WritePoints(body.bodyName, map, randomPoints);
                }
                catch (Exception ex)
                {
                    summary.AppendLine(body.bodyName + " error=" + ex.GetType().Name + ": " + ex.Message);
                }

                yield return null;
            }

            File.WriteAllText(Path.Combine(_pluginData!, "biome-dump-result.cfg"), summary.ToString());
            UnityEngine.Debug.Log(LogPrefix + "done\n" + summary);
            _running = false;
        }

        private static string Measure(string name, CBAttributeMapSO map, Stopwatch sw)
        {
            int w = map.Width, h = map.Height;
            var palette = new Dictionary<uint, int>();
            long runs = 0;
            var rle = new MemoryStream();
            for (var y = 0; y < h; y++)
            {
                var previous = -1;
                var run = 0;
                for (var x = 0; x < w; x++)
                {
                    var c = map.GetPixelColor32(x, y);
                    var key = ((uint)c.r << 24) | ((uint)c.g << 16) | ((uint)c.b << 8) | c.a;
                    if (!palette.TryGetValue(key, out var index))
                    {
                        index = palette.Count;
                        palette[key] = index;
                    }

                    if (index == previous)
                    {
                        run++;
                        continue;
                    }

                    if (run > 0)
                    {
                        EmitRun(rle, previous, run);
                    }

                    runs++;
                    previous = index;
                    run = 1;
                }

                if (run > 0)
                {
                    EmitRun(rle, previous, run);
                }
            }

            var raw = rle.ToArray();
            byte[] zipped;
            using (var gz = new MemoryStream())
            {
                using (var z = new GZipStream(gz, CompressionMode.Compress, true))
                {
                    z.Write(raw, 0, raw.Length);
                }

                zipped = gz.ToArray();
            }

            return string.Format(
                CultureInfo.InvariantCulture,
                "{0} width={1} height={2} bpp={3} compiled={4} attributes={5} exact={6} nonExactThreshold={7} neighborThresh={8} palette={9} runs={10} rleBytes={11} rleBase64={12} gzipBytes={13} gzipBase64={14} scanMs={15}",
                name, w, h, map.BitsPerPixel, map.IsCompiled, map.Attributes.Length, map.exactSearch,
                map.nonExactThreshold, map.neighborColorThresh, palette.Count, runs, raw.Length,
                (raw.Length + 2) / 3 * 4, zipped.Length, (zipped.Length + 2) / 3 * 4, sw.ElapsedMilliseconds);
        }

        /// <summary>A palette index as a varint and the run length as a varint.</summary>
        private static void EmitRun(Stream s, int index, int run)
        {
            WriteVarint(s, (uint)index);
            WriteVarint(s, (uint)run);
        }

        private static void WriteVarint(Stream s, uint value)
        {
            while (value >= 0x80)
            {
                s.WriteByte((byte)(value | 0x80));
                value >>= 7;
            }

            s.WriteByte((byte)value);
        }

        private void WritePoints(string body, CBAttributeMapSO map, int randomPoints)
        {
            var path = Path.Combine(_pluginData!, "biome-points-" + body + ".tsv");
            using var writer = new StreamWriter(path, false, new UTF8Encoding(false));
            writer.WriteLine("lat\tlon\tindex\tname");
            void Emit(double latDeg, double lonDeg)
            {
                var att = map.GetAtt(latDeg * Math.PI / 180.0, lonDeg * Math.PI / 180.0);
                var index = Array.IndexOf(map.Attributes, att);
                writer.WriteLine(
                    latDeg.ToString("R", CultureInfo.InvariantCulture) + "\t"
                    + lonDeg.ToString("R", CultureInfo.InvariantCulture) + "\t"
                    + index.ToString(CultureInfo.InvariantCulture) + "\t" + att.name);
            }

            // A regular grid, offset so it is not on pixel centres.
            for (var la = -89.9; la <= 89.9; la += 1.7)
            {
                for (var lo = -179.9; lo <= 179.9; lo += 1.3)
                {
                    Emit(la, lo);
                }
            }

            // The edges: poles, the antimeridian and the wrap of the longitude origin.
            foreach (var la in new[] { -90.0, -89.999999, 0.0, 89.999999, 90.0 })
            {
                foreach (var lo in new[] { -180.0, -179.999999, -90.0, 0.0, 90.0, 179.999999, 180.0, 270.0, -270.0, 360.0 })
                {
                    Emit(la, lo);
                }
            }

            // Every pixel boundary along a few meridians and parallels, a hair either side.
            var degPerPixelLat = 180.0 / map.Height;
            var degPerPixelLon = 360.0 / map.Width;
            foreach (var lo in new[] { -123.456, 0.0001, 77.7 })
            {
                for (var row = 0; row <= map.Height; row++)
                {
                    var la = -90.0 + row * degPerPixelLat;
                    Emit(Math.Max(-90.0, la - 1e-6), lo);
                    Emit(la, lo);
                    Emit(Math.Min(90.0, la + 1e-6), lo);
                }
            }

            foreach (var la in new[] { -45.5, 0.0001, 12.3 })
            {
                for (var col = 0; col <= map.Width; col++)
                {
                    var lo = -180.0 + col * degPerPixelLon;
                    Emit(la, lo - 1e-6);
                    Emit(la, lo);
                    Emit(la, lo + 1e-6);
                }
            }

            var rng = new System.Random(20261124);
            for (var i = 0; i < randomPoints; i++)
            {
                Emit(rng.NextDouble() * 180.0 - 90.0, rng.NextDouble() * 360.0 - 180.0);
            }
        }
    }
}
